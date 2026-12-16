use std::{ffi::OsString, sync::Arc};
use tauri::Manager;

mod mod_host;
mod window_policy;
use mod_host::runtime::{mods_dir, AppEvents, ConversationState, ModHostState, OriginPolicy};
use window_policy::{close_action, CloseAction, WindowEventKind};

// Preserve the Core startup prefix from 6b3f184, restored by 6574ceb.
const TAURI_STARTUP_ERROR: &str = "error while running tauri application";

/// Explicit safe-mode flag, independent of the host's unclean-start detection.
fn mod_safe_mode_requested(arguments: impl IntoIterator<Item = OsString>) -> bool {
    arguments
        .into_iter()
        .any(|argument| argument.as_os_str() == "--mod-safe-mode")
}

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
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri::plugin::Builder::<_, ()>::new("companion-turn")
                .invoke_handler(tauri::generate_handler![
                    mod_host::runtime::companion_turn_boundary
                ])
                .build(),
        );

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

    let app = builder
        .setup(|app| {
            let policy = OriginPolicy::from_config(app.config());
            let events = Arc::new(AppEvents::new(app.handle().clone()));
            let state = match app.path().app_data_dir() {
                Ok(directory) => ModHostState::start(
                    &mods_dir(&directory),
                    mod_safe_mode_requested(std::env::args_os()),
                    policy,
                    events,
                ),
                // A missing app-data directory must not prevent Core from starting.
                Err(_) => ModHostState::unavailable("E_STORAGE", policy, events),
            };
            // Seed the ordered mailbox with the current flags before any command
            // can report a transition, then manage both halves.
            let conversation = ConversationState::default();
            mod_host::runtime::attach_conversation(&state, &conversation);
            app.manage(state);
            app.manage(conversation);
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                if let Some(state) = window.app_handle().try_state::<ModHostState>() {
                    state.companion_document_destroyed(window.label());
                }
            }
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
            quit_app,
            mod_host::runtime::mod_host_get_snapshot,
            mod_host::runtime::mod_host_list,
            mod_host::runtime::mod_host_projection,
            mod_host::runtime::mod_host_screen_load,
            mod_host::runtime::mod_host_screen_create,
            mod_host::runtime::mod_host_screen_edit,
            mod_host::runtime::mod_host_screen_delete,
            mod_host::runtime::mod_host_screen_select,
            mod_host::runtime::mod_host_companion_apply,
            mod_host::runtime::mod_host_companion_clear,
            mod_host::runtime::mod_host_inspect_import,
            mod_host::runtime::mod_host_approve_import,
            mod_host::runtime::mod_host_install,
            mod_host::runtime::mod_host_update,
            mod_host::runtime::mod_host_activate,
            mod_host::runtime::mod_host_deactivate,
            mod_host::runtime::mod_host_rollback,
            mod_host::runtime::mod_host_uninstall,
            mod_host::runtime::mod_host_set_settings,
            mod_host::runtime::mod_host_purge,
            mod_host::runtime::mod_host_revoke,
            mod_host::runtime::mod_host_process_start,
            mod_host::runtime::mod_host_process_stop,
            mod_host::runtime::mod_host_process_pause,
            mod_host::runtime::mod_host_process_resume,
            mod_host::runtime::mod_host_process_status,
            mod_host::runtime::mod_host_conversation_state
        ])
        .build(tauri::generate_context!())
        .expect(TAURI_STARTUP_ERROR);

    // Clear the host's run marker only on the actual integration shutdown, so
    // killed or crashed runs remain detectable and can trigger automatic safe mode.
    app.run(|app_handle, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            if let Some(state) = app_handle.try_state::<ModHostState>() {
                state.shutdown();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::{mod_safe_mode_requested, TAURI_STARTUP_ERROR};

    #[test]
    fn safe_mode_requires_the_explicit_launch_flag() {
        assert!(!mod_safe_mode_requested(["utsuwa".into()]));
        assert!(mod_safe_mode_requested([
            "utsuwa".into(),
            "--mod-safe-mode".into()
        ]));
        assert!(!mod_safe_mode_requested(["--mod-safe-mode=false".into()]));
    }

    #[cfg(unix)]
    #[test]
    fn safe_mode_accepts_non_unicode_launch_arguments() {
        use std::{ffi::OsString, os::unix::ffi::OsStringExt};

        let executable = OsString::from_vec(vec![0xff]);
        assert!(mod_safe_mode_requested([
            executable.clone(),
            "--mod-safe-mode".into()
        ]));
        assert!(!mod_safe_mode_requested([executable]));
    }

    #[test]
    fn tauri_startup_keeps_the_original_fatal_prefix() {
        assert_eq!(TAURI_STARTUP_ERROR, "error while running tauri application");
    }

    #[test]
    fn companion_commands_are_registered_in_the_invoke_handler() {
        let source = include_str!("lib.rs");
        assert!(source.contains("mod_host::runtime::mod_host_companion_apply,"));
        assert!(source.contains("mod_host::runtime::mod_host_companion_clear,"));
    }

    #[test]
    fn companion_turn_capability_is_local_and_scoped_to_one_plugin_permission() {
        let capability = concat!(env!("CARGO_MANIFEST_DIR"), "/capabilities/companion-turn.json");
        let document: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(capability).expect("companion turn capability"),
        )
        .unwrap();
        assert_eq!(document["identifier"], "companion-turn");
        assert_eq!(document["local"], true);
        assert_eq!(document["windows"], serde_json::json!(["main", "overlay"]));
        assert_eq!(
            document["permissions"],
            serde_json::json!(["companion-turn:allow-companion-turn-boundary"])
        );
        assert!(document.get("remote").is_none());
    }
}
