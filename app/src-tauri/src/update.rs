//! Dernière version publiée sur GitHub et téléchargement de l'APK Android.
//!
//! Le bureau passe par le module de mise à jour de Tauri (paquets signés) ; Android, installé
//! hors store, télécharge ici l'APK de la release puis le confie à l'installeur du système
//! (`MainActivity.installApk`), qui vérifie que le paquet porte le même nom et la même
//! signature que l'application installée.

use std::sync::Arc;

use futures_util::StreamExt;
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};
use tokio::io::AsyncWriteExt;

use crate::state::AppState;

const LATEST: &str = "https://api.github.com/repos/barracudapps/MyIPTV/releases/latest";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApkAsset {
    pub name: String,
    pub url: String,
    pub size: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseInfo {
    pub version: String,
    pub notes: Option<String>,
    pub page: String,
    pub apk: Option<ApkAsset>,
}

/// Dernière release publiée (les brouillons et préversions sont ignorés par GitHub).
#[tauri::command]
pub async fn latest_release(st: State<'_, Arc<AppState>>) -> Result<ReleaseInfo, String> {
    let r = st
        .http
        .get(LATEST)
        .header("User-Agent", "MyIPTV-updater")
        .header("Accept", "application/vnd.github+json")
        .timeout(std::time::Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !r.status().is_success() {
        return Err(format!("GitHub : HTTP {}", r.status().as_u16()));
    }
    let body = r.bytes().await.map_err(|e| e.to_string())?;
    let v: serde_json::Value = serde_json::from_slice(&body).map_err(|e| e.to_string())?;
    parse_release(&v).ok_or_else(|| "réponse GitHub inattendue".into())
}

fn parse_release(v: &serde_json::Value) -> Option<ReleaseInfo> {
    let tag = v["tag_name"].as_str()?;
    let apk = v["assets"].as_array().and_then(|a| {
        a.iter().find_map(|x| {
            let name = x["name"].as_str()?;
            (name.starts_with("MyIPTV") && name.ends_with(".apk")).then(|| ApkAsset {
                name: name.to_string(),
                url: x["browser_download_url"].as_str().unwrap_or_default().to_string(),
                size: x["size"].as_u64().unwrap_or(0),
            })
        })
    });
    Some(ReleaseInfo {
        version: tag.trim_start_matches('v').to_string(),
        notes: v["body"].as_str().map(str::to_string),
        page: v["html_url"].as_str().unwrap_or("https://github.com/barracudapps/MyIPTV/releases/latest").to_string(),
        apk,
    })
}

/// Seuls les fichiers des releases du dépôt sont acceptés.
fn allowed(url: &str) -> bool {
    url.starts_with("https://github.com/barracudapps/MyIPTV/releases/download/")
}

/// Télécharge l'APK dans le cache (`updates/`) en signalant la progression (`update-progress`, 0 à 1).
#[tauri::command]
pub async fn download_apk(app: AppHandle, st: State<'_, Arc<AppState>>, url: String, size: u64) -> Result<String, String> {
    if !allowed(&url) {
        return Err("adresse de mise à jour refusée".into());
    }
    let dir = st.cache_dir.join("updates");
    let _ = tokio::fs::remove_dir_all(&dir).await;
    tokio::fs::create_dir_all(&dir).await.map_err(|e| e.to_string())?;
    let path = dir.join("MyIPTV-update.apk");
    let r = st.http.get(&url).header("User-Agent", "MyIPTV-updater").send().await.map_err(|e| e.to_string())?;
    if !r.status().is_success() {
        return Err(format!("HTTP {}", r.status().as_u16()));
    }
    let total = r.content_length().unwrap_or(size).max(1);
    let mut file = tokio::fs::File::create(&path).await.map_err(|e| e.to_string())?;
    let mut done: u64 = 0;
    let mut last = 0.0;
    let mut body = r.bytes_stream();
    while let Some(chunk) = body.next().await {
        let chunk = chunk.map_err(|e| e.to_string())?;
        file.write_all(&chunk).await.map_err(|e| e.to_string())?;
        done += chunk.len() as u64;
        let p = done as f64 / total as f64;
        if p - last >= 0.01 {
            last = p;
            let _ = app.emit("update-progress", p.min(1.0));
        }
    }
    file.flush().await.map_err(|e| e.to_string())?;
    if size > 0 && done != size {
        let _ = tokio::fs::remove_file(&path).await;
        return Err("téléchargement incomplet".into());
    }
    Ok(path.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_release_and_apk() {
        let v = serde_json::json!({
            "tag_name": "v0.6.0", "body": "Notes", "html_url": "https://github.com/barracudapps/MyIPTV/releases/tag/v0.6.0",
            "assets": [
                { "name": "latest.json", "browser_download_url": "x", "size": 1 },
                { "name": "MyIPTV_0.6.0_android.apk", "browser_download_url": "https://github.com/barracudapps/MyIPTV/releases/download/v0.6.0/MyIPTV_0.6.0_android.apk", "size": 42 }
            ]
        });
        let r = parse_release(&v).unwrap();
        assert_eq!(r.version, "0.6.0");
        let apk = r.apk.unwrap();
        assert_eq!(apk.size, 42);
        assert!(allowed(&apk.url));
        assert!(!allowed("https://evil.example/MyIPTV.apk"));
    }
}
