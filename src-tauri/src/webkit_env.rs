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

/// WebKitGTK 4.1 version this Modora release was tested against.
///
/// This is an explicit checked-in constant, NOT derived from the build or CI
/// machine (CI would report its old 2.50.4 package and mislead users). Update
/// it per release only after testing that release against a PC with the new
/// WebKitGTK version, and keep the release notes/docs in sync.
///
/// Documented memory-format fact (not a threshold for the notice): 2.52.0 is
/// the first stable WebKitGTK release that reads/writes IndexedDB metadata
/// format 2 (`Version 2 - Store database name as blob` in
/// `SQLiteIDBBackingStore.cpp`).
pub const REFERENCE_WEBKIT_VERSION: WebKitVersion = WebKitVersion::new(2, 54, 4);

/// How often the informational version notice is shown while the versions
/// differ. Change this single constant per release/user preference.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WebKitNoticeFrequency {
    EveryLaunch,
    OncePerVersionPair,
}

/// Single switch for the mismatch notice frequency: today it is shown on every
/// launch while the reference and host versions differ.
pub const WEBKIT_NOTICE_FREQUENCY: WebKitNoticeFrequency = WebKitNoticeFrequency::EveryLaunch;

const WEBKIT_MISSING_MESSAGE: &str = include_str!("../appimage/webkit-requirement-message.txt");
const WEBKIT_NOTICE_STATE_DIR: &str = "com.modora.app";
const WEBKIT_NOTICE_STATE_FILE: &str = "webkit-version-notice.last";

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct WebKitVersion {
    pub major: u32,
    pub minor: u32,
    pub micro: u32,
}

impl WebKitVersion {
    pub const fn new(major: u32, minor: u32, micro: u32) -> Self {
        Self {
            major,
            minor,
            micro,
        }
    }
}

impl std::fmt::Display for WebKitVersion {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}.{}.{}", self.major, self.minor, self.micro)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WebKitVersionRelation {
    Equal,
    HostNewer,
    HostOlder,
}

pub fn parse_webkit_version(raw: &str) -> Option<WebKitVersion> {
    let mut parts = raw.trim().split('.');
    let major = parts.next()?.parse::<u32>().ok()?;
    let minor = parts.next()?.parse::<u32>().ok()?;
    let micro = parts.next()?.parse::<u32>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some(WebKitVersion::new(major, minor, micro))
}

pub fn parse_webkit_version_override(raw: &str) -> Option<WebKitVersion> {
    parse_webkit_version(raw)
}

pub fn compare_webkit_versions(
    reference: WebKitVersion,
    host: WebKitVersion,
) -> WebKitVersionRelation {
    if host == reference {
        WebKitVersionRelation::Equal
    } else if host > reference {
        WebKitVersionRelation::HostNewer
    } else {
        WebKitVersionRelation::HostOlder
    }
}

pub fn webkit_version_pair_key(reference: WebKitVersion, host: WebKitVersion) -> String {
    format!("{reference}|{host}")
}

pub fn should_show_webkit_notice(
    frequency: WebKitNoticeFrequency,
    reference: WebKitVersion,
    host: WebKitVersion,
    last_pair: Option<&str>,
) -> bool {
    if reference == host {
        return false;
    }
    match frequency {
        WebKitNoticeFrequency::EveryLaunch => true,
        WebKitNoticeFrequency::OncePerVersionPair => {
            last_pair != Some(webkit_version_pair_key(reference, host).as_str())
        }
    }
}

/// Informational notice shown when the host WebKitGTK differs from Modora's
/// explicit reference version in either direction. It never blocks startup.
pub fn webkit_version_notice(reference: WebKitVersion, host: WebKitVersion) -> Option<String> {
    let direction = match compare_webkit_versions(reference, host) {
        WebKitVersionRelation::Equal => return None,
        WebKitVersionRelation::HostNewer => "newer",
        WebKitVersionRelation::HostOlder => "older",
    };
    Some(format!(
        "Modora was tested with WebKitGTK 4.1 {reference}, but this PC has WebKitGTK 4.1 {host} ({direction}).\n\nThis notice is informational only and Modora will continue starting. If you did not expect this difference, check your system's libwebkit2gtk-4.1 package."
    ))
}

pub fn webkit_missing_message() -> String {
    WEBKIT_MISSING_MESSAGE.trim_end().to_string()
}

#[cfg(target_os = "linux")]
extern "C" {
    fn webkit_get_major_version() -> u32;
    fn webkit_get_minor_version() -> u32;
    fn webkit_get_micro_version() -> u32;
}

fn host_webkit_version() -> Option<WebKitVersion> {
    if let Some(raw) = std::env::var_os("MODORA_WEBKIT_VERSION_OVERRIDE") {
        let raw = raw.to_string_lossy();
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            if trimmed.eq_ignore_ascii_case("missing") {
                return None;
            }
            if let Some(version) = parse_webkit_version_override(trimmed) {
                return Some(version);
            }
            eprintln!(
                "[webkit_env] WARN invalid MODORA_WEBKIT_VERSION_OVERRIDE={trimmed}"
            );
        }
    }
    #[cfg(target_os = "linux")]
    {
        // SAFETY: WebKitGTK exposes these constant version getters; the crate
        // already links libwebkit2gtk-4.1 through Tauri/wry.
        let version = unsafe {
            WebKitVersion::new(
                webkit_get_major_version(),
                webkit_get_minor_version(),
                webkit_get_micro_version(),
            )
        };
        return Some(version);
    }
    #[cfg(not(target_os = "linux"))]
    {
        None
    }
}

fn notice_state_path() -> Option<std::path::PathBuf> {
    let state_home = std::env::var_os("XDG_STATE_HOME")
        .filter(|value| !value.is_empty())
        .map(std::path::PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME")
                .filter(|value| !value.is_empty())
                .map(|home| std::path::PathBuf::from(home).join(".local/state"))
        })?;
    Some(
        state_home
            .join(WEBKIT_NOTICE_STATE_DIR)
            .join(WEBKIT_NOTICE_STATE_FILE),
    )
}

fn read_last_notice_pair() -> Option<String> {
    let path = notice_state_path()?;
    std::fs::read_to_string(path)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn write_last_notice_pair(pair: &str) -> std::io::Result<()> {
    let Some(path) = notice_state_path() else {
        return Ok(());
    };
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(path, pair)
}

const DIALOG_EXIT_PROBE_BOUND: std::time::Duration = std::time::Duration::from_millis(200);
const DIALOG_EXIT_POLL_INTERVAL: std::time::Duration = std::time::Duration::from_millis(10);

fn try_spawn_dialog(program: &str, args: &[&str]) -> bool {
    let mut child = match std::process::Command::new(program)
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
    {
        Ok(child) => child,
        Err(error) => {
            if error.kind() != std::io::ErrorKind::NotFound {
                eprintln!("[webkit_env] WARN dialogFailed program={program} error={error}");
            }
            return false;
        }
    };
    // Give the helper a short bounded probe so a non-zero exit (for example
    // zenity failing on a headless/minimal session) falls through to the next
    // helper, while a still-open dialog never blocks startup.
    let deadline = std::time::Instant::now() + DIALOG_EXIT_PROBE_BOUND;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if !status.success() {
                    eprintln!("[webkit_env] INFO dialogExit program={program} status={status:?}");
                }
                return status.success();
            }
            Ok(None) => {
                if std::time::Instant::now() >= deadline {
                    std::thread::spawn(move || {
                        let _ = child.wait();
                    });
                    return true;
                }
                std::thread::sleep(DIALOG_EXIT_POLL_INTERVAL);
            }
            Err(error) => {
                eprintln!("[webkit_env] WARN dialogWaitFailed program={program} error={error}");
                let _ = child.kill();
                std::thread::spawn(move || {
                    let _ = child.wait();
                });
                return true;
            }
        }
    }
}

/// Show an informational native notice without blocking startup. Always also
/// writes the text to stderr for terminal launches and minimal systems.
fn show_native_notice(message: &str) {
    eprintln!("{message}");
    const TITLE: &str = "Modora: WebKitGTK version notice";
    if try_spawn_dialog(
        "zenity",
        &["--info", "--no-markup", "--title", TITLE, "--text", message],
    ) {
        return;
    }
    if try_spawn_dialog("kdialog", &["--title", TITLE, "--msgbox", message]) {
        return;
    }
    if try_spawn_dialog(
        "notify-send",
        &["--urgency=normal", "--app-name=Modora", TITLE, message],
    ) {
        return;
    }
}

/// Compares the explicit reference WebKitGTK version with the host's runtime
/// version and shows a non-blocking informational notice if they differ in
/// either direction. Missing WebKitGTK is normally reported pre-exec by the
/// AppImage AppRun hook; the message below is kept for the non-AppImage path.
pub fn notify_host_webkit_version() {
    let Some(host) = host_webkit_version() else {
        eprintln!("[webkit_env] WARN webkitMissing");
        show_native_notice(&webkit_missing_message());
        return;
    };
    let reference = REFERENCE_WEBKIT_VERSION;
    let relation = compare_webkit_versions(reference, host);
    if relation == WebKitVersionRelation::Equal {
        eprintln!(
            "[webkit_env] INFO webkitVersion={host} reference={reference} match=true"
        );
        return;
    }
    eprintln!(
        "[webkit_env] INFO webkitVersion={host} reference={reference} relation={relation:?}"
    );
    let last_pair = if WEBKIT_NOTICE_FREQUENCY == WebKitNoticeFrequency::OncePerVersionPair {
        read_last_notice_pair()
    } else {
        None
    };
    if !should_show_webkit_notice(
        WEBKIT_NOTICE_FREQUENCY,
        reference,
        host,
        last_pair.as_deref(),
    ) {
        eprintln!(
            "[webkit_env] INFO webkitNotice=suppressed frequency=oncePerVersionPair reference={reference} host={host}"
        );
        return;
    }
    if let Some(notice) = webkit_version_notice(reference, host) {
        eprintln!(
            "[webkit_env] INFO webkitNotice=shown reference={reference} host={host}"
        );
        show_native_notice(&notice);
        if WEBKIT_NOTICE_FREQUENCY == WebKitNoticeFrequency::OncePerVersionPair {
            if let Err(error) =
                write_last_notice_pair(&webkit_version_pair_key(reference, host))
            {
                eprintln!("[webkit_env] WARN noticeStateWriteFailed error={error}");
            }
        }
    }
}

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

    #[test]
    fn reference_version_is_the_explicit_tested_release_version() {
        assert_eq!(REFERENCE_WEBKIT_VERSION, WebKitVersion::new(2, 54, 4));
    }

    #[test]
    fn equal_webkit_version_shows_no_notice() {
        let version = WebKitVersion::new(2, 54, 4);
        assert_eq!(
            compare_webkit_versions(version, version),
            WebKitVersionRelation::Equal
        );
        assert_eq!(webkit_version_notice(version, version), None);
    }

    #[test]
    fn newer_host_version_shows_notice_with_both_versions() {
        let reference = WebKitVersion::new(2, 54, 4);
        let host = WebKitVersion::new(2, 56, 0);
        assert_eq!(
            compare_webkit_versions(reference, host),
            WebKitVersionRelation::HostNewer
        );
        let notice = webkit_version_notice(reference, host).expect("notice for newer host");
        assert!(notice.contains("2.54.4"), "notice missing reference: {notice}");
        assert!(notice.contains("2.56.0"), "notice missing host: {notice}");
        assert!(notice.contains("newer"), "notice missing direction: {notice}");
        assert!(
            notice.contains("informational") || notice.contains("continue"),
            "notice should say it is informational and non-blocking: {notice}"
        );
        assert!(notice.contains("Modora"), "notice should identify Modora");
    }

    #[test]
    fn older_host_version_shows_notice_with_both_versions() {
        let reference = WebKitVersion::new(2, 54, 4);
        let host = WebKitVersion::new(2, 50, 6);
        assert_eq!(
            compare_webkit_versions(reference, host),
            WebKitVersionRelation::HostOlder
        );
        let notice = webkit_version_notice(reference, host).expect("notice for older host");
        assert!(notice.contains("2.54.4"), "notice missing reference: {notice}");
        assert!(notice.contains("2.50.6"), "notice missing host: {notice}");
        assert!(notice.contains("older"), "notice missing direction: {notice}");
        assert!(
            notice.contains("informational") || notice.contains("continue"),
            "notice should say it is informational and non-blocking: {notice}"
        );
        assert!(!notice.contains("2.52.0"), "2.52.0 must not be a notice threshold");
    }

    #[test]
    fn missing_webkit_message_is_pre_window_and_has_no_threshold() {
        let missing = webkit_missing_message();
        assert!(missing.contains("WebKitGTK 4.1"), "missing detail: {missing}");
        assert!(missing.contains("libwebkit2gtk-4.1"), "missing package: {missing}");
        assert!(
            missing.contains("missing") || missing.contains("failed to load"),
            "missing reason: {missing}"
        );
        assert!(
            missing.contains("install") || missing.contains("update") || missing.contains("repair"),
            "missing action: {missing}"
        );
        assert!(!missing.contains("2.52.0"), "2.52.0 must not be presented as a threshold");
    }

    #[test]
    fn notice_frequency_defaults_to_every_launch_and_supports_once_per_pair() {
        let reference = WebKitVersion::new(2, 54, 4);
        let host = WebKitVersion::new(2, 56, 0);
        let pair = webkit_version_pair_key(reference, host);
        assert_eq!(WEBKIT_NOTICE_FREQUENCY, WebKitNoticeFrequency::EveryLaunch);
        assert!(should_show_webkit_notice(
            WebKitNoticeFrequency::EveryLaunch,
            reference,
            host,
            Some(&pair)
        ));
        assert!(!should_show_webkit_notice(
            WebKitNoticeFrequency::EveryLaunch,
            reference,
            reference,
            None
        ));
        assert!(should_show_webkit_notice(
            WebKitNoticeFrequency::OncePerVersionPair,
            reference,
            host,
            None
        ));
        assert!(should_show_webkit_notice(
            WebKitNoticeFrequency::OncePerVersionPair,
            reference,
            host,
            Some("other-pair")
        ));
        assert!(!should_show_webkit_notice(
            WebKitNoticeFrequency::OncePerVersionPair,
            reference,
            host,
            Some(&pair)
        ));
    }

    #[test]
    fn parses_host_webkit_override_versions() {
        assert_eq!(
            parse_webkit_version_override("2.50.6"),
            Some(WebKitVersion::new(2, 50, 6))
        );
        assert_eq!(
            parse_webkit_version_override("2.54.4"),
            Some(WebKitVersion::new(2, 54, 4))
        );
        assert_eq!(parse_webkit_version_override("missing"), None);
        assert_eq!(parse_webkit_version_override("bogus"), None);
    }

    #[cfg(unix)]
    fn exact_test_filter(name: &str) -> String {
        let module = module_path!();
        let prefix = format!("{}::", env!("CARGO_CRATE_NAME"));
        let module = module.strip_prefix(&prefix).unwrap_or(module);
        format!("{module}::{name}")
    }

    #[cfg(unix)]
    fn write_dialog_script(path: &std::path::Path, body: &str) {
        use std::os::unix::fs::PermissionsExt;

        std::fs::write(path, body).expect("write fake dialog program");
        let mut permissions = std::fs::metadata(path)
            .expect("stat fake dialog program")
            .permissions();
        permissions.set_mode(0o755);
        std::fs::set_permissions(path, permissions).expect("chmod fake dialog program");
    }

    #[cfg(unix)]
    #[test]
    fn notice_falls_back_to_kdialog_when_zenity_exits_nonzero() {
        const CHILD_MARKER: &str = "MODORA_WEBKIT_NOTICE_FALLBACK_CHILD";
        if std::env::var_os(CHILD_MARKER).is_some() {
            show_native_notice("test fallback notice");
            return;
        }

        let temp = tempfile::tempdir().expect("create temp dir");
        let bin = temp.path().join("bin");
        std::fs::create_dir_all(&bin).expect("create fake bin dir");
        write_dialog_script(&bin.join("zenity"), "#!/bin/sh\nexit 1\n");
        write_dialog_script(
            &bin.join("kdialog"),
            "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"$MODORA_DIALOG_MARKER\"\nexit 0\n",
        );
        write_dialog_script(
            &bin.join("notify-send"),
            "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"$MODORA_NOTIFY_MARKER\"\nexit 0\n",
        );
        let dialog_marker = temp.path().join("dialog.log");
        let notify_marker = temp.path().join("notify.log");
        let output = std::process::Command::new(std::env::current_exe().expect("current_exe"))
            .arg("--exact")
            .arg(exact_test_filter("notice_falls_back_to_kdialog_when_zenity_exits_nonzero"))
            .arg("--nocapture")
            .env(CHILD_MARKER, "1")
            .env("PATH", &bin)
            .env("MODORA_DIALOG_MARKER", &dialog_marker)
            .env("MODORA_NOTIFY_MARKER", &notify_marker)
            .output()
            .expect("spawn child test");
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
        let dialog = std::fs::read_to_string(&dialog_marker)
            .expect("kdialog fallback was not invoked after zenity exited non-zero");
        assert!(
            dialog.contains("test fallback notice"),
            "kdialog did not receive the notice: {dialog}"
        );
        let notify = std::fs::read_to_string(&notify_marker).unwrap_or_default();
        assert!(
            notify.is_empty(),
            "notify-send must not run when kdialog succeeds: {notify}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn notice_probe_is_bounded_and_does_not_wait_for_a_hanging_dialog() {
        const CHILD_MARKER: &str = "MODORA_WEBKIT_NOTICE_BOUNDED_CHILD";
        if std::env::var_os(CHILD_MARKER).is_some() {
            let started = std::time::Instant::now();
            show_native_notice("test bounded notice");
            println!("NOTICE_ELAPSED_MS={}", started.elapsed().as_millis());
            return;
        }

        let temp = tempfile::tempdir().expect("create temp dir");
        let bin = temp.path().join("bin");
        std::fs::create_dir_all(&bin).expect("create fake bin dir");
        write_dialog_script(&bin.join("zenity"), "#!/bin/sh\n/bin/sleep 1\n");
        write_dialog_script(
            &bin.join("kdialog"),
            "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"$MODORA_DIALOG_MARKER\"\nexit 0\n",
        );
        let dialog_marker = temp.path().join("dialog.log");
        let started = std::time::Instant::now();
        let output = std::process::Command::new(std::env::current_exe().expect("current_exe"))
            .arg("--exact")
            .arg(exact_test_filter(
                "notice_probe_is_bounded_and_does_not_wait_for_a_hanging_dialog",
            ))
            .arg("--nocapture")
            .env(CHILD_MARKER, "1")
            .env("PATH", &bin)
            .env("MODORA_DIALOG_MARKER", &dialog_marker)
            .output()
            .expect("spawn child test");
        let elapsed = started.elapsed();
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
        assert!(
            elapsed < std::time::Duration::from_millis(900),
            "notice blocked startup for {elapsed:?}"
        );
        let probe_ms = stdout
            .lines()
            .find_map(|line| line.strip_prefix("NOTICE_ELAPSED_MS="))
            .and_then(|value| value.trim().parse::<u128>().ok())
            .expect("child did not report notice probe duration");
        assert!(
            probe_ms >= 100,
            "notice probe did not wait for a quick non-zero exit (elapsed {probe_ms} ms)"
        );
        assert!(
            probe_ms < 800,
            "notice probe exceeded its short bound (elapsed {probe_ms} ms)"
        );
        assert!(
            !dialog_marker.exists(),
            "a still-open zenity dialog must be treated as shown without falling through"
        );
    }
}
