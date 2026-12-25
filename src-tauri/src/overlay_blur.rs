use std::ffi::OsStr;

const OVERLAY_TITLE: &str = "Modora Companion";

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
            && address.starts_with("0x")
            && address.len() > 2)
            .then(|| address.to_string())
    })
}
/// Hyprland 0.57.2 routes `dispatch` through Lua (`hl.dsp.window.set_prop`).
pub fn hyprctl_args(enabled: bool, address: &str) -> Vec<String> {
    let value = if enabled { 1 } else { 0 };
    vec!["dispatch".to_string(), format!(r#"hl.dsp.window.set_prop({{ prop = "no_blur", value = {value}, window = "address:{address}" }})"#)]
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
fn run_hyprctl(args: Vec<String>) -> Result<std::process::Output, String> {
    std::process::Command::new("hyprctl").args(args).output()
        .map_err(|error| format!("failed to run hyprctl: {error}"))
}
/// Applies `no_blur` to this process's overlay window only on Linux/Hyprland.
#[tauri::command]
pub fn set_overlay_no_blur(enabled: bool) -> Result<(), String> {
    let signature = std::env::var_os("HYPRLAND_INSTANCE_SIGNATURE");
    if !cfg!(target_os = "linux") || !hyprland_session(signature.as_deref()) {
        return Ok(());
    }
    let clients = run_hyprctl(vec!["clients".to_string(), "-j".to_string()])?;
    hyprctl_error(clients.status.success(), &clients.stdout, &clients.stderr)?;
    let clients_json = String::from_utf8_lossy(&clients.stdout);
    let Some(address) = select_overlay_address(&clients_json, std::process::id()) else {
        return Ok(());
    };
    let output = run_hyprctl(hyprctl_args(enabled, &address))?;
    hyprctl_error(output.status.success(), &output.stdout, &output.stderr)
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
}
