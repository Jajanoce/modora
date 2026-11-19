//! Window close policy for the desktop shell (INC-EXIT-001, INC-OVERLAY-SETTINGS-001).
//!
//! Tauri exits automatically only when its window list is empty, and the hidden overlay window
//! stays in that list, so closing the main window left the process alive with no UI. On Linux
//! closing the main window now ends the app, except while the floating avatar is visible: then
//! the main window (e.g. Settings) is only hidden and the avatar keeps running. Closing the
//! floating avatar goes back to the main window. Other platforms keep their previous behavior.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowEventKind {
    CloseRequested,
    Destroyed,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CloseAction {
    /// End the whole application (all windows and their web processes).
    ExitApp,
    /// Keep the app alive: hide the main window; the visible floating avatar stays.
    HideMain,
    /// Keep the app alive: hide the overlay and show the main window again.
    DismissOverlay,
    /// Leave the default behavior untouched.
    Ignore,
}

/// Decision for the current platform.
pub fn close_action(label: &str, kind: WindowEventKind, overlay_visible: bool) -> CloseAction {
    close_action_for(label, kind, cfg!(target_os = "linux"), overlay_visible)
}

/// Platform-independent core of the policy, so it can be tested on any OS.
pub fn close_action_for(label: &str, kind: WindowEventKind, linux: bool, overlay_visible: bool) -> CloseAction {
    if !linux {
        return CloseAction::Ignore;
    }
    match (label, kind) {
        ("main", WindowEventKind::CloseRequested) if overlay_visible => CloseAction::HideMain,
        ("main", WindowEventKind::CloseRequested) => CloseAction::ExitApp,
        // Already destroyed (forced): keep running only if the visible overlay is the user's UI.
        ("main", WindowEventKind::Destroyed) if overlay_visible => CloseAction::Ignore,
        ("main", WindowEventKind::Destroyed) => CloseAction::ExitApp,
        ("overlay", WindowEventKind::CloseRequested) => CloseAction::DismissOverlay,
        _ => CloseAction::Ignore,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LINUX: bool = true;

    #[test]
    fn linux_main_close_or_destroy_exits_when_the_overlay_is_not_visible() {
        assert_eq!(close_action_for("main", WindowEventKind::CloseRequested, LINUX, false), CloseAction::ExitApp);
        assert_eq!(close_action_for("main", WindowEventKind::Destroyed, LINUX, false), CloseAction::ExitApp);
    }

    #[test]
    fn linux_main_close_request_hides_main_and_keeps_the_app_while_the_overlay_is_visible() {
        assert_eq!(close_action_for("main", WindowEventKind::CloseRequested, LINUX, true), CloseAction::HideMain);
    }

    #[test]
    fn linux_main_destroyed_with_a_visible_overlay_does_not_end_the_app() {
        assert_eq!(close_action_for("main", WindowEventKind::Destroyed, LINUX, true), CloseAction::Ignore);
    }

    #[test]
    fn linux_overlay_close_request_returns_to_main_instead_of_exiting() {
        for overlay_visible in [false, true] {
            assert_eq!(
                close_action_for("overlay", WindowEventKind::CloseRequested, LINUX, overlay_visible),
                CloseAction::DismissOverlay
            );
        }
    }

    #[test]
    fn linux_overlay_destroy_and_other_events_are_ignored() {
        for overlay_visible in [false, true] {
            assert_eq!(close_action_for("overlay", WindowEventKind::Destroyed, LINUX, overlay_visible), CloseAction::Ignore);
            assert_eq!(close_action_for("main", WindowEventKind::Other, LINUX, overlay_visible), CloseAction::Ignore);
            assert_eq!(close_action_for("overlay", WindowEventKind::Other, LINUX, overlay_visible), CloseAction::Ignore);
        }
    }

    #[test]
    fn unknown_window_labels_are_ignored() {
        assert_eq!(close_action_for("settings", WindowEventKind::CloseRequested, LINUX, true), CloseAction::Ignore);
        assert_eq!(close_action_for("", WindowEventKind::Destroyed, LINUX, false), CloseAction::Ignore);
    }

    #[test]
    fn non_linux_platforms_keep_the_previous_behavior_for_every_event() {
        for label in ["main", "overlay", "other"] {
            for kind in [WindowEventKind::CloseRequested, WindowEventKind::Destroyed, WindowEventKind::Other] {
                for overlay_visible in [false, true] {
                    assert_eq!(close_action_for(label, kind, false, overlay_visible), CloseAction::Ignore);
                }
            }
        }
    }
}
