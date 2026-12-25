use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

const PLUGIN_SOURCE: &str = "../tools/linux-a2dp/gstmodoraa2dp.c";
const PLUGIN_FILE_NAME: &str = "libgstmodoraa2dp.so";
const PLUGIN_RESOURCE: &str = "resources/libgstmodoraa2dp.so";

fn push_unique<T: PartialEq>(items: &mut Vec<T>, value: T) {
    if !items.contains(&value) {
        items.push(value);
    }
}

fn build_plugin(manifest_dir: &Path) {
    let source = manifest_dir.join(PLUGIN_SOURCE);
    let mut include_paths: Vec<PathBuf> = Vec::new();
    let mut link_paths: Vec<PathBuf> = Vec::new();
    let mut libs: Vec<String> = Vec::new();
    let mut definitions: Vec<(String, Option<String>)> = Vec::new();

    for package in ["gstreamer-1.0", "gstreamer-audio-1.0"] {
        // `gst_env.rs` calls gst_init_check through FFI to warm the registry
        // in the UI process, so Cargo must link libgstreamer-1.0 for that probe.
        // The C tracer plugin itself is still compiled/linked explicitly below.
        let emit_cargo_metadata = package == "gstreamer-1.0";
        let library = pkg_config::Config::new()
            .atleast_version("1.0")
            .cargo_metadata(emit_cargo_metadata)
            .env_metadata(false)
            .print_system_libs(false)
            .print_system_cflags(false)
            .probe(package)
            .unwrap_or_else(|error| {
                panic!(
                    "failed to find GStreamer development files ({package}) via pkg-config: {error}\n\
                     Install the GStreamer 1.0 development packages (for example libgstreamer1.0-dev \
                     and libgstreamer-plugins-base1.0-dev on Debian/Ubuntu)."
                )
            });
        for path in library.include_paths {
            push_unique(&mut include_paths, path);
        }
        for path in library.link_paths {
            push_unique(&mut link_paths, path);
        }
        for lib in library.libs {
            push_unique(&mut libs, lib);
        }
        for (key, value) in library.defines {
            definitions.push((key, value));
        }
    }

    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR is set by cargo"));
    let build_dir = out_dir.join("linux-a2dp");
    fs::create_dir_all(&build_dir).expect("create build directory for the A2DP tracer plugin");

    let mut build = cc::Build::new();
    build
        .file(&source)
        .opt_level(2)
        .pic(true)
        .warnings(true)
        .extra_warnings(true)
        .flag_if_supported("-std=gnu11")
        .flag_if_supported("-pthread")
        .out_dir(&build_dir);
    for include in &include_paths {
        build.include(include);
    }
    for (key, value) in &definitions {
        match value {
            Some(value) => {
                build.define(key, Some(value.as_str()));
            }
            None => {
                build.define(key, None);
            }
        }
    }
    let objects = build.compile_intermediates();

    let scratch_plugin = build_dir.join(PLUGIN_FILE_NAME);
    let compiler = cc::Build::new().get_compiler();
    let mut link = Command::new(compiler.path());
    for (key, value) in compiler.env() {
        link.env(key, value);
    }
    link.arg("-shared").arg("-o").arg(&scratch_plugin).args(&objects);
    link.arg("-pthread");
    for path in &link_paths {
        link.arg(format!("-L{}", path.display()));
    }
    for lib in &libs {
        link.arg(format!("-l{lib}"));
    }
    let status = link
        .status()
        .unwrap_or_else(|error| panic!("failed to start the C compiler for the A2DP tracer: {error}"));
    assert!(
        status.success(),
        "failed to link the A2DP tracer plugin"
    );

    let resource_path = manifest_dir.join(PLUGIN_RESOURCE);
    let resource_dir = resource_path
        .parent()
        .expect("resource path has a parent directory");
    fs::create_dir_all(resource_dir).expect("create resources directory");
    let compiled = fs::read(&scratch_plugin).expect("read compiled A2DP tracer plugin");
    let unchanged = fs::read(&resource_path)
        .map(|existing| existing == compiled)
        .unwrap_or(false);
    if !unchanged {
        fs::write(&resource_path, compiled).expect("write bundled A2DP tracer plugin");
    }
}

fn main() {
    println!("cargo:rerun-if-changed={PLUGIN_SOURCE}");
    println!("cargo:rerun-if-changed=build.rs");
    let manifest_dir =
        PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR is set by cargo"));
    build_plugin(&manifest_dir);
    let attributes = tauri_build::Attributes::new().plugin(
        "companion-turn",
        tauri_build::InlinedPlugin::new().commands(&["companion_turn_boundary"]),
    );
    tauri_build::try_build(attributes).expect("failed to run tauri-build");
}
