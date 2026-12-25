//! Linux Bluetooth A2DP compatibility startup integration (S3, S8).
//!
//! The GStreamer tracer plugin compiled from `tools/linux-a2dp/gstmodoraa2dp.c`
//! is bundled with the app and wired into the process environment at startup
//! only when the environment gate is eligible and the current default output
//! is a verified Bluetooth A2DP sink. Every other environment is left
//! untouched: no environment variable is set.

use std::collections::{BTreeMap, HashMap};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

pub const PLUGIN_FILE_NAME: &str = "libgstmodoraa2dp.so";
pub const TRACER_NAME: &str = "modoraa2dp";

const ENV_COMPAT: &str = "MODORA_GST_A2DP_COMPAT";
const ENV_PLUGIN_PATH: &str = "GST_PLUGIN_PATH_1_0";
const ENV_TRACERS: &str = "GST_TRACERS";
const ENV_PULSE_SINK: &str = "PULSE_SINK";
const ENV_TRACER_SINK: &str = "MODORA_GST_A2DP_SINK";
const DETECTION_TIMEOUT: Duration = Duration::from_millis(1200);
const REAP_GRACE: Duration = Duration::from_millis(100);
// Three probes can each take up to DETECTION_TIMEOUT; the margin absorbs
// spawn/poll overhead so the third probe keeps its full timeout window.
const STARTUP_PROBE_MARGIN: Duration = Duration::from_millis(300);
const STARTUP_PROBE_BUDGET: Duration = DETECTION_TIMEOUT
    .saturating_mul(3)
    .saturating_add(STARTUP_PROBE_MARGIN);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct A2dpCompatPlan {
    pub plugin_dir: PathBuf,
    pub sink: String,
    pub env: BTreeMap<String, String>,
}

fn env_nonempty<'a>(env: &'a HashMap<String, String>, key: &str) -> Option<&'a str> {
    env.get(key)
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
}

pub fn sink_name_is_bluez_a2dp_candidate(sink: &str) -> bool {
    let normalized = sink.trim().to_ascii_lowercase();
    normalized.starts_with("bluez_output.")
        || (normalized.starts_with("bluez_sink.") && normalized.ends_with(".a2dp_sink"))
}

pub fn profile_is_a2dp(profile: &str) -> bool {
    let normalized = profile.trim().to_ascii_lowercase();
    normalized.starts_with("a2dp-sink")
        || normalized.starts_with("a2dp_sink")
        || normalized == "api.bluez5.a2dp.sink"
}

fn tracer_list_contains(existing: &str, tracer: &str) -> bool {
    existing
        .split(';')
        .any(|item| item.trim() == tracer)
}

/// Pure decision function for the startup workaround.
///
/// Returns the environment variables to set only when the environment gate is
/// eligible, the selected sink (explicit `PULSE_SINK` or detected default)
/// has a Bluetooth A2DP shape, the verified active profile is A2DP, and the
/// bundled plugin was found. Existing `GST_PLUGIN_PATH_1_0`,
/// `GST_PLUGIN_PATH` and `GST_TRACERS` values are preserved; an explicit
/// `PULSE_SINK` is never changed.
pub fn plan_a2dp_compat(
    eligible: bool,
    sink: Option<&str>,
    profile: Option<&str>,
    plugin_dir: Option<&Path>,
    existing_env: &HashMap<String, String>,
) -> Option<A2dpCompatPlan> {
    if !eligible {
        return None;
    }
    let plugin_dir = plugin_dir?;
    let explicit_sink = env_nonempty(existing_env, ENV_PULSE_SINK);
    let sink = explicit_sink.or(sink)?.trim();
    if sink.is_empty() || !sink_name_is_bluez_a2dp_candidate(sink) {
        return None;
    }
    if !profile.is_some_and(profile_is_a2dp) {
        return None;
    }

    let plugin_dir_string = plugin_dir.to_string_lossy().into_owned();
    let plugin_path = match env_nonempty(existing_env, ENV_PLUGIN_PATH)
        .or_else(|| env_nonempty(existing_env, "GST_PLUGIN_PATH"))
    {
        Some(existing) => format!("{plugin_dir_string}:{existing}"),
        None => plugin_dir_string,
    };
    let tracers = match env_nonempty(existing_env, ENV_TRACERS) {
        Some(existing) if tracer_list_contains(existing, TRACER_NAME) => existing.to_string(),
        Some(existing) => format!("{existing};{TRACER_NAME}"),
        None => TRACER_NAME.to_string(),
    };

    let mut env = BTreeMap::new();
    env.insert(ENV_PLUGIN_PATH.to_string(), plugin_path);
    env.insert(ENV_TRACERS.to_string(), tracers);
    env.insert(ENV_COMPAT.to_string(), "1".to_string());
    env.insert(ENV_TRACER_SINK.to_string(), sink.to_string());

    Some(A2dpCompatPlan {
        plugin_dir: plugin_dir.to_path_buf(),
        sink: sink.to_string(),
        env,
    })
}

fn unquote_value(raw: &str) -> String {
    let trimmed = raw.trim();
    let inner = trimmed
        .strip_prefix('"')
        .and_then(|value| value.strip_suffix('"'))
        .unwrap_or(trimmed);
    inner.trim().to_string()
}

fn parse_named_block_profile(output: &str, header_prefix: &str, target_name: &str) -> Option<String> {
    let mut blocks: Vec<Vec<&str>> = Vec::new();
    let mut current: Vec<&str> = Vec::new();
    for line in output.lines() {
        if line.starts_with(header_prefix) && !current.is_empty() {
            blocks.push(std::mem::take(&mut current));
        }
        current.push(line);
    }
    if !current.is_empty() {
        blocks.push(current);
    }

    for block in blocks {
        let is_target = block.iter().any(|line| {
            line.trim()
                .strip_prefix("Name:")
                .is_some_and(|name| name.trim() == target_name.trim())
        });
        if !is_target {
            continue;
        }
        let mut api_profile: Option<String> = None;
        let mut device_profile: Option<String> = None;
        let mut active_profile: Option<String> = None;
        let mut factory_name: Option<String> = None;
        for line in &block {
            let trimmed = line.trim();
            if let Some(value) = trimmed.strip_prefix("Active Profile:") {
                active_profile = Some(value.trim().to_string());
                continue;
            }
            if let Some((key, value)) = trimmed.split_once('=') {
                match key.trim() {
                    "api.bluez5.profile" => api_profile = Some(unquote_value(value)),
                    "device.profile.name" => device_profile = Some(unquote_value(value)),
                    "factory.name" => factory_name = Some(unquote_value(value)),
                    _ => {}
                }
            }
        }
        let profile = api_profile
            .or(device_profile)
            .or(active_profile)
            .or_else(|| {
                factory_name.map(|factory| {
                    if factory == "api.bluez5.a2dp.sink" {
                        "a2dp-sink".to_string()
                    } else {
                        factory
                    }
                })
            });
        return profile;
    }
    None
}

pub fn parse_sink_profile(list_sinks: &str, sink_name: &str) -> Option<String> {
    parse_named_block_profile(list_sinks, "Sink #", sink_name)
}

pub fn parse_card_profile(list_cards: &str, card_name: &str) -> Option<String> {
    parse_named_block_profile(list_cards, "Card #", card_name)
}

pub fn card_name_for_sink(sink: &str) -> Option<String> {
    let normalized = sink.trim();
    let rest = normalized
        .strip_prefix("bluez_output.")
        .or_else(|| normalized.strip_prefix("bluez_sink."))?;
    let mac = rest.split('.').next()?.trim();
    if mac.is_empty() {
        return None;
    }
    Some(format!("bluez_card.{mac}"))
}

/// Candidate plugin paths for the three Linux bundle layouts plus the cargo
/// target directory. Tauri places bundled resources in `$RESOURCE`, which on
/// Linux is `/usr/lib/<productName>` (deb/rpm/AppImage) or the executable
/// directory when running from the cargo output directory.
pub fn plugin_candidate_paths(executable: &Path, appdir: Option<&Path>) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(exe_dir) = executable.parent() {
        candidates.push(exe_dir.join(PLUGIN_FILE_NAME));
        if let Some(prefix) = exe_dir.parent() {
            candidates.push(prefix.join("lib/Modora").join(PLUGIN_FILE_NAME));
            candidates.push(prefix.join("lib/modora").join(PLUGIN_FILE_NAME));
        }
    }
    if let Some(appdir) = appdir.filter(|path| !path.as_os_str().is_empty()) {
        candidates.push(appdir.join("usr/lib/Modora").join(PLUGIN_FILE_NAME));
        candidates.push(appdir.join("usr/lib/modora").join(PLUGIN_FILE_NAME));
    }
    candidates.push(PathBuf::from("/usr/lib/Modora").join(PLUGIN_FILE_NAME));
    candidates.push(PathBuf::from("/usr/lib/modora").join(PLUGIN_FILE_NAME));

    let mut unique = Vec::with_capacity(candidates.len());
    for candidate in candidates {
        if !unique.contains(&candidate) {
            unique.push(candidate);
        }
    }
    unique
}

pub fn resolve_plugin_dir_with<F>(
    executable: &Path,
    appdir: Option<&Path>,
    exists: F,
) -> Option<PathBuf>
where
    F: Fn(&Path) -> bool,
{
    plugin_candidate_paths(executable, appdir)
        .into_iter()
        .find(|path| exists(path))
        .and_then(|path| path.parent().map(Path::to_path_buf))
}

fn resolve_plugin_dir() -> Option<PathBuf> {
    let executable = std::env::current_exe().ok()?;
    let appdir = std::env::var_os("APPDIR").map(PathBuf::from);
    resolve_plugin_dir_with(&executable, appdir.as_deref(), |path| path.is_file())
}

fn reap_within<F>(mut try_wait: F, bound: Duration)
where
    F: FnMut() -> std::io::Result<Option<std::process::ExitStatus>>,
{
    let deadline = Instant::now() + bound;
    loop {
        match try_wait() {
            Ok(Some(_)) | Err(_) => return,
            Ok(None) if Instant::now() >= deadline => return,
            Ok(None) => std::thread::sleep(Duration::from_millis(5)),
        }
    }
}

fn terminate_and_reap(child: &mut Child) {
    let _ = child.kill();
    reap_within(|| child.try_wait(), REAP_GRACE);
}

fn run_command_with_timeout(program: &str, args: &[&str], timeout: Duration) -> Option<String> {
    run_command_with_timeout_using(program, args, timeout, |reader| {
        std::thread::Builder::new().spawn(reader).map(|_| ())
    })
}

fn run_command_with_timeout_using<F>(
    program: &str,
    args: &[&str],
    timeout: Duration,
    spawn_reader: F,
) -> Option<String>
where
    F: FnOnce(Box<dyn FnOnce() + Send>) -> std::io::Result<()>,
{
    if timeout.is_zero() {
        return None;
    }
    let deadline = Instant::now() + timeout;
    let mut child = Command::new(program)
        .args(args)
        .env("LC_ALL", "C")
        .env("LANG", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let (sender, receiver) = std::sync::mpsc::channel();
    // Do not join this reader: a descendant of a killed command can keep the
    // stdout pipe open indefinitely. Waiting with the deadline below bounds
    // the probe even when the reader never finishes.
    let reader = move || {
        let mut buffer = Vec::new();
        let _ = stdout.read_to_end(&mut buffer);
        let _ = sender.send(String::from_utf8_lossy(&buffer).into_owned());
    };
    if spawn_reader(Box::new(reader)).is_err() {
        terminate_and_reap(&mut child);
        return None;
    }

    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) => {
                if Instant::now() >= deadline {
                    terminate_and_reap(&mut child);
                    break None;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(_) => {
                terminate_and_reap(&mut child);
                break None;
            }
        }
    };
    let status = status?;
    if !status.success() {
        return None;
    }
    let remaining = deadline.saturating_duration_since(Instant::now());
    receiver.recv_timeout(remaining).ok()
}

// Caps each probe at DETECTION_TIMEOUT while respecting the overall deadline.
fn remaining_budget(deadline: Instant) -> Option<Duration> {
    let now = Instant::now();
    if now >= deadline {
        None
    } else {
        Some(deadline.saturating_duration_since(now).min(DETECTION_TIMEOUT))
    }
}

fn detect_a2dp_sink(explicit_sink: Option<&str>) -> Option<(String, String)> {
    // Each probe keeps its own timeout, capped by the overall startup budget
    // so slow probes can both succeed while a stalled server stays bounded.
    let deadline = Instant::now() + STARTUP_PROBE_BUDGET;
    let sink = match explicit_sink {
        Some(sink) => sink.trim().to_string(),
        None => {
            let budget = remaining_budget(deadline)?;
            run_command_with_timeout("pactl", &["get-default-sink"], budget)?
                .trim()
                .to_string()
        }
    };
    if sink.is_empty() || !sink_name_is_bluez_a2dp_candidate(&sink) {
        return None;
    }

    let profile = remaining_budget(deadline)
        .and_then(|budget| run_command_with_timeout("pactl", &["list", "sinks"], budget))
        .and_then(|output| parse_sink_profile(&output, &sink))
        .or_else(|| {
            let card = card_name_for_sink(&sink)?;
            let budget = remaining_budget(deadline)?;
            let cards = run_command_with_timeout("pactl", &["list", "cards"], budget)?;
            parse_card_profile(&cards, &card)
        })?;
    Some((sink, profile))
}

/// Reads only the exact environment variables the startup plan consumes.
/// Unrelated values are never decoded, so a non-Unicode value elsewhere in
/// the environment cannot crash startup. If a relevant variable itself has a
/// non-Unicode value, the workaround is skipped and the environment is left
/// untouched.
fn collect_plan_environment() -> Option<HashMap<String, String>> {
    let mut relevant = HashMap::new();
    for (key, value) in std::env::vars_os() {
        let Some(key) = key.to_str() else {
            continue;
        };
        let is_relevant = key == ENV_PULSE_SINK
            || key == ENV_PLUGIN_PATH
            || key == "GST_PLUGIN_PATH"
            || key == ENV_TRACERS;
        if !is_relevant {
            continue;
        }
        let value = value.into_string().ok()?;
        relevant.insert(key.to_owned(), value);
    }
    Some(relevant)
}

/// Computes and applies the A2DP compatibility environment at startup, before
/// the Tauri builder and WebKit processes are created. Logs one info line with
/// the decision. A missing or failing `pactl`, plugin or profile leaves the
/// process environment untouched.
pub fn configure_startup_environment(eligible: bool) {
    let plugin_dir = if eligible { resolve_plugin_dir() } else { None };
    let existing_env = if eligible {
        collect_plan_environment()
    } else {
        Some(HashMap::new())
    };
    let existing_env = match existing_env {
        Some(existing_env) => existing_env,
        None => {
            eprintln!(
                "[linux_a2dp] INFO a2dpCompat=disabled reason=non-unicode-environment"
            );
            return;
        }
    };
    let explicit_sink = env_nonempty(&existing_env, ENV_PULSE_SINK);
    let detected = if eligible && plugin_dir.is_some() {
        detect_a2dp_sink(explicit_sink)
    } else {
        None
    };
    let (sink, profile) = match detected.as_ref() {
        Some((sink, profile)) => (Some(sink.as_str()), Some(profile.as_str())),
        None => (None, None),
    };

    match plan_a2dp_compat(
        eligible,
        sink,
        profile,
        plugin_dir.as_deref(),
        &existing_env,
    ) {
        Some(plan) => {
            for (key, value) in &plan.env {
                std::env::set_var(key, value);
            }
            eprintln!(
                "[linux_a2dp] INFO a2dpCompat=enabled tracer={} sink={} pluginDir={}",
                TRACER_NAME,
                plan.sink,
                plan.plugin_dir.display()
            );
        }
        None => {
            let reason = if !eligible {
                "not-eligible"
            } else if plugin_dir.is_none() {
                "plugin-missing"
            } else if detected.is_none() {
                "default-sink-not-bluetooth-a2dp"
            } else {
                "profile-not-a2dp"
            };
            eprintln!("[linux_a2dp] INFO a2dpCompat=disabled reason={reason}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::platform_env;
    use std::collections::HashMap;
    use std::ffi::OsStr;
    use std::os::unix::ffi::OsStrExt;
    use std::os::unix::fs::PermissionsExt;
    use std::path::{Path, PathBuf};
    use std::process::Command;

    const PIPEWIRE_SINK: &str = "bluez_output.00_11_22_33_44_55.1";
    const PULSE_SINK: &str = "bluez_sink.00_11_22_33_44_55.a2dp_sink";
    const USB_SINK: &str = "alsa_output.usb-Generic_USB_Audio-00.analog-stereo";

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

    fn plan(
        eligible: bool,
        sink: Option<&str>,
        profile: Option<&str>,
        plugin_dir: Option<&Path>,
        env_pairs: &[(&str, &str)],
    ) -> Option<A2dpCompatPlan> {
        let existing: HashMap<String, String> = env_pairs
            .iter()
            .map(|(key, value)| ((*key).to_string(), (*value).to_string()))
            .collect();
        plan_a2dp_compat(eligible, sink, profile, plugin_dir, &existing)
    }

    #[test]
    fn eligible_pipewire_bt_a2dp_sink_sets_all_variables() {
        let result = plan(
            true,
            Some(PIPEWIRE_SINK),
            Some("a2dp-sink"),
            Some(Path::new("/opt/modora")),
            &[],
        )
        .expect("eligible A2DP sink should produce a plan");

        assert_eq!(result.plugin_dir, Path::new("/opt/modora"));
        assert_eq!(result.sink, PIPEWIRE_SINK);
        assert_eq!(
            result.env.get("GST_PLUGIN_PATH_1_0").map(String::as_str),
            Some("/opt/modora")
        );
        assert_eq!(
            result.env.get("GST_TRACERS").map(String::as_str),
            Some("modoraa2dp")
        );
        assert_eq!(
            result.env.get("MODORA_GST_A2DP_COMPAT").map(String::as_str),
            Some("1")
        );
        assert!(!result.env.contains_key("PULSE_SINK"));
        assert_eq!(
            result.env.get("MODORA_GST_A2DP_SINK").map(String::as_str),
            Some(PIPEWIRE_SINK)
        );
        assert_eq!(result.env.len(), 4);
    }

    #[test]
    fn eligible_pulseaudio_a2dp_sink_sets_all_variables() {
        let result = plan(
            true,
            Some(PULSE_SINK),
            Some("a2dp_sink"),
            Some(Path::new("/opt/modora")),
            &[],
        )
        .expect("PulseAudio a2dp_sink should produce a plan");

        assert!(!result.env.contains_key("PULSE_SINK"));
        assert_eq!(
            result.env.get("MODORA_GST_A2DP_SINK").map(String::as_str),
            Some(PULSE_SINK)
        );
        assert_eq!(
            result.env.get("MODORA_GST_A2DP_COMPAT").map(String::as_str),
            Some("1")
        );
    }

    #[test]
    fn existing_gst_variables_are_preserved() {
        let result = plan(
            true,
            Some(PIPEWIRE_SINK),
            Some("a2dp-sink"),
            Some(Path::new("/opt/modora")),
            &[
                ("GST_PLUGIN_PATH_1_0", "/existing/gst"),
                ("GST_TRACERS", "leaks;stats"),
                ("GST_PLUGIN_PATH", "/legacy/gst"),
            ],
        )
        .expect("eligible A2DP sink should produce a plan");

        assert_eq!(
            result.env.get("GST_PLUGIN_PATH_1_0").map(String::as_str),
            Some("/opt/modora:/existing/gst")
        );
        assert_eq!(
            result.env.get("GST_TRACERS").map(String::as_str),
            Some("leaks;stats;modoraa2dp")
        );
        assert!(!result.env.contains_key("GST_PLUGIN_PATH"));
    }

    #[test]
    fn existing_tracer_entry_is_not_duplicated() {
        let result = plan(
            true,
            Some(PIPEWIRE_SINK),
            Some("a2dp-sink"),
            Some(Path::new("/opt/modora")),
            &[("GST_TRACERS", "leaks;modoraa2dp")],
        )
        .expect("eligible A2DP sink should produce a plan");

        assert_eq!(
            result.env.get("GST_TRACERS").map(String::as_str),
            Some("leaks;modoraa2dp")
        );
    }

    #[test]
    fn explicit_a2dp_pulse_sink_is_preserved() {
        let result = plan(
            true,
            Some(USB_SINK),
            Some("a2dp-sink"),
            Some(Path::new("/opt/modora")),
            &[("PULSE_SINK", PIPEWIRE_SINK), ("MODORA_GST_A2DP_SINK", USB_SINK)],
        )
        .expect("explicit A2DP PULSE_SINK should enable the workaround");
        assert_eq!(result.sink, PIPEWIRE_SINK);
        assert!(!result.env.contains_key("PULSE_SINK"));
        assert_eq!(
            result.env.get("MODORA_GST_A2DP_SINK").map(String::as_str),
            Some(PIPEWIRE_SINK)
        );
    }

    #[test]
    fn explicit_usb_pulse_sink_disables_workaround_even_when_default_is_a2dp() {
        assert!(plan(
            true,
            Some(PIPEWIRE_SINK),
            Some("a2dp-sink"),
            Some(Path::new("/opt/modora")),
            &[("PULSE_SINK", USB_SINK), ("MODORA_GST_A2DP_SINK", PIPEWIRE_SINK)],
        )
        .is_none());
    }

    #[test]
    fn gst_plugin_path_falls_back_when_versioned_unset() {
        let result = plan(
            true,
            Some(PIPEWIRE_SINK),
            Some("a2dp-sink"),
            Some(Path::new("/opt/modora")),
            &[("GST_PLUGIN_PATH", "/legacy/gst")],
        )
        .expect("plan");
        assert_eq!(
            result.env.get("GST_PLUGIN_PATH_1_0").map(String::as_str),
            Some("/opt/modora:/legacy/gst")
        );
    }

    #[test]
    fn probe_commands_force_c_locale() {
        let out = run_command_with_timeout(
            "sh",
            &["-c", "printf %s:%s \"$LC_ALL\" \"$LANG\""],
            DETECTION_TIMEOUT,
        );
        assert_eq!(out.as_deref(), Some("C:C"));
    }

    #[test]
    fn probe_timeout_does_not_wait_for_descendant_holding_stdout() {
        let started = Instant::now();
        let output = run_command_with_timeout(
            "sh",
            &["-c", "sleep 3 & echo x"],
            Duration::from_millis(200),
        );
        let elapsed = started.elapsed();
        assert!(output.is_none(), "timed out probe must yield no output");
        assert!(
            elapsed < Duration::from_secs(1),
            "probe waited for a descendant holding stdout: {elapsed:?}"
        );
    }

    #[test]
    fn non_unicode_environment_does_not_panic_at_startup() {
        const CHILD_MARKER: &str = "MODORA_A2DP_TEST_NON_UNICODE_CHILD";
        const UNRELATED_VAR: &str = "NON_UNICODE_UNRELATED_VALUE";
        if std::env::var_os(CHILD_MARKER).is_some() {
            let env = collect_plan_environment().expect("only planner keys are decoded");
            assert!(!env.contains_key("MODORA_UNRELATED_VALUE"));
            assert_eq!(
                env.get(ENV_PULSE_SINK).map(String::as_str),
                Some(PIPEWIRE_SINK)
            );
            assert!(plan_a2dp_compat(
                true,
                Some(PIPEWIRE_SINK),
                Some("a2dp-sink"),
                Some(Path::new("/opt/modora")),
                &env,
            )
            .is_some());
            configure_startup_environment(false);
            configure_startup_environment(true);
            assert!(std::env::var_os(ENV_COMPAT).is_none());
            assert_eq!(std::env::var(ENV_TRACER_SINK).as_deref(), Ok(USB_SINK));
            assert_eq!(
                std::env::var_os(UNRELATED_VAR).as_deref(),
                Some(OsStr::from_bytes(b"\xff"))
            );
            return;
        }

        let output = Command::new(std::env::current_exe().expect("current_exe"))
            .arg("--exact")
            .arg(exact_test_filter(
                "non_unicode_environment_does_not_panic_at_startup",
            ))
            .arg("--nocapture")
            .env(CHILD_MARKER, "1")
            .env(ENV_PULSE_SINK, PIPEWIRE_SINK)
            .env(ENV_TRACER_SINK, USB_SINK)
            .env(UNRELATED_VAR, OsStr::from_bytes(b"\xff"))
            .env("MODORA_UNRELATED_VALUE", OsStr::from_bytes(b"\xff"))
            .output()
            .expect("spawn child test");
        assert_single_test_child(&output);
    }

    #[test]
    fn non_unicode_relevant_environment_leaves_workaround_disabled() {
        const CHILD_MARKER: &str = "MODORA_A2DP_TEST_NON_UNICODE_RELEVANT_CHILD";
        if std::env::var_os(CHILD_MARKER).is_some() {
            configure_startup_environment(true);
            assert!(std::env::var_os(ENV_COMPAT).is_none());
            assert_eq!(
                std::env::var_os(ENV_TRACERS).as_deref(),
                Some(OsStr::from_bytes(b"leaks;\xff"))
            );
            assert!(std::env::var_os(ENV_PLUGIN_PATH).is_none());
            assert!(std::env::var_os(ENV_TRACER_SINK).is_none());
            return;
        }

        let output = Command::new(std::env::current_exe().expect("current_exe"))
            .arg("--exact")
            .arg(exact_test_filter(
                "non_unicode_relevant_environment_leaves_workaround_disabled",
            ))
            .arg("--nocapture")
            .env(CHILD_MARKER, "1")
            .env(ENV_PULSE_SINK, PIPEWIRE_SINK)
            .env("GST_TRACERS", OsStr::from_bytes(b"leaks;\xff"))
            .output()
            .expect("spawn child test");
        assert_single_test_child(&output);
    }

    #[test]
    fn reader_spawn_failure_is_probe_failure_and_reaps_child() {
        let temp = tempfile::tempdir().expect("create temp dir");
        let pid_file = temp.path().join("pid");
        let pid_arg = pid_file.to_str().expect("pid path");
        let spawn_error = |_: Box<dyn FnOnce() + Send>| -> std::io::Result<()> {
            let deadline = Instant::now() + Duration::from_secs(1);
            while !pid_file.exists() && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(5));
            }
            Err(std::io::Error::new(std::io::ErrorKind::Other, "reader spawn failed"))
        };
        let started = Instant::now();
        let output = run_command_with_timeout_using(
            "sh",
            &["-c", "echo $$ > \"$1\"; exec sleep 5", "sh", pid_arg],
            Duration::from_secs(2),
            spawn_error,
        );
        let elapsed = started.elapsed();
        assert!(output.is_none());
        assert!(elapsed < Duration::from_millis(500), "{elapsed:?}");
        let pid = std::fs::read_to_string(&pid_file).expect("pid").trim().to_string();
        assert!(!Path::new(&format!("/proc/{pid}")).exists());
    }

    #[test]
    fn reap_within_gives_up_past_a_short_bound() {
        let mut child = Command::new("sh").args(["-c", "sleep 0.5"]).spawn().expect("spawn");
        let started = Instant::now();
        reap_within(|| child.try_wait(), Duration::from_millis(60));
        let elapsed = started.elapsed();
        let _ = child.kill();
        let _ = child.wait();
        assert!((Duration::from_millis(50)..Duration::from_millis(300)).contains(&elapsed), "{elapsed:?}");
    }

    #[test]
    fn startup_budget_includes_probe_overhead_margin() {
        assert!(STARTUP_PROBE_BUDGET > DETECTION_TIMEOUT * 3);
    }

    #[test]
    fn detection_probes_share_one_startup_budget() {
        const CHILD_MARKER: &str = "MODORA_A2DP_TEST_SHARED_BUDGET_CHILD";
        if std::env::var_os(CHILD_MARKER).is_some() {
            let (sink, profile) =
                detect_a2dp_sink(None).expect("slow probes must both succeed");
            let active = plan(
                true,
                Some(&sink),
                Some(&profile),
                Some(Path::new("/opt/modora")),
                &[],
            )
            .is_some();
            assert!(active, "workaround must activate");
            let (sink, profile) = detect_a2dp_sink(None)
                .expect("card fallback after two slow probes must succeed");
            let active_fallback = plan(
                true,
                Some(&sink),
                Some(&profile),
                Some(Path::new("/opt/modora")),
                &[],
            )
            .is_some();
            assert!(active_fallback, "fallback workaround must activate");
            let started = Instant::now();
            assert!(detect_a2dp_sink(None).is_none(), "stalled probes");
            let elapsed = started.elapsed();
            assert!(
                elapsed < STARTUP_PROBE_BUDGET + Duration::from_millis(400),
                "stalled probes exceeded the overall budget: {elapsed:?}"
            );
            return;
        }

        let temp = tempfile::tempdir().expect("create temp dir");
        let log = temp.path().join("pactl.log");
        let script = temp.path().join("pactl");
        let body = format!(
            "#!/bin/sh\nlog='{}'\nsink='{}'\nprintf '%s\\n' \"$*\" >> \"$log\"\nn=$(wc -l < \"$log\")\nif [ \"$1\" = get-default-sink ]; then\n  if [ \"$n\" -le 2 ]; then sleep 1.1; elif [ \"$n\" -le 4 ]; then sleep 1.1; fi\n  printf '%s\\n' \"$sink\"\n  exit 0\nfi\nif [ \"$n\" = 2 ]; then\n  sleep 1.1\n  printf 'Sink #1\\n\\tName: %s\\n\\tProperties:\\n\\t\\tapi.bluez5.profile = \"a2dp-sink\"\\n' \"$sink\"\n  exit 0\nfi\nif [ \"$n\" = 4 ]; then\n  sleep 1.1\n  exit 0\nfi\nif [ \"$n\" = 5 ]; then\n  sleep 1.1\n  printf 'Card #1\\n\\tName: bluez_card.00_11_22_33_44_55\\n\\tActive Profile: a2dp-sink\\n'\n  exit 0\nfi\nexec sleep 5\n",
            log.display(),
            PIPEWIRE_SINK
        );
        std::fs::write(&script, body).expect("write fake pactl");
        let mut permissions = std::fs::metadata(&script)
            .expect("stat fake pactl")
            .permissions();
        permissions.set_mode(0o755);
        std::fs::set_permissions(&script, permissions).expect("chmod fake pactl");
        let path = format!(
            "{}:{}",
            temp.path().display(),
            std::env::var("PATH").unwrap_or_default()
        );
        let output = Command::new(std::env::current_exe().expect("current_exe"))
            .arg("--exact")
            .arg(exact_test_filter("detection_probes_share_one_startup_budget"))
            .arg("--nocapture")
            .env(CHILD_MARKER, "1")
            .env("PATH", path)
            .output()
            .expect("spawn child test");
        let log_contents = std::fs::read_to_string(&log).unwrap_or_default();
        assert_single_test_child(&output);
        assert_eq!(
            log_contents.lines().collect::<Vec<_>>(),
            vec![
                "get-default-sink",
                "list sinks",
                "get-default-sink",
                "list sinks",
                "list cards",
                "get-default-sink",
                "list sinks",
                "list cards"
            ],
            "slow probes succeed, fallback succeeds, and stalled profile probes stay bounded"
        );
    }

    #[test]
    fn usb_or_non_bluetooth_sink_does_nothing() {
        assert!(plan(
            true,
            Some(USB_SINK),
            Some("analog-stereo"),
            Some(Path::new("/opt/modora")),
            &[],
        )
        .is_none());
        assert!(plan(
            true,
            Some(USB_SINK),
            Some("a2dp-sink"),
            Some(Path::new("/opt/modora")),
            &[],
        )
        .is_none());
    }

    #[test]
    fn hfp_or_headset_profile_on_bluez_sink_does_nothing() {
        for profile in [
            "headset-head-unit",
            "headset-head-unit-cvsd",
            "off",
            "a2dp-source",
            "",
        ] {
            assert!(
                plan(
                    true,
                    Some(PIPEWIRE_SINK),
                    Some(profile),
                    Some(Path::new("/opt/modora")),
                    &[],
                )
                .is_none(),
                "{profile:?}"
            );
        }
        assert!(plan(
            true,
            Some(PIPEWIRE_SINK),
            None,
            Some(Path::new("/opt/modora")),
            &[],
        )
        .is_none());
    }

    #[test]
    fn unset_or_blank_sink_does_nothing() {
        assert!(plan(
            true,
            None,
            Some("a2dp-sink"),
            Some(Path::new("/opt/modora")),
            &[],
        )
        .is_none());
        assert!(plan(
            true,
            Some("  "),
            Some("a2dp-sink"),
            Some(Path::new("/opt/modora")),
            &[],
        )
        .is_none());
    }

    #[test]
    fn not_eligible_does_nothing() {
        assert!(plan(
            false,
            Some(PIPEWIRE_SINK),
            Some("a2dp-sink"),
            Some(Path::new("/opt/modora")),
            &[],
        )
        .is_none());
    }

    #[test]
    fn override_zero_keeps_the_plan_disabled() {
        let env: HashMap<String, String> = [(
            "MODORA_ENV_WORKAROUNDS".to_string(),
            "0".to_string(),
        )]
        .into_iter()
        .collect();
        let detected = platform_env::detect_environment(Some("ID=cachyos\n"), &env, |_| false);
        assert!(!detected.workarounds.a2dp_compat_eligible);
        assert!(plan_a2dp_compat(
            detected.workarounds.a2dp_compat_eligible,
            Some(PIPEWIRE_SINK),
            Some("a2dp-sink"),
            Some(Path::new("/opt/modora")),
            &env,
        )
        .is_none());
    }

    #[test]
    fn missing_plugin_does_nothing() {
        assert!(plan(
            true,
            Some(PIPEWIRE_SINK),
            Some("a2dp-sink"),
            None,
            &[],
        )
        .is_none());
    }

    #[test]
    fn sink_profile_parser_reads_pipewire_and_pulseaudio_sections() {
        let pipewire = "\
Sink #53
\tState: SUSPENDED
\tName: alsa_output.pci-0000_01_00.1.pro-output-3
\tProperties:
\t\tdevice.profile.name = \"pro-audio\"
Sink #12497
\tState: SUSPENDED
\tName: bluez_output.24_B2_31_E5_B0_CC.1
\tProperties:
\t\tapi.bluez5.profile = \"a2dp-sink\"
\t\tapi.bluez5.codec = \"aac\"
";
        assert_eq!(
            parse_sink_profile(pipewire, "bluez_output.24_B2_31_E5_B0_CC.1").as_deref(),
            Some("a2dp-sink")
        );

        let pulse = "\
Sink #0
\tName: bluez_sink.00_11_22_33_44_55.a2dp_sink
\tProperties:
\t\tdevice.profile.name = \"a2dp_sink\"
";
        assert_eq!(
            parse_sink_profile(pulse, PULSE_SINK).as_deref(),
            Some("a2dp_sink")
        );
        assert_eq!(
            parse_sink_profile(pipewire, " bluez_output.24_B2_31_E5_B0_CC.1 \n").as_deref(),
            Some("a2dp-sink")
        );

        let hfp = "\
Sink #1
\tName: bluez_output.24_B2_31_E5_B0_CC.1
\tProperties:
\t\tapi.bluez5.profile = \"headset-head-unit\"
";
        assert_eq!(
            parse_sink_profile(hfp, "bluez_output.24_B2_31_E5_B0_CC.1").as_deref(),
            Some("headset-head-unit")
        );
        assert_eq!(parse_sink_profile(pulse, USB_SINK), None);
    }

    #[test]
    fn card_profile_fallback_reads_active_profile() {
        let cards = "\
Card #44
\tName: alsa_card.pci-0000_01_00.1
\tActive Profile: pro-audio
Card #173
\tName: bluez_card.24_B2_31_E5_B0_CC
\tProfiles:
\t\ta2dp-sink: High Fidelity Playback (A2DP Sink, codec AAC)
\t\theadset-head-unit: Headset Head Unit (HSP/HFP)
\tActive Profile: a2dp-sink
";
        assert_eq!(
            card_name_for_sink("bluez_output.24_B2_31_E5_B0_CC.1").as_deref(),
            Some("bluez_card.24_B2_31_E5_B0_CC")
        );
        assert_eq!(
            card_name_for_sink(PULSE_SINK).as_deref(),
            Some("bluez_card.00_11_22_33_44_55")
        );
        assert_eq!(
            parse_card_profile(cards, "bluez_card.24_B2_31_E5_B0_CC").as_deref(),
            Some("a2dp-sink")
        );
        assert_eq!(parse_card_profile(cards, "bluez_card.missing"), None);
    }

    #[test]
    fn plugin_resolution_covers_cargo_target_and_bundled_layouts() {
        let dev_exe = Path::new("/repo/src-tauri/target/debug/modora");
        let dev_plugin = Path::new("/repo/src-tauri/target/debug/libgstmodoraa2dp.so");
        assert_eq!(
            resolve_plugin_dir_with(dev_exe, None, |path| path == dev_plugin),
            Some(PathBuf::from("/repo/src-tauri/target/debug"))
        );

        let installed_exe = Path::new("/usr/bin/modora");
        let installed_plugin = Path::new("/usr/lib/Modora/libgstmodoraa2dp.so");
        assert_eq!(
            resolve_plugin_dir_with(installed_exe, None, |path| path == installed_plugin),
            Some(PathBuf::from("/usr/lib/Modora"))
        );

        let appdir = Path::new("/tmp/.mount_ModoraABC");
        let appimage_plugin = Path::new("/tmp/.mount_ModoraABC/usr/lib/Modora/libgstmodoraa2dp.so");
        assert_eq!(
            resolve_plugin_dir_with(installed_exe, Some(appdir), |path| path == appimage_plugin),
            Some(PathBuf::from("/tmp/.mount_ModoraABC/usr/lib/Modora"))
        );

        let appimage_exe = Path::new("/tmp/.mount_ModoraABC/usr/bin/modora");
        assert_eq!(
            resolve_plugin_dir_with(appimage_exe, Some(appdir), |path| path == appimage_plugin),
            Some(PathBuf::from("/tmp/.mount_ModoraABC/usr/lib/Modora"))
        );

        assert!(resolve_plugin_dir_with(installed_exe, None, |_| false).is_none());
    }
}
