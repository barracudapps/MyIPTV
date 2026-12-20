mod commands;
mod handoff;
mod library;
mod recorder;
mod remote;
mod cast;
mod server;
mod share;
mod state;
mod stats;
mod timeshift;
mod transcode;
mod update;

use std::sync::Arc;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default().plugin(tauri_plugin_opener::init()).plugin(tauri_plugin_notification::init());
    // Mises à jour automatiques : bureau seulement (Android passe par le store ou l'APK).
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build()).plugin(tauri_plugin_process::init());
    builder
        .setup(|app| {
            let cache_dir = app.path().app_cache_dir()?;
            // Enregistrements dans le dossier Vidéos de l'utilisateur, faciles à retrouver.
            let recordings_dir = app.path().video_dir().map(|d| d.join("MyIPTV")).or_else(|_| app.path().app_local_data_dir().map(|d| d.join("recordings")))?;
            // Port choisi par l'OS, réservé avant la création de la fenêtre.
            let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
            listener.set_nonblocking(true)?;
            let port = listener.local_addr()?.port();
            let state = Arc::new(state::AppState::new(cache_dir, recordings_dir, port));
            state.recorder.start_loop();
            let router = server::router(state.clone());
            tauri::async_runtime::spawn(async move {
                match tokio::net::TcpListener::from_std(listener) {
                    Ok(l) => {
                        if let Err(e) = axum::serve(l, router).await {
                            log::error!("serveur local arrêté : {e}");
                        }
                    }
                    Err(e) => log::error!("serveur local : {e}"),
                }
            });
            app.manage(state);
            app.manage(Arc::new(share::ShareState::default()));
            app.manage(Arc::new(remote::RemoteState::default()));
            app.manage(Arc::new(cast::CastState::default()));
            app.manage(stats::StatsState::default());
            app.manage(Arc::new(handoff::HandoffState::default()));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::load_source,
            commands::preview_source,
            commands::remove_source,
            commands::load_epg,
            commands::programmes,
            commands::search_programmes,
            commands::catchup_url,
            commands::play,
            commands::stop_playback,
            commands::timeshift_status,
            library::vod_query,
            library::vod_facets,
            library::vod_search,
            library::vod_by_tmdb,
            library::vod_detail,
            library::person,
            commands::jellyfin_login,
            commands::log_frontend,
            commands::rec_list,
            commands::rec_schedule,
            commands::rec_cancel,
            commands::rec_info,
            commands::probe_stream,
            commands::save_file,
            commands::open_stream,
            share::share_start,
            stats::sys_stats,
            stats::storage_usage,
            stats::clear_cache,
            cast::cast_discover,
            cast::cast_start,
            cast::cast_control,
            cast::cast_stop,
            cast::cast_status,
            share::share_status,
            share::share_stop,
            share::share_fetch,
            remote::remote_start,
            remote::remote_stop,
            remote::remote_active,
            remote::remote_publish,
            update::latest_release,
            handoff::handoff_start,
            handoff::handoff_stop,
            handoff::handoff_publish,
            handoff::handoff_discover,
            handoff::handoff_send,
            handoff::handoff_fetch,
            handoff::handoff_port,
            update::download_apk,
        ])
        .run(tauri::generate_context!())
        .expect("erreur au lancement de MyIPTV");
}
