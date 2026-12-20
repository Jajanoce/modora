//! Linux environment detection for workaround gating (S8).
//!
//! Modora is Linux-only. This module is the single source of truth for the
//! environment gates used by later workaround tasks:
//! - WebKitGTK compositing workarounds: CachyOS or Hyprland.
//! - Bluetooth A2DP compatibility eligibility: CachyOS or PipeWire.
//!
//! `MODORA_ENV_WORKAROUNDS=0|1` only forces the workaround flags for A/B
//! diagnosis; raw detection is always preserved for diagnostics.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;
use std::sync::OnceLock;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformWorkarounds {
    pub webkit_compositing: bool,
    pub a2dp_compat_eligible: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformEnvironment {
    pub is_cachyos: bool,
    pub hyprland: bool,
    pub pipewire: bool,
    pub workarounds: PlatformWorkarounds,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct OsRelease {
    pub id: String,
    pub id_like: Vec<String>,
}

impl OsRelease {
    pub fn is_cachyos(&self) -> bool {
        self.id.eq_ignore_ascii_case("cachyos")
            || self
                .id_like
                .iter()
                .any(|item| item.eq_ignore_ascii_case("cachyos"))
    }
}

fn parse_os_release_value(raw: &str) -> String {
    let raw = raw.trim();
    let bytes = raw.as_bytes();
    if bytes.len() >= 2
        && (bytes[0] == b'"' || bytes[0] == b'\'')
        && bytes[bytes.len() - 1] == bytes[0]
    {
        let quote = bytes[0];
        let inner = &raw[1..raw.len() - 1];
        let mut value = String::with_capacity(inner.len());
        let mut escaped = false;
        for ch in inner.chars() {
            if escaped {
                value.push(ch);
                escaped = false;
            } else if ch == '\\' && quote == b'"' {
                escaped = true;
            } else {
                value.push(ch);
            }
        }
        if escaped {
            value.push('\\');
        }
        value
    } else {
        raw.to_string()
    }
}

pub fn parse_os_release(content: &str) -> OsRelease {
    let mut release = OsRelease::default();
    for line in content.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let value = parse_os_release_value(value.trim());
        match key.trim() {
            "ID" => release.id = value,
            "ID_LIKE" => {
                release.id_like = value.split_whitespace().map(str::to_string).collect();
            }
            _ => {}
        }
    }
    release
}

fn env_nonempty<'a>(env: &'a HashMap<String, String>, key: &str) -> Option<&'a str> {
    env.get(key)
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
}

fn detect_hyprland(env: &HashMap<String, String>) -> bool {
    if env_nonempty(env, "HYPRLAND_INSTANCE_SIGNATURE").is_some() {
        return true;
    }
    env.get("XDG_CURRENT_DESKTOP")
        .is_some_and(|desktop| {
            desktop
                .split(':')
                .any(|token| token.trim().to_ascii_lowercase().contains("hyprland"))
        })
}

fn detect_pipewire<F>(env: &HashMap<String, String>, path_exists: F) -> bool
where
    F: Fn(&Path) -> bool,
{
    if let Some(runtime_dir) = env_nonempty(env, "XDG_RUNTIME_DIR") {
        if path_exists(&Path::new(runtime_dir).join("pipewire-0")) {
            return true;
        }
    }
    env_nonempty(env, "PIPEWIRE_REMOTE").is_some()
}

/// NVIDIA proprietary driver presence for the WebKit WebGL workaround gate.
/// Checks the driver version node or the NVIDIA control device.
pub fn detect_nvidia<F>(path_exists: F) -> bool
where
    F: Fn(&Path) -> bool,
{
    path_exists(Path::new("/proc/driver/nvidia/version"))
        || path_exists(Path::new("/dev/nvidiactl"))
}

static NVIDIA: OnceLock<bool> = OnceLock::new();

pub fn nvidia_present() -> bool {
    *NVIDIA.get_or_init(|| detect_nvidia(|path| path.exists()))
}

fn apply_override(
    detected: PlatformWorkarounds,
    override_value: Option<&str>,
) -> PlatformWorkarounds {
    match override_value.map(str::trim) {
        Some("0") => PlatformWorkarounds::default(),
        Some("1") => PlatformWorkarounds {
            webkit_compositing: true,
            a2dp_compat_eligible: true,
        },
        _ => detected,
    }
}

pub fn detect_environment<F>(
    os_release: Option<&str>,
    env: &HashMap<String, String>,
    path_exists: F,
) -> PlatformEnvironment
where
    F: Fn(&Path) -> bool,
{
    let release = os_release.map(parse_os_release).unwrap_or_default();
    let is_cachyos = release.is_cachyos();
    let hyprland = detect_hyprland(env);
    let pipewire = detect_pipewire(env, &path_exists);
    let detected = PlatformWorkarounds {
        webkit_compositing: is_cachyos || hyprland,
        a2dp_compat_eligible: is_cachyos || pipewire,
    };
    let workarounds = apply_override(
        detected,
        env.get("MODORA_ENV_WORKAROUNDS").map(String::as_str),
    );
    PlatformEnvironment {
        is_cachyos,
        hyprland,
        pipewire,
        workarounds,
    }
}

static ENVIRONMENT: OnceLock<PlatformEnvironment> = OnceLock::new();

const DETECTION_ENV_KEYS: [&str; 5] = [
    "HYPRLAND_INSTANCE_SIGNATURE",
    "XDG_CURRENT_DESKTOP",
    "XDG_RUNTIME_DIR",
    "PIPEWIRE_REMOTE",
    "MODORA_ENV_WORKAROUNDS",
];

/// Reads only the environment variables the detection gates consume.
/// Unrelated values are never decoded, and a non-Unicode value of a relevant
/// variable is treated as unset.
fn detection_environment() -> HashMap<String, String> {
    let mut env = HashMap::new();
    for key in DETECTION_ENV_KEYS {
        if let Some(value) = std::env::var_os(key) {
            if let Ok(value) = value.into_string() {
                env.insert(key.to_string(), value);
            }
        }
    }
    env
}

pub fn detect() -> PlatformEnvironment {
    let os_release = std::fs::read_to_string("/etc/os-release").ok();
    let env = detection_environment();
    detect_environment(os_release.as_deref(), &env, |path| path.exists())
}

pub fn environment() -> &'static PlatformEnvironment {
    ENVIRONMENT.get_or_init(|| {
        let environment = detect();
        eprintln!(
            "[platform_env] INFO detected isCachyos={} hyprland={} pipewire={} webkitCompositing={} a2dpCompatEligible={}",
            environment.is_cachyos,
            environment.hyprland,
            environment.pipewire,
            environment.workarounds.webkit_compositing,
            environment.workarounds.a2dp_compat_eligible,
        );
        environment
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsStr;
    use std::os::unix::ffi::OsStrExt;
    use std::path::Path;
    use std::process::Command;

    fn env(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs
            .iter()
            .map(|(key, value)| ((*key).to_string(), (*value).to_string()))
            .collect()
    }

    fn no_paths(_: &Path) -> bool {
        false
    }

    fn exact_test_filter(name: &str) -> String {
        let module = module_path!();
        let prefix = format!("{}::", env!("CARGO_CRATE_NAME"));
        let module = module.strip_prefix(&prefix).unwrap_or(module);
        format!("{module}::{name}")
    }

    fn assert_single_test_child(output: &std::process::Output) {
        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(
            output.status.success(),
            "child failed: status={:?}\nstdout={stdout}\nstderr={stderr}",
            output.status
        );
        assert!(
            stdout.contains("1 passed"),
            "child did not run exactly one test:\nstdout={stdout}\nstderr={stderr}"
        );
    }

    #[test]
    fn real_detection_ignores_non_unicode_unrelated_environment() {
        const CHILD_MARKER: &str = "MODORA_PLATFORM_ENV_TEST_NON_UNICODE_CHILD";
        const UNRELATED_VAR: &str = "NON_UNICODE_UNRELATED_VALUE";
        if std::env::var_os(CHILD_MARKER).is_some() {
            let detected = environment();
            assert_eq!(
                std::env::var_os(UNRELATED_VAR).as_deref(),
                Some(OsStr::from_bytes(b"\xff"))
            );
            assert_eq!(detected, &detect());
            return;
        }

        let output = Command::new(std::env::current_exe().expect("current_exe"))
            .arg("--exact")
            .arg(exact_test_filter(
                "real_detection_ignores_non_unicode_unrelated_environment",
            ))
            .arg("--nocapture")
            .env(CHILD_MARKER, "1")
            .env(UNRELATED_VAR, OsStr::from_bytes(b"\xff"))
            .output()
            .expect("spawn child test");
        assert_single_test_child(&output);
    }

    #[test]
    fn non_unicode_relevant_environment_values_are_treated_as_unset() {
        const CHILD_MARKER: &str = "MODORA_PLATFORM_ENV_TEST_NON_UNICODE_RELEVANT_CHILD";
        if std::env::var_os(CHILD_MARKER).is_some() {
            let detected = detect();
            assert!(!detected.hyprland);
            assert!(!detected.pipewire);
            assert_eq!(
                detected.workarounds,
                PlatformWorkarounds {
                    webkit_compositing: detected.is_cachyos,
                    a2dp_compat_eligible: detected.is_cachyos,
                }
            );
            return;
        }

        let output = Command::new(std::env::current_exe().expect("current_exe"))
            .arg("--exact")
            .arg(exact_test_filter(
                "non_unicode_relevant_environment_values_are_treated_as_unset",
            ))
            .arg("--nocapture")
            .env(CHILD_MARKER, "1")
            .env_remove("HYPRLAND_INSTANCE_SIGNATURE")
            .env_remove("XDG_CURRENT_DESKTOP")
            .env_remove("XDG_RUNTIME_DIR")
            .env_remove("PIPEWIRE_REMOTE")
            .env_remove("MODORA_ENV_WORKAROUNDS")
            .env("HYPRLAND_INSTANCE_SIGNATURE", OsStr::from_bytes(b"\xff"))
            .env("XDG_CURRENT_DESKTOP", OsStr::from_bytes(b"\xff"))
            .env("XDG_RUNTIME_DIR", OsStr::from_bytes(b"\xff"))
            .env("PIPEWIRE_REMOTE", OsStr::from_bytes(b"\xff"))
            .env("MODORA_ENV_WORKAROUNDS", OsStr::from_bytes(b"\xff"))
            .output()
            .expect("spawn child test");
        assert_single_test_child(&output);
    }

    fn cachyos_content() -> &'static str {
        "NAME=\"CachyOS Linux\"\nID=cachyos\nID_LIKE=arch\n"
    }

    #[test]
    fn os_release_recognizes_cachyos_id_with_and_without_quotes() {
        assert!(parse_os_release(cachyos_content()).is_cachyos());
        assert!(parse_os_release("ID=\"cachyos\"\n").is_cachyos());
        assert!(parse_os_release("ID='cachyos'\n").is_cachyos());
        assert!(parse_os_release("  ID = \"cachyos\"  \n").is_cachyos());
        assert!(parse_os_release("ID=CachyOS\n").is_cachyos());
    }

    #[test]
    fn os_release_recognizes_cachyos_in_id_like() {
        assert!(parse_os_release("ID=some\nID_LIKE=\"arch cachyos\"\n").is_cachyos());
        assert!(parse_os_release("ID=some\nID_LIKE='cachyos arch'\n").is_cachyos());
        assert!(parse_os_release("ID=some\nID_LIKE=arch cachyos extra\n").is_cachyos());
        assert!(!parse_os_release("ID=some\nID_LIKE=\"arch\"\n").is_cachyos());
    }

    #[test]
    fn os_release_other_distros_empty_and_comments_are_not_cachyos() {
        for content in [
            "ID=arch\nID_LIKE=arch\n",
            "ID=fedora\n",
            "ID=ubuntu\nID_LIKE=\"debian\"\n",
            "",
            "# ID=cachyos\n",
            "NAME=\"CachyOS\"\n",
        ] {
            assert!(!parse_os_release(content).is_cachyos(), "{content:?}");
        }
        let parsed = detect_environment(None, &env(&[]), no_paths);
        assert!(!parsed.is_cachyos);
        let empty = detect_environment(Some(""), &env(&[]), no_paths);
        assert!(!empty.is_cachyos);
    }

    #[test]
    fn hyprland_detection_uses_signature_or_desktop() {
        let detected = detect_environment(
            Some("ID=arch\n"),
            &env(&[("HYPRLAND_INSTANCE_SIGNATURE", "abc123")]),
            no_paths,
        );
        assert!(detected.hyprland);

        let from_desktop = detect_environment(
            Some("ID=arch\n"),
            &env(&[("XDG_CURRENT_DESKTOP", "Hyprland")]),
            no_paths,
        );
        assert!(from_desktop.hyprland);

        let lower = detect_environment(
            Some("ID=arch\n"),
            &env(&[("XDG_CURRENT_DESKTOP", "hyprland")]),
            no_paths,
        );
        assert!(lower.hyprland);

        for pairs in [
            vec![],
            vec![("HYPRLAND_INSTANCE_SIGNATURE", "")],
            vec![("XDG_CURRENT_DESKTOP", "GNOME")],
        ] {
            assert!(!detect_environment(Some("ID=arch\n"), &env(&pairs), no_paths).hyprland);
        }
    }

    #[test]
    fn pipewire_detection_uses_runtime_socket_or_remote() {
        let env_vars = env(&[("XDG_RUNTIME_DIR", "/run/user/1000")]);
        let with_socket = detect_environment(Some("ID=arch\n"), &env_vars, |path| {
            path == Path::new("/run/user/1000/pipewire-0")
        });
        assert!(with_socket.pipewire);

        let missing_socket = detect_environment(Some("ID=arch\n"), &env_vars, no_paths);
        assert!(!missing_socket.pipewire);

        let remote = detect_environment(
            Some("ID=arch\n"),
            &env(&[("PIPEWIRE_REMOTE", "pipewire-0")]),
            no_paths,
        );
        assert!(remote.pipewire);

        let no_runtime = detect_environment(Some("ID=arch\n"), &env(&[]), no_paths);
        assert!(!no_runtime.pipewire);
        let empty_remote = detect_environment(
            Some("ID=arch\n"),
            &env(&[("PIPEWIRE_REMOTE", "")]),
            no_paths,
        );
        assert!(!empty_remote.pipewire);
    }

    #[test]
    fn override_zero_and_one_force_flags_while_preserving_detection() {
        let forced_off = detect_environment(
            Some(cachyos_content()),
            &env(&[("MODORA_ENV_WORKAROUNDS", "0")]),
            no_paths,
        );
        assert!(forced_off.is_cachyos);
        assert_eq!(
            forced_off.workarounds,
            PlatformWorkarounds {
                webkit_compositing: false,
                a2dp_compat_eligible: false,
            }
        );

        let forced_on = detect_environment(
            Some("ID=arch\n"),
            &env(&[("MODORA_ENV_WORKAROUNDS", "1")]),
            no_paths,
        );
        assert!(!forced_on.is_cachyos);
        assert!(!forced_on.hyprland);
        assert!(!forced_on.pipewire);
        assert_eq!(
            forced_on.workarounds,
            PlatformWorkarounds {
                webkit_compositing: true,
                a2dp_compat_eligible: true,
            }
        );
    }

    #[test]
    fn override_unset_garbage_and_empty_fall_back_to_detection() {
        for value in [None, Some(""), Some("garbage"), Some("2"), Some("true")] {
            let mut env_vars = env(&[("PIPEWIRE_REMOTE", "pipewire-0")]);
            if let Some(value) = value {
                env_vars.insert("MODORA_ENV_WORKAROUNDS".to_string(), value.to_string());
            }
            let detected = detect_environment(Some(cachyos_content()), &env_vars, no_paths);
            assert!(detected.is_cachyos);
            assert!(detected.pipewire);
            assert_eq!(
                detected.workarounds,
                PlatformWorkarounds {
                    webkit_compositing: true,
                    a2dp_compat_eligible: true,
                },
                "{value:?}"
            );

            let other = detect_environment(
                Some("ID=arch\n"),
                &env(&[("MODORA_ENV_WORKAROUNDS", value.unwrap_or(""))]),
                no_paths,
            );
            assert_eq!(other.workarounds, PlatformWorkarounds::default(), "{value:?}");
        }
    }

    #[test]
    fn flag_composition_gates_webkit_compositing_and_a2dp_eligible() {
        let none = detect_environment(Some("ID=arch\n"), &env(&[]), no_paths);
        assert_eq!(
            none.workarounds,
            PlatformWorkarounds {
                webkit_compositing: false,
                a2dp_compat_eligible: false,
            }
        );

        let cachyos = detect_environment(Some(cachyos_content()), &env(&[]), no_paths);
        assert_eq!(
            cachyos.workarounds,
            PlatformWorkarounds {
                webkit_compositing: true,
                a2dp_compat_eligible: true,
            }
        );

        let hyprland = detect_environment(
            Some("ID=arch\n"),
            &env(&[("HYPRLAND_INSTANCE_SIGNATURE", "abc")]),
            no_paths,
        );
        assert_eq!(
            hyprland.workarounds,
            PlatformWorkarounds {
                webkit_compositing: true,
                a2dp_compat_eligible: false,
            }
        );

        let pipewire = detect_environment(
            Some("ID=arch\n"),
            &env(&[("XDG_RUNTIME_DIR", "/run/user/1000")]),
            |_| true,
        );
        assert_eq!(
            pipewire.workarounds,
            PlatformWorkarounds {
                webkit_compositing: false,
                a2dp_compat_eligible: true,
            }
        );

        let hyprland_pipewire = detect_environment(
            Some("ID=arch\n"),
            &env(&[
                ("HYPRLAND_INSTANCE_SIGNATURE", "abc"),
                ("XDG_RUNTIME_DIR", "/run/user/1000"),
            ]),
            |_| true,
        );
        assert_eq!(
            hyprland_pipewire.workarounds,
            PlatformWorkarounds {
                webkit_compositing: true,
                a2dp_compat_eligible: true,
            }
        );
    }

    #[test]
    fn nvidia_detection_checks_driver_version_or_nvidiactl() {
        assert!(detect_nvidia(|path| {
            path == Path::new("/proc/driver/nvidia/version")
        }));
        assert!(detect_nvidia(|path| path == Path::new("/dev/nvidiactl")));
        assert!(!detect_nvidia(no_paths));
        assert!(!detect_nvidia(|path| path == Path::new("/dev/dri/card1")));
    }

    #[test]
    fn serialization_uses_camel_case_flags() {
        let value = serde_json::to_value(PlatformWorkarounds {
            webkit_compositing: true,
            a2dp_compat_eligible: false,
        })
        .unwrap();
        assert_eq!(
            value,
            serde_json::json!({
                "webkitCompositing": true,
                "a2dpCompatEligible": false
            })
        );

        let detected = detect_environment(Some(cachyos_content()), &env(&[]), no_paths);
        let env_json = serde_json::to_value(detected).unwrap();
        assert_eq!(
            env_json,
            serde_json::json!({
                "isCachyos": true,
                "hyprland": false,
                "pipewire": false,
                "workarounds": {
                    "webkitCompositing": true,
                    "a2dpCompatEligible": true
                }
            })
        );
    }
}
