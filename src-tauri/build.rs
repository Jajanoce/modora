fn main() {
    let attributes = tauri_build::Attributes::new().plugin(
        "companion-turn",
        tauri_build::InlinedPlugin::new().commands(&["companion_turn_boundary"]),
    );
    tauri_build::try_build(attributes).expect("failed to run tauri-build");
}
