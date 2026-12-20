//! Startup WebKit environment workaround for the overlay WebGL failure (S10/S8).
//!
//! On CachyOS/Hyprland with NVIDIA, WebKitGTK 2.54's GBM WebGL path fails to
//! create its ANGLE shared renderer (`DisplayEGL.cpp:554 createContext:
//! Failed to create a shared renderer: eglCreateContext failed`) and the
//! overlay WebGL context creation falls back to textures too late, showing
//! "WebGL is unavailable". `WEBKIT_WEBGL_DISABLE_GBM=1` selects WebKitGTK's
//! texture-backed WebGL path directly. It is only applied when the existing
//! environment gate (`webkitCompositing`: CachyOS or Hyprland) is active and
//! an NVIDIA driver is present, and never overrides a value the user set.

/// Environment variable read by WebKitGTK to skip the GBM WebGL path.
pub const WEBGL_DISABLE_GBM_ENV: &str = "WEBKIT_WEBGL_DISABLE_GBM";

/// Gate: only CachyOS/Hyprland (`webkit_compositing`) on NVIDIA.
pub fn should_disable_gbm(webkit_compositing: bool, nvidia: bool) -> bool {
    webkit_compositing && nvidia
}

/// Returns the value to set, or `None` when the gate is off or the user
/// already set the variable explicitly.
pub fn desired_disable_gbm_value(
    webkit_compositing: bool,
    nvidia: bool,
    existing: Option<&std::ffi::OsStr>,
) -> Option<&'static str> {
    if existing.is_some() || !should_disable_gbm(webkit_compositing, nvidia) {
        return None;
    }
    Some("1")
}

/// Applies the environment variable before WebKit processes are spawned.
pub fn configure_startup_environment(webkit_compositing: bool, nvidia: bool) -> bool {
    let existing = std::env::var_os(WEBGL_DISABLE_GBM_ENV);
    let Some(value) = desired_disable_gbm_value(webkit_compositing, nvidia, existing.as_deref())
    else {
        if should_disable_gbm(webkit_compositing, nvidia) {
            eprintln!(
                "[webkit_env] INFO webkitWebgl=user-override {WEBGL_DISABLE_GBM_ENV} already set"
            );
        }
        return false;
    };
    std::env::set_var(WEBGL_DISABLE_GBM_ENV, value);
    eprintln!(
        "[webkit_env] INFO webkitWebgl=textures reason=nvidia-gbm-shared-renderer webkitCompositing={webkit_compositing} nvidia={nvidia}"
    );
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsStr;

    #[test]
    fn gates_gbm_workaround_to_webkit_compositing_and_nvidia() {
        assert!(should_disable_gbm(true, true));
        assert!(!should_disable_gbm(true, false));
        assert!(!should_disable_gbm(false, true));
        assert!(!should_disable_gbm(false, false));
    }

    #[test]
    fn selects_value_only_when_gated_and_user_has_not_set_it() {
        assert_eq!(desired_disable_gbm_value(true, true, None), Some("1"));
        assert_eq!(desired_disable_gbm_value(true, false, None), None);
        assert_eq!(desired_disable_gbm_value(false, true, None), None);
        assert_eq!(desired_disable_gbm_value(false, false, None), None);
        assert_eq!(
            desired_disable_gbm_value(true, true, Some(OsStr::new("0"))),
            None
        );
        assert_eq!(
            desired_disable_gbm_value(true, true, Some(OsStr::new("1"))),
            None
        );
        assert_eq!(
            desired_disable_gbm_value(true, true, Some(OsStr::new(""))),
            None
        );
    }

    #[test]
    fn configure_is_noop_when_gate_is_off() {
        assert!(!configure_startup_environment(false, false));
        assert!(!configure_startup_environment(true, false));
        assert!(!configure_startup_environment(false, true));
    }
}
