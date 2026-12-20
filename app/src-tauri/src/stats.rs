//! Mesures système pour le mode « Hacker » : processeur et mémoire de l'application.

use std::sync::Mutex;

use serde::Serialize;
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, RefreshKind, System};

pub struct StatsState {
    sys: Mutex<System>,
    pid: Pid,
}

impl Default for StatsState {
    fn default() -> Self {
        let sys = System::new_with_specifics(RefreshKind::nothing());
        Self { sys: Mutex::new(sys), pid: Pid::from_u32(std::process::id()) }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SysStats {
    /// Processeur utilisé par MyIPTV (% d'un cœur, peut dépasser 100).
    process_cpu: f32,
    /// Processeur de la machine (% de l'ensemble des cœurs).
    system_cpu: f32,
    cores: usize,
    /// Mémoire résidente de MyIPTV (octets).
    process_memory: u64,
    total_memory: u64,
    used_memory: u64,
}

/// Mesure depuis l'appel précédent (le mode Hacker interroge chaque seconde).
#[tauri::command]
pub fn sys_stats(st: tauri::State<'_, StatsState>) -> SysStats {
    let mut sys = st.sys.lock().unwrap();
    sys.refresh_cpu_usage();
    sys.refresh_memory();
    sys.refresh_processes_specifics(ProcessesToUpdate::Some(&[st.pid]), true, ProcessRefreshKind::nothing().with_cpu().with_memory());
    let (cpu, mem) = sys.process(st.pid).map(|p| (p.cpu_usage(), p.memory())).unwrap_or_default();
    SysStats {
        process_cpu: cpu,
        system_cpu: sys.global_cpu_usage(),
        cores: sys.cpus().len(),
        process_memory: mem,
        total_memory: sys.total_memory(),
        used_memory: sys.used_memory(),
    }
}

/// Place occupée sur le disque par MyIPTV, par usage (octets).
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct StorageUsage {
    sources: u64,
    guides: u64,
    metadata: u64,
    timeshift: u64,
    updates: u64,
    recordings: u64,
}

fn dir_size(p: &std::path::Path) -> u64 {
    let Ok(rd) = std::fs::read_dir(p) else { return 0 };
    rd.flatten()
        .map(|e| match e.metadata() {
            Ok(m) if m.is_dir() => dir_size(&e.path()),
            Ok(m) => m.len(),
            Err(_) => 0,
        })
        .sum()
}

/// Tableau de bord : cache, pause du direct, mises à jour et enregistrements.
#[tauri::command]
pub async fn storage_usage(st: tauri::State<'_, std::sync::Arc<crate::state::AppState>>) -> Result<StorageUsage, String> {
    let cache = st.cache_dir.clone();
    let rec = st.recorder.dir.clone();
    tokio::task::spawn_blocking(move || StorageUsage {
        sources: dir_size(&cache.join("sources")),
        guides: dir_size(&cache.join("epg")),
        metadata: dir_size(&cache.join("meta")),
        timeshift: dir_size(&cache.join("timeshift")),
        updates: dir_size(&cache.join("updates")),
        recordings: dir_size(&rec),
    })
    .await
    .map_err(|e| e.to_string())
}

/// Réglages › « Vider le cache » : listes, guides, métadonnées et mises à jour téléchargées,
/// tout ce qui se retélécharge. Configuration, profils, progression et enregistrements restent.
#[tauri::command]
pub async fn clear_cache(st: tauri::State<'_, std::sync::Arc<crate::state::AppState>>) -> Result<(), String> {
    let cache = st.cache_dir.clone();
    tokio::task::spawn_blocking(move || {
        for d in ["sources", "epg", "meta", "updates"] {
            let p = cache.join(d);
            if p.exists() {
                std::fs::remove_dir_all(&p).map_err(|e| e.to_string())?;
            }
            // Les écritures suivantes supposent le dossier présent (créé au lancement).
            std::fs::create_dir_all(&p).map_err(|e| e.to_string())?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
