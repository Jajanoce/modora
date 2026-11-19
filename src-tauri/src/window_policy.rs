//! Window close policy for the desktop shell (INC-EXIT-001).
//!
//! Tauri exits automatically only when its window list is empty, and the hidden overlay window
//! stays in that list, so closing the main window left the process alive with no UI. On Linux
//! closing the main window now ends the app, and closing the floating avatar goes back to the
//! main window. Other platforms keep their previous behavior.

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
    /// Keep the app alive: hide the overlay and show the main window again.
    DismissOverlay,
    /// Leave the default behavior untouched.
    Ignore,
}

/// Decision for the current platform.
pub fn close_action(label: &str, kind: WindowEventKind) -> CloseAction {
    close_action_for(label, kind, cfg!(target_os = "linux"))
}

/// Platform-independent core of the policy, so it can be tested on any OS.
pub fn close_action_for(label: &str, kind: WindowEventKind, linux: bool) -> CloseAction {
    if !linux {
        return CloseAction::Ignore;
    }
    match (label, kind) {
        ("main", WindowEventKind::CloseRequested | WindowEventKind::Destroyed) => CloseAction::ExitApp,
        ("overlay", WindowEventKind::CloseRequested) => CloseAction::DismissOverlay,
        _ => CloseAction::Ignore,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linux_main_close_or_destroy_exits_the_app() {
        assert_eq!(close_action_for("main", WindowEventKind::CloseRequested, true), CloseAction::ExitApp);
        assert_eq!(close_action_for("main", WindowEventKind::Destroyed, true), CloseAction::ExitApp);
    }

    #[test]
    fn linux_overlay_close_request_returns_to_main_instead_of_exiting() {
        assert_eq!(close_action_for("overlay", WindowEventKind::CloseRequested, true), CloseAction::DismissOverlay);
    }

    #[test]
    fn linux_overlay_destroy_and_other_events_are_ignored() {
        assert_eq!(close_action_for("overlay", WindowEventKind::Destroyed, true), CloseAction::Ignore);
        assert_eq!(close_action_for("main", WindowEventKind::Other, true), CloseAction::Ignore);
        assert_eq!(close_action_for("overlay", WindowEventKind::Other, true), CloseAction::Ignore);
    }

    #[test]
    fn unknown_window_labels_are_ignored() {
        assert_eq!(close_action_for("settings", WindowEventKind::CloseRequested, true), CloseAction::Ignore);
        assert_eq!(close_action_for("", WindowEventKind::Destroyed, true), CloseAction::Ignore);
    }

    #[test]
    fn non_linux_platforms_keep_the_previous_behavior_for_every_event() {
        for label in ["main", "overlay", "other"] {
            for kind in [WindowEventKind::CloseRequested, WindowEventKind::Destroyed, WindowEventKind::Other] {
                assert_eq!(close_action_for(label, kind, false), CloseAction::Ignore);
            }
        }
    }
}
