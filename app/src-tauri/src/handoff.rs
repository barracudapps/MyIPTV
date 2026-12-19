//! « Continuer sur… » : reprise d'une lecture sur un autre appareil MyIPTV du réseau local.
//!
//! Chaque application native écoute (port 47821) quand la fonction est active et s'annonce par
//! mDNS (`_myiptv._tcp`) avec l'empreinte du code du foyer. Tous les messages sont chiffrés
//! avec la clé dérivée de ce code (voir `iptv_core::handoff`) :
//! - `POST /myiptv-handoff/play` : un autre appareil demande de reprendre une lecture ;
//! - `GET /myiptv-handoff/now` : ce qui est en lecture ici (reprise « tirée » par une TV, qui
//!   ne peut pas écouter elle-même).

use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use iptv_core::handoff::{self, Handoff};
use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tokio::sync::oneshot;

pub const HANDOFF_PORT: u16 = 47821;
const SERVICE: &str = "_myiptv._tcp.local.";
/// Au-delà, les messages mal chiffrés sont ignorés une minute (essais de code).
const MAX_FAILURES: u32 = 20;

struct Running {
    stop: oneshot::Sender<()>,
    mdns: Option<mdns_sd::ServiceDaemon>,
    port: u16,
}

#[derive(Default)]
pub struct HandoffState {
    running: Mutex<Option<Running>>,
    /// Code du foyer et clé dérivée.
    key: Mutex<Option<(String, [u8; 32])>>,
    now: Mutex<Option<Handoff>>,
    failures: Mutex<(u32, u64)>,
}

type Shared = Arc<HandoffState>;
type Res<T> = Result<T, String>;

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn random_nonce() -> Res<[u8; 12]> {
    let mut n = [0u8; 12];
    getrandom::getrandom(&mut n).map_err(|e| e.to_string())?;
    Ok(n)
}

impl HandoffState {
    fn key_for(&self, code: &str) -> [u8; 32] {
        let mut k = self.key.lock().unwrap();
        match k.as_ref() {
            Some((c, key)) if c == code => *key,
            _ => {
                let key = handoff::household_key(code);
                *k = Some((code.to_string(), key));
                key
            }
        }
    }
    fn current_key(&self) -> Option<[u8; 32]> {
        self.key.lock().unwrap().as_ref().map(|(_, k)| *k)
    }
    fn blocked(&self) -> bool {
        let f = self.failures.lock().unwrap();
        f.0 >= MAX_FAILURES && now() < f.1 + 60
    }
    fn failed(&self) {
        let mut f = self.failures.lock().unwrap();
        if now() >= f.1 + 60 {
            *f = (0, now());
        }
        f.0 += 1;
    }
}

fn cors(mut r: Response) -> Response {
    let h = r.headers_mut();
    h.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static("*"));
    h.insert(header::ACCESS_CONTROL_ALLOW_METHODS, HeaderValue::from_static("GET, POST"));
    h.insert(header::ACCESS_CONTROL_ALLOW_HEADERS, HeaderValue::from_static("content-type"));
    h.insert("access-control-allow-private-network", HeaderValue::from_static("true"));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    r
}

#[derive(Clone)]
struct Ctx {
    st: Shared,
    app: AppHandle,
}

async fn play(State(c): State<Ctx>, body: Bytes) -> Response {
    if c.st.blocked() || body.len() > 64 * 1024 {
        return cors(StatusCode::TOO_MANY_REQUESTS.into_response());
    }
    let Some(key) = c.st.current_key() else { return cors(StatusCode::SERVICE_UNAVAILABLE.into_response()) };
    match handoff::receive(&key, &body, now() as i64) {
        Ok(h) => {
            let _ = c.app.emit("handoff-received", h);
            cors(StatusCode::NO_CONTENT.into_response())
        }
        Err(_) => {
            c.st.failed();
            cors(StatusCode::FORBIDDEN.into_response())
        }
    }
}

async fn current(State(c): State<Ctx>) -> Response {
    let Some(key) = c.st.current_key() else { return cors(StatusCode::SERVICE_UNAVAILABLE.into_response()) };
    let Some(mut h) = c.st.now.lock().unwrap().clone() else { return cors(StatusCode::NO_CONTENT.into_response()) };
    // Horodatage de la réponse : la position a pu avancer depuis la dernière publication.
    h.at = now() as i64;
    let Ok(nonce) = random_nonce() else { return cors(StatusCode::INTERNAL_SERVER_ERROR.into_response()) };
    let sealed = handoff::seal(&key, &serde_json::to_vec(&h).unwrap_or_default(), nonce);
    cors(([(header::CONTENT_TYPE, "application/octet-stream")], sealed).into_response())
}

fn stop_running(st: &HandoffState) {
    if let Some(r) = st.running.lock().unwrap().take() {
        let _ = r.stop.send(());
        if let Some(d) = r.mdns {
            let _ = d.shutdown();
        }
    }
}

/// Active la réception (ou change de code / de nom) : écoute et annonce sur le réseau.
#[tauri::command]
pub async fn handoff_start(app: AppHandle, st: tauri::State<'_, Shared>, code: String, name: String, device_id: String) -> Res<u16> {
    stop_running(&st);
    let code_clone = code.clone();
    let shared: Shared = st.inner().clone();
    // Dérivation coûteuse : hors de la boucle asynchrone.
    tokio::task::spawn_blocking(move || {
        shared.key_for(&code_clone);
    })
    .await
    .map_err(|e| e.to_string())?;
    let listener = match tokio::net::TcpListener::bind(("0.0.0.0", HANDOFF_PORT)).await {
        Ok(l) => l,
        Err(_) => tokio::net::TcpListener::bind(("0.0.0.0", 0)).await.map_err(|e| format!("Réseau indisponible : {e}"))?,
    };
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let ctx = Ctx { st: st.inner().clone(), app };
    let router = Router::new()
        .route("/myiptv-handoff/play", axum::routing::post(play).options(|| async { cors(StatusCode::NO_CONTENT.into_response()) }))
        .route("/myiptv-handoff/now", get(current).options(|| async { cors(StatusCode::NO_CONTENT.into_response()) }))
        .route("/myiptv-handoff", get(|| async { cors("MyIPTV".into_response()) }))
        .with_state(ctx);
    let (tx, rx) = oneshot::channel();
    tauri::async_runtime::spawn(async move {
        let _ = axum::serve(listener, router).with_graceful_shutdown(async { let _ = rx.await; }).await;
    });
    // Annonce mDNS : facultative (réseau sans multicast : l'adresse peut être saisie à la main).
    let mdns = mdns_sd::ServiceDaemon::new().ok().and_then(|d| {
        let host = format!("myiptv-{}.local.", device_id.chars().filter(|c| c.is_ascii_alphanumeric()).take(12).collect::<String>());
        let ips: Vec<std::net::IpAddr> = crate::share::local_addresses().iter().filter_map(|a| a.parse().ok()).collect();
        let props = [("tag", handoff::household_tag(&code)), ("id", device_id.clone()), ("name", name.clone())];
        let instance: String = name.chars().filter(|c| !c.is_control() && *c != '.').take(40).collect();
        let info = mdns_sd::ServiceInfo::new(SERVICE, if instance.is_empty() { "MyIPTV" } else { &instance }, &host, &ips[..], port, &props[..]).ok()?;
        d.register(info).ok()?;
        Some(d)
    });
    *st.running.lock().unwrap() = Some(Running { stop: tx, mdns, port });
    Ok(port)
}

#[tauri::command]
pub fn handoff_stop(st: tauri::State<'_, Shared>) {
    stop_running(&st);
}

/// Lecture en cours sur cet appareil (`None` : rien), servie aux appareils qui la demandent.
#[tauri::command]
pub fn handoff_publish(st: tauri::State<'_, Shared>, state: Option<Handoff>) {
    *st.now.lock().unwrap() = state;
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Peer {
    id: String,
    name: String,
    host: String,
    port: u16,
    /// Même code du foyer que cet appareil.
    same_household: bool,
}

/// Appareils MyIPTV annoncés sur le réseau (2,5 s d'écoute).
#[tauri::command]
pub async fn handoff_discover(code: String, device_id: String) -> Res<Vec<Peer>> {
    let tag = handoff::household_tag(&code);
    tokio::task::spawn_blocking(move || {
        let Ok(daemon) = mdns_sd::ServiceDaemon::new() else { return vec![] };
        let Ok(rx) = daemon.browse(SERVICE) else { return vec![] };
        let deadline = std::time::Instant::now() + Duration::from_millis(2500);
        let mut out: Vec<Peer> = Vec::new();
        while let Some(left) = deadline.checked_duration_since(std::time::Instant::now()) {
            match rx.recv_timeout(left) {
                Ok(mdns_sd::ServiceEvent::ServiceResolved(info)) => {
                    let id = info.get_property_val_str("id").unwrap_or_default().to_string();
                    if id == device_id || out.iter().any(|p| p.id == id) {
                        continue;
                    }
                    let Some(ip) = info.get_addresses().iter().find(|a| a.is_ipv4()).or_else(|| info.get_addresses().iter().next()) else { continue };
                    out.push(Peer {
                        id,
                        name: info.get_property_val_str("name").unwrap_or("MyIPTV").to_string(),
                        host: ip.to_string(),
                        port: info.get_port(),
                        same_household: info.get_property_val_str("tag") == Some(tag.as_str()),
                    });
                }
                Ok(_) => {}
                Err(_) => break,
            }
        }
        let _ = daemon.shutdown();
        out
    })
    .await
    .map_err(|e| e.to_string())
}

fn base(host: &str, port: u16) -> String {
    if host.contains(':') && !host.starts_with('[') {
        format!("http://[{host}]:{port}")
    } else {
        format!("http://{host}:{port}")
    }
}

/// Demande à un autre appareil de reprendre la lecture.
#[tauri::command]
pub async fn handoff_send(st: tauri::State<'_, Shared>, http: tauri::State<'_, Arc<crate::state::AppState>>, code: String, host: String, port: u16, payload: Handoff) -> Res<()> {
    let key = st.key_for(&code);
    let sealed = handoff::seal(&key, &serde_json::to_vec(&payload).map_err(|e| e.to_string())?, random_nonce()?);
    let r = http
        .http
        .post(format!("{}/myiptv-handoff/play", base(&host, port)))
        .timeout(Duration::from_secs(6))
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .body(sealed)
        .send()
        .await
        .map_err(|_| "appareil injoignable".to_string())?;
    match r.status().as_u16() {
        200..=299 => Ok(()),
        403 => Err("code du foyer différent sur cet appareil".into()),
        503 => Err("réception désactivée sur cet appareil".into()),
        s => Err(format!("HTTP {s}")),
    }
}

/// Ce qui est en lecture sur un autre appareil (pour le reprendre ici).
#[tauri::command]
pub async fn handoff_fetch(st: tauri::State<'_, Shared>, http: tauri::State<'_, Arc<crate::state::AppState>>, code: String, host: String, port: u16) -> Res<Option<Handoff>> {
    let key = st.key_for(&code);
    let r = http.http.get(format!("{}/myiptv-handoff/now", base(&host, port))).timeout(Duration::from_secs(6)).send().await.map_err(|_| "appareil injoignable".to_string())?;
    if r.status().as_u16() == 204 {
        return Ok(None);
    }
    if !r.status().is_success() {
        return Err(format!("HTTP {}", r.status().as_u16()));
    }
    let body = r.bytes().await.map_err(|e| e.to_string())?;
    handoff::receive(&key, &body, now() as i64).map(Some)
}

/// Port d'écoute actuel (0 : réception désactivée).
#[tauri::command]
pub fn handoff_port(st: tauri::State<'_, Shared>) -> u16 {
    st.running.lock().unwrap().as_ref().map_or(0, |r| r.port)
}
