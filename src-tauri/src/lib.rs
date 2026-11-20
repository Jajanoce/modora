use tauri::Manager;

mod window_policy;
use window_policy::{close_action, CloseAction, WindowEventKind};

#[tauri::command]
fn show_overlay(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("overlay") {
        window.show().map_err(|e| e.to_string())?;
        window.set_focus().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn toggle_overlay(app: tauri::AppHandle) -> Result<bool, String> {
    if let Some(window) = app.get_webview_window("overlay") {
        let visible = window.is_visible().map_err(|e| e.to_string())?;
        if visible {
            window.hide().map_err(|e| e.to_string())?;
            Ok(false)
        } else {
            window.show().map_err(|e| e.to_string())?;
            window.set_focus().map_err(|e| e.to_string())?;
            Ok(true)
        }
    } else {
        Err("Overlay window not found".to_string())
    }
}

/// Ends the application from the UI (main window button or overlay rail). Runs Tauri's normal
/// exit sequence, which closes every window and their WebKit processes.
#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}

/// Floating avatar closed by the window manager: return to the main window instead of leaving
/// the app without visible windows. If the main window is gone there is nothing to return to.
fn dismiss_overlay(app: &tauri::AppHandle) {
    if let Some(overlay) = app.get_webview_window("overlay") {
        let _ = overlay.hide();
    }
    match app.get_webview_window("main") {
        Some(main) => {
            let _ = main.show();
            let _ = main.set_focus();
        }
        None => app.exit(0),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_opener::init());

    // Updates ship as signed installers, so the updater is desktop-only.
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init());

    // WebKitGTK denies getUserMedia unless the app answers the permission request,
    // so voice input never worked on Linux. Mac and Windows keep their own prompts.
    #[cfg(target_os = "linux")]
    let builder = builder.on_permission_request(|_, kind| match kind {
        tauri::webview::PermissionKind::Microphone => tauri::webview::PermissionResponse::Allow,
        _ => tauri::webview::PermissionResponse::Default,
    });

    builder
        .on_window_event(|window, event| {
            let kind = match event {
                tauri::WindowEvent::CloseRequested { .. } => WindowEventKind::CloseRequested,
                tauri::WindowEvent::Destroyed => WindowEventKind::Destroyed,
                _ => WindowEventKind::Other,
            };
            let overlay_visible = window
                .app_handle()
                .get_webview_window("overlay")
                .and_then(|w| w.is_visible().ok())
                .unwrap_or(false);
            match close_action(window.label(), kind, overlay_visible) {
                CloseAction::ExitApp => window.app_handle().exit(0),
                CloseAction::HideMain => {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                    }
                    let _ = window.hide();
                }
                CloseAction::DismissOverlay => {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                    }
                    dismiss_overlay(window.app_handle());
                }
                CloseAction::Ignore => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            show_overlay,
            toggle_overlay,
            quit_app
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod mod_host;
