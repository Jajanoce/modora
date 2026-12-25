use std::ffi::OsStr;
use std::io::Read;
use std::process::{Command, ExitStatus, Output, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

const OVERLAY_TITLE: &str = "Modora Companion";
const BORDER_COMMAND: &str = "set_overlay_no_border";
const HYPRLAND_ENV: &str = "HYPRLAND_INSTANCE_SIGNATURE";
const HYPRCTL_TIMEOUT: Duration = Duration::from_secs(2);
const DRAIN_GRACE: Duration = Duration::from_millis(100);

pub fn is_valid_hyprland_address(address: &str) -> bool {
    address
        .strip_prefix("0x")
        .is_some_and(|hex| !hex.is_empty() && hex.bytes().all(|byte| byte.is_ascii_hexdigit()))
}

/// Picks this process's own overlay window from `hyprctl clients -j` output.
pub fn select_overlay_address(clients_json: &str, pid: u32) -> Option<String> {
    let clients: Vec<serde_json::Value> = serde_json::from_str(clients_json).ok()?;
    let pid = u64::from(pid);
    clients.into_iter().find_map(|client| {
        let same_pid = client.get("pid")?.as_u64()? == pid;
        let title = client.get("title").and_then(|v| v.as_str());
        let initial = client.get("initialTitle").and_then(|v| v.as_str());
        let address = client.get("address")?.as_str()?;
        (same_pid
            && (title == Some(OVERLAY_TITLE) || initial == Some(OVERLAY_TITLE))
            && is_valid_hyprland_address(address))
            .then(|| address.to_string())
    })
}
/// Hyprland 0.57.2 routes `dispatch` through Lua (`hl.dsp.window.set_prop`).
pub fn hyprctl_args(enabled: bool, address: &str) -> Vec<String> {
    let value = if enabled { 1 } else { 0 };
    vec!["dispatch".to_string(), format!(r#"hl.dsp.window.set_prop({{ prop = "no_blur", value = {value}, window = "address:{address}" }})"#)]
}
/// Hyprland 0.57.2 border_size string prop: "0" overrides, "unset" clears PRIORITY_SET_PROP.
pub fn hyprctl_border_args(enabled: bool, address: &str) -> Vec<String> {
    let value = if enabled { "0" } else { "unset" };
    vec!["dispatch".to_string(), format!(r#"hl.dsp.window.set_prop({{ prop = "border_size", value = "{value}", window = "address:{address}" }})"#)]
}
/// Hyprland 0.57.2 writable lenient props: numeric opacity plus integer-bool overrides.
pub fn hyprctl_opacity_args(address: &str) -> Vec<Vec<String>> {
    ["opacity", "opacity_inactive", "opacity_override", "opacity_inactive_override"]
        .into_iter()
        .map(|prop| vec!["dispatch".to_string(), format!(r#"hl.dsp.window.set_prop({{ prop = "{prop}", value = 1, window = "address:{address}" }})"#)])
        .collect()
}
pub fn hyprland_session(signature: Option<&OsStr>) -> bool {
    signature.is_some_and(|value| !value.is_empty())
}
pub fn hyprctl_error(success: bool, stdout: &[u8], stderr: &[u8]) -> Result<(), String> {
    if success { return Ok(()); }
    let stdout = String::from_utf8_lossy(stdout);
    let stderr = String::from_utf8_lossy(stderr);
    let detail = [stderr.trim(), stdout.trim()].into_iter().find(|t| !t.is_empty());
    Err(format!("hyprctl failed: {}", detail.unwrap_or("exited with a failure status")))
}
fn wait_for_exit(
    mut try_wait: impl FnMut() -> std::io::Result<Option<ExitStatus>>,
    timeout: Duration,
) -> Result<ExitStatus, String> {
    let deadline = Instant::now() + timeout;
    loop {
        match try_wait() {
            Ok(Some(status)) => return Ok(status),
            Ok(None) if Instant::now() >= deadline => {
                return Err(format!("hyprctl timed out after {} ms", timeout.as_millis()));
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(10)),
            Err(error) => return Err(format!("failed to wait for hyprctl: {error}")),
        }
    }
}
fn read_stream(mut stream: impl Read + Send + 'static, sender: mpsc::Sender<Vec<u8>>) {
    std::thread::spawn(move || {
        let mut buffer = Vec::new();
        let _ = stream.read_to_end(&mut buffer);
        let _ = sender.send(buffer);
    });
}
fn receive_output(receiver: Receiver<Vec<u8>>, deadline: Instant) -> Result<Vec<u8>, String> {
    receiver
        .recv_timeout(deadline.saturating_duration_since(Instant::now()))
        .map_err(|_| "failed to read hyprctl output".to_string())
}
fn run_hyprctl(args: Vec<String>) -> Result<Output, String> {
    let mut child = Command::new("hyprctl")
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("failed to run hyprctl: {error}"))?;
    let (stdout_tx, stdout_rx) = mpsc::channel();
    let (stderr_tx, stderr_rx) = mpsc::channel();
    if let Some(stdout) = child.stdout.take() { read_stream(stdout, stdout_tx); }
    if let Some(stderr) = child.stderr.take() { read_stream(stderr, stderr_tx); }
    let status = match wait_for_exit(|| child.try_wait(), HYPRCTL_TIMEOUT) {
        Ok(status) => status,
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(error);
        }
    };
    let drain_deadline = Instant::now() + DRAIN_GRACE;
    let stdout = receive_output(stdout_rx, drain_deadline)?;
    let stderr = receive_output(stderr_rx, drain_deadline)?;
    Ok(Output { status, stdout, stderr })
}
fn apply_overlay_no_blur(enabled: bool) -> Result<bool, String> {
    let signature = std::env::var_os(HYPRLAND_ENV);
    if !cfg!(target_os = "linux") || !hyprland_session(signature.as_deref()) {
        return Ok(false);
    }
    let clients = run_hyprctl(vec!["clients".to_string(), "-j".to_string()])?;
    hyprctl_error(clients.status.success(), &clients.stdout, &clients.stderr)?;
    let clients_json = String::from_utf8_lossy(&clients.stdout);
    let Some(address) = select_overlay_address(&clients_json, std::process::id()) else {
        return Ok(false);
    };
    let output = run_hyprctl(hyprctl_args(enabled, &address))?;
    hyprctl_error(output.status.success(), &output.stdout, &output.stderr)?;
    Ok(true)
}
fn apply_overlay_no_border(enabled: bool) -> Result<bool, String> {
    let signature = std::env::var_os(HYPRLAND_ENV);
    if !cfg!(target_os = "linux") || !hyprland_session(signature.as_deref()) {
        return Ok(false);
    }
    let clients = run_hyprctl(vec!["clients".to_string(), "-j".to_string()])?;
    hyprctl_error(clients.status.success(), &clients.stdout, &clients.stderr)?;
    let clients_json = String::from_utf8_lossy(&clients.stdout);
    let Some(address) = select_overlay_address(&clients_json, std::process::id()) else {
        return Ok(false);
    };
    let output = run_hyprctl(hyprctl_border_args(enabled, &address))?;
    hyprctl_error(output.status.success(), &output.stdout, &output.stderr)?;
    Ok(true)
}
fn apply_overlay_opaque() -> Result<bool, String> {
    let signature = std::env::var_os(HYPRLAND_ENV);
    if !cfg!(target_os = "linux") || !hyprland_session(signature.as_deref()) {
        return Ok(false);
    }
    let clients = run_hyprctl(vec!["clients".to_string(), "-j".to_string()])?;
    hyprctl_error(clients.status.success(), &clients.stdout, &clients.stderr)?;
    let clients_json = String::from_utf8_lossy(&clients.stdout);
    let Some(address) = select_overlay_address(&clients_json, std::process::id()) else {
        return Ok(false);
    };
    for args in hyprctl_opacity_args(&address) {
        let output = run_hyprctl(args)?;
        hyprctl_error(output.status.success(), &output.stdout, &output.stderr)?;
    }
    Ok(true)
}
/// Applies `no_blur` to this process's overlay window only on Linux/Hyprland.
#[tauri::command]
pub async fn set_overlay_no_blur(enabled: bool) -> Result<bool, String> {
    let result = match tauri::async_runtime::spawn_blocking(move || apply_overlay_no_blur(enabled)).await {
        Ok(result) => result,
        Err(error) => Err(format!("overlay blur worker failed: {error}")),
    };
    if let Err(error) = &result {
        eprintln!("[overlay_blur] WARN set_overlay_no_blur failed enabled={enabled} error={error}");
    }
    result
}
type SerialJob = Box<dyn FnOnce() + Send + 'static>;

/// Process-wide FIFO queue for border commands. Enqueue happens synchronously at
/// native IPC command entry, before any async task or blocking worker is scheduled.
struct SerialQueue {
    sender: Mutex<mpsc::Sender<SerialJob>>,
}

impl SerialQueue {
    fn start() -> Self {
        let (sender, receiver) = mpsc::channel::<SerialJob>();
        std::thread::spawn(move || {
            for job in receiver {
                job();
            }
        });
        Self { sender: Mutex::new(sender) }
    }

    fn enqueue(&self, job: impl FnOnce() + Send + 'static) -> Result<(), String> {
        self.sender
            .lock()
            .map_err(|_| "overlay hyprctl queue unavailable".to_string())?
            .send(Box::new(job))
            .map_err(|_| "overlay hyprctl worker stopped".to_string())
    }
}

fn enqueue_border_apply(
    queue: &SerialQueue,
    enabled: bool,
    apply: impl FnOnce(bool) -> Result<bool, String> + Send + 'static,
    complete: impl FnOnce(Result<bool, String>) + Send + 'static,
) -> Result<(), String> {
    queue.enqueue(move || complete(apply(enabled)))
}

static BORDER_WORKER: OnceLock<SerialQueue> = OnceLock::new();

fn border_enabled_from_payload(payload: &tauri::ipc::InvokeBody) -> Option<bool> {
    match payload {
        tauri::ipc::InvokeBody::Json(value) => value.get("enabled").and_then(serde_json::Value::as_bool),
        tauri::ipc::InvokeBody::Raw(_) => None,
    }
}

/// Wraps Tauri's generated handler so border commands enqueue synchronously at
/// IPC entry; Tauri's async command macro defers the function body to a spawned
/// task, so an async task start cannot define the process-wide ordering point.
pub fn ordered_invoke_handler<R, F>(
    inner: F,
) -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static
where
    R: tauri::Runtime,
    F: Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static,
{
    move |invoke| {
        if invoke.message.command() == BORDER_COMMAND {
            if let Some(enabled) = border_enabled_from_payload(invoke.message.payload()) {
                let resolver = invoke.resolver.clone();
                let completion = enqueue_border_apply(
                    BORDER_WORKER.get_or_init(SerialQueue::start),
                    enabled,
                    apply_overlay_no_border,
                    move |result| {
                        if let Err(error) = &result {
                            eprintln!("[overlay_blur] WARN set_overlay_no_border failed enabled={enabled} error={error}");
                        }
                        resolver.respond(result.map_err(tauri::ipc::InvokeError::from));
                    },
                );
                if let Err(error) = completion {
                    eprintln!("[overlay_blur] WARN set_overlay_no_border failed enabled={enabled} error={error}");
                    invoke.resolver.invoke_error(tauri::ipc::InvokeError::from(error));
                }
                return true;
            }
        }
        inner(invoke)
    }
}
/// Raises this process's overlay window to 100% opacity on both focus states.
#[tauri::command]
pub async fn set_overlay_opaque() -> Result<bool, String> {
    let result = match tauri::async_runtime::spawn_blocking(apply_overlay_opaque).await {
        Ok(result) => result,
        Err(error) => Err(format!("overlay opacity worker failed: {error}")),
    };
    if let Err(error) = &result {
        eprintln!("[overlay_blur] WARN set_overlay_opaque failed error={error}");
    }
    result
}
#[cfg(test)]
mod tests {
    use super::*;
    const CLIENTS: &str = r#"[
        {"pid": 111, "title": "Modora Companion", "address": "0xaaaa"},
        {"pid": 222, "title": "Changed", "initialTitle": "Modora Companion", "address": "0xbbbb"},
        {"pid": 333, "title": "Other", "initialTitle": "Other", "address": "0xcccc"}
    ]"#;
    #[test]
    fn selects_only_this_process_overlay_and_rejects_missing_or_malformed() {
        assert_eq!(select_overlay_address(CLIENTS, 111), Some("0xaaaa".into()));
        assert_eq!(select_overlay_address(CLIENTS, 222), Some("0xbbbb".into()));
        assert_eq!(select_overlay_address(CLIENTS, 333), None);
        assert_eq!(select_overlay_address(CLIENTS, 444), None);
        assert_eq!(select_overlay_address("not json", 111), None);
        assert_eq!(select_overlay_address("[]", 111), None);
        assert_eq!(select_overlay_address(r#"[{"pid":111,"title":"Modora Companion"}]"#, 111), None);
    }
    #[test]
    fn address_validation_requires_0x_and_ascii_hex_digits() {
        for valid in ["0x0", "0xabcdef", "0xABCDEF0123456789"] {
            assert!(is_valid_hyprland_address(valid), "{valid}");
        }
        for invalid in ["", "0x", "0X1", "1x1", "0xzz", "0x12;id", "0x12 34", "0x12\n", "0x１２"] {
            assert!(!is_valid_hyprland_address(invalid), "{invalid}");
        }
        assert_eq!(select_overlay_address(r#"[{"pid":111,"title":"Modora Companion","address":"0xzz"}]"#, 111), None);
    }
    #[test]
    fn wait_for_exit_times_out_within_bound() {
        let started = Instant::now();
        let result = wait_for_exit(|| Ok(None), Duration::from_millis(40));
        assert!(result.unwrap_err().contains("timed out"));
        assert!(started.elapsed() < Duration::from_secs(1));
    }
    #[test]
    fn argument_builder_uses_verified_lua_dispatch_and_address_selector() {
        for (enabled, value) in [(true, 1), (false, 0)] {
            assert_eq!(hyprctl_args(enabled, "0xbbbb"), vec![
                "dispatch".to_string(),
                format!(r#"hl.dsp.window.set_prop({{ prop = "no_blur", value = {value}, window = "address:0xbbbb" }})"#)
            ]);
        }
    }
    #[test]
    fn hyprland_gate_and_error_mapping() {
        assert!(hyprland_session(Some(OsStr::new("sig"))));
        assert!(!hyprland_session(Some(OsStr::new(""))));
        assert!(!hyprland_session(None));
        assert_eq!(hyprctl_error(true, b"ok\n", b""), Ok(()));
        assert!(hyprctl_error(false, b"error: Invalid prop name\n", b"").unwrap_err().contains("Invalid prop name"));
        assert!(hyprctl_error(false, b"", b"boom").unwrap_err().contains("boom"));
    }
    #[test]
    fn opacity_arguments_raise_both_focus_opacities_with_overrides() {
        let args = hyprctl_opacity_args("0xbbbb");
        assert_eq!(args, vec![
            vec!["dispatch".to_string(), r#"hl.dsp.window.set_prop({ prop = "opacity", value = 1, window = "address:0xbbbb" })"#.to_string()],
            vec!["dispatch".to_string(), r#"hl.dsp.window.set_prop({ prop = "opacity_inactive", value = 1, window = "address:0xbbbb" })"#.to_string()],
            vec!["dispatch".to_string(), r#"hl.dsp.window.set_prop({ prop = "opacity_override", value = 1, window = "address:0xbbbb" })"#.to_string()],
            vec!["dispatch".to_string(), r#"hl.dsp.window.set_prop({ prop = "opacity_inactive_override", value = 1, window = "address:0xbbbb" })"#.to_string()],
        ]);
        for argv in args {
            assert_eq!(argv.len(), 2);
            assert!(!argv[1].contains("no_blur"));
            assert!(!argv[1].contains("opaque"));
            assert!(!argv[1].contains("force_rgbx"));
        }
    }
    #[test]
    fn no_blur_arguments_stay_a_single_prop_after_adding_opacity_helper() {
        let args = hyprctl_args(true, "0xbbbb");
        assert_eq!(args.len(), 2);
        assert_eq!(args[1].matches("no_blur").count(), 1);
        assert!(!args[1].contains("opacity"));
    }
    #[test]
    fn border_arguments_use_verified_border_size_override_and_unset() {
        assert_eq!(hyprctl_border_args(true, "0xbbbb"), vec![
            "dispatch".to_string(),
            r#"hl.dsp.window.set_prop({ prop = "border_size", value = "0", window = "address:0xbbbb" })"#.to_string()
        ]);
        assert_eq!(hyprctl_border_args(false, "0xbbbb"), vec![
            "dispatch".to_string(),
            r#"hl.dsp.window.set_prop({ prop = "border_size", value = "unset", window = "address:0xbbbb" })"#.to_string()
        ]);
    }
    #[test]
    fn border_arguments_are_a_single_lua_expression_without_other_props() {
        for enabled in [true, false] {
            let args = hyprctl_border_args(enabled, "0xbbbb");
            assert_eq!(args.len(), 2);
            assert_eq!(args[0], "dispatch");
            assert_eq!(args[1].matches("hl.dsp.window.set_prop").count(), 1);
            assert_eq!(args[1].matches("border_size").count(), 1);
            assert!(args[1].contains("address:0xbbbb"));
            assert!(!args[1].contains("no_border"));
            assert!(!args[1].contains("no_blur"));
            assert!(!args[1].contains("opacity"));
        }
    }
    fn border_value_from_args(enabled: bool) -> String {
        let args = hyprctl_border_args(enabled, "0xbbbb");
        let value = args[1].split("value = \"").nth(1).expect("quoted value");
        value.split('"').next().expect("closing quote").to_string()
    }
    #[test]
    fn border_invoke_contract_requires_explicit_boolean_enabled() {
        use serde_json::json;
        assert_eq!(BORDER_COMMAND, "set_overlay_no_border");
        let body = |value: serde_json::Value| tauri::ipc::InvokeBody::Json(value);
        assert_eq!(border_enabled_from_payload(&body(json!({"enabled": true}))), Some(true));
        assert_eq!(border_enabled_from_payload(&body(json!({"enabled": false}))), Some(false));
        assert_eq!(border_enabled_from_payload(&body(json!({"enabled": "true"}))), None);
        assert_eq!(border_enabled_from_payload(&tauri::ipc::InvokeBody::Raw(vec![])), None);
    }
    #[test]
    fn stalled_first_border_apply_serializes_requests_and_releases_on_error() {
        use std::sync::{Arc, Barrier};
        let queue = Arc::new(SerialQueue::start());
        let entered = Arc::new(Barrier::new(2));
        let release = Arc::new(Barrier::new(2));
        let events = Arc::new(Mutex::new(Vec::<String>::new()));
        let property = Arc::new(Mutex::new(String::new()));
        let (done_tx, done_rx) = mpsc::channel::<(bool, Result<bool, String>)>();
        let (second_started_tx, second_started_rx) = mpsc::channel::<()>();

        let (ev, prop, gate, start) = (Arc::clone(&events), Arc::clone(&property), Arc::clone(&release), Arc::clone(&entered));
        let (ev_done, done) = (Arc::clone(&events), done_tx.clone());
        enqueue_border_apply(&queue, true, move |enabled| {
            ev.lock().unwrap().push(format!("start:{enabled}"));
            start.wait();
            gate.wait();
            let value = border_value_from_args(enabled);
            *prop.lock().unwrap() = value.clone();
            ev.lock().unwrap().push(format!("applied:{enabled}:{value}"));
            Err("stalled failure".to_string())
        }, move |result| {
            ev_done.lock().unwrap().push(format!("complete:true:{}", if result.is_ok() { "ok" } else { "err" }));
            done.send((true, result)).unwrap();
        }).unwrap();

        entered.wait();
        let (ev, prop) = (Arc::clone(&events), Arc::clone(&property));
        let (ev_done, done) = (Arc::clone(&events), done_tx.clone());
        enqueue_border_apply(&queue, false, move |enabled| {
            second_started_tx.send(()).unwrap();
            ev.lock().unwrap().push(format!("start:{enabled}"));
            let value = border_value_from_args(enabled);
            *prop.lock().unwrap() = value.clone();
            ev.lock().unwrap().push(format!("applied:{enabled}:{value}"));
            Ok(true)
        }, move |result| {
            ev_done.lock().unwrap().push("complete:false:ok".to_string());
            done.send((false, result)).unwrap();
        }).unwrap();

        assert_eq!(events.lock().unwrap().as_slice(), ["start:true".to_string()]);
        assert!(second_started_rx.recv_timeout(Duration::from_millis(150)).is_err());
        assert!(matches!(done_rx.recv_timeout(Duration::from_millis(50)), Err(mpsc::RecvTimeoutError::Timeout)));
        release.wait();
        assert_eq!(done_rx.recv_timeout(Duration::from_secs(2)).unwrap(), (true, Err("stalled failure".to_string())));
        assert_eq!(done_rx.recv_timeout(Duration::from_secs(2)).unwrap(), (false, Ok(true)));
        assert_eq!(*property.lock().unwrap(), "unset");
        assert_eq!(*events.lock().unwrap(), vec![
            "start:true", "applied:true:0", "complete:true:err",
            "start:false", "applied:false:unset", "complete:false:ok",
        ]);
    }
}
