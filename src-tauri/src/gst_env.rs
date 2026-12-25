//! AppImage GStreamer startup environment and registry warmup (S11).
//!
//! Tauri's linuxdeploy GStreamer hook writes a Debian scanner path
//! (`$APPDIR/usr/lib/gstreamer1.0/gstreamer-1.0/gst-plugin-scanner`). In an
//! AppImage built on Arch the bundled scanner lives at
//! `$APPDIR/usr/lib/gstreamer-1.0/gst-plugin-scanner` instead. When the
//! configured scanner does not exist, GStreamer falls back to scanning every
//! plugin in-process, emitting one "External plugin loader failed" warning per
//! plugin and blocking the first audio pipeline initialization for seconds.
//!
//! Before WebKit starts, repair a missing scanner pointer to the bundled
//! scanner when it exists, and point an AppImage at a stable app-specific
//! registry cache so system GStreamer apps do not force a full rescan of the
//! bundled plugin set. All paths stay `OsString`/`PathBuf` end-to-end so a
//! non-UTF-8 `APPDIR` is preserved byte-for-byte.
//!
//! A background thread then warms that registry with `gst_init_check` before
//! the first WebProcess audio pipeline needs it. Startup is never blocked and
//! warmup failures are logged and ignored.

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
#[cfg(target_os = "linux")]
use std::time::Instant;

pub const ENV_SCANNER_VERSIONED: &str = "GST_PLUGIN_SCANNER_1_0";
pub const ENV_SCANNER: &str = "GST_PLUGIN_SCANNER";
pub const ENV_REGISTRY_VERSIONED: &str = "GST_REGISTRY_1_0";
pub const ENV_REGISTRY: &str = "GST_REGISTRY";
const ENV_APPDIR: &str = "APPDIR";
const ENV_XDG_CACHE_HOME: &str = "XDG_CACHE_HOME";
const ENV_HOME: &str = "HOME";
const APP_CACHE_DIR: &str = "com.modora.app";
const GSTREAMER_CACHE_DIR: &str = "gstreamer-1.0";
const REGISTRY_ARCH: &str = std::env::consts::ARCH;

/// Known bundled scanner layouts across the Linux distributions Modora bundles
/// for: Arch (`usr/lib/gstreamer-1.0`), Debian/linuxdeploy
/// (`usr/lib/gstreamer1.0/gstreamer-1.0` and the multiarch variant), and
/// Fedora (`usr/lib64/gstreamer-1.0`).
const SCANNER_RELATIVE_PATHS: &[&str] = &[
    "usr/lib/gstreamer-1.0/gst-plugin-scanner",
    "usr/lib/gstreamer1.0/gstreamer-1.0/gst-plugin-scanner",
    "usr/lib/x86_64-linux-gnu/gstreamer1.0/gstreamer-1.0/gst-plugin-scanner",
    "usr/lib/aarch64-linux-gnu/gstreamer1.0/gstreamer-1.0/gst-plugin-scanner",
    "usr/lib64/gstreamer-1.0/gst-plugin-scanner",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScannerRepair {
    pub scanner: PathBuf,
    pub env: BTreeMap<String, OsString>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegistryCachePlan {
    pub path: PathBuf,
    pub env: BTreeMap<String, OsString>,
}

pub fn scanner_candidate_paths(appdir: &Path) -> Vec<PathBuf> {
    let mut candidates = Vec::with_capacity(SCANNER_RELATIVE_PATHS.len());
    for relative in SCANNER_RELATIVE_PATHS {
        let candidate = appdir.join(relative);
        if !candidates.contains(&candidate) {
            candidates.push(candidate);
        }
    }
    candidates
}

/// Pure scanner repair planner.
///
/// Returns the environment variables to overwrite only when `APPDIR` is set,
/// a bundled scanner exists under it, and at least one configured scanner
/// variable (`GST_PLUGIN_SCANNER_1_0` or `GST_PLUGIN_SCANNER`) points to a
/// non-existent path. Existing scanner paths are never replaced, and no other
/// variable is considered.
pub fn plan_scanner_repair<F>(
    appdir: Option<&Path>,
    existing_env: &BTreeMap<String, OsString>,
    exists: F,
) -> Option<ScannerRepair>
where
    F: Fn(&Path) -> bool,
{
    let appdir = appdir.filter(|path| !path.as_os_str().is_empty())?;
    let scanner = scanner_candidate_paths(appdir)
        .into_iter()
        .find(|candidate| exists(candidate))?;
    let scanner_value = scanner.as_os_str().to_os_string();

    let mut env = BTreeMap::new();
    for key in [ENV_SCANNER_VERSIONED, ENV_SCANNER] {
        let Some(value) = existing_env.get(key) else {
            continue;
        };
        if value.is_empty() {
            continue;
        }
        let configured = Path::new(value);
        if !exists(configured) {
            env.insert(key.to_string(), scanner_value.clone());
        }
    }

    if env.is_empty() {
        return None;
    }
    Some(ScannerRepair { scanner, env })
}

fn env_nonempty<'a>(
    env: &'a BTreeMap<String, OsString>,
    key: &str,
) -> Option<&'a OsString> {
    env.get(key).filter(|value| !value.is_empty())
}

fn registry_cache_home(existing_env: &BTreeMap<String, OsString>) -> Option<PathBuf> {
    if let Some(xdg_cache_home) = env_nonempty(existing_env, ENV_XDG_CACHE_HOME) {
        let path = PathBuf::from(xdg_cache_home);
        if path.is_absolute() {
            return Some(path);
        }
    }
    env_nonempty(existing_env, ENV_HOME).map(|home| PathBuf::from(home).join(".cache"))
}

/// Pure AppImage registry-cache planner.
///
/// Inside an AppImage (`APPDIR` set) returns `GST_REGISTRY_1_0` pointing at a
/// stable app-specific registry file under `XDG_CACHE_HOME` (or
/// `$HOME/.cache` when `XDG_CACHE_HOME` is unset, empty or relative):
/// `$cache/com.modora.app/gstreamer-1.0/registry.<arch>.bin`. A user-provided
/// `GST_REGISTRY_1_0` or `GST_REGISTRY` path override is preserved and
/// disables the plan. Other `GST_REGISTRY_*` flags do not, because the
/// AppImage hook always sets `GST_REGISTRY_REUSE_PLUGIN_SCANNER`.
pub fn plan_registry_cache(
    appdir: Option<&Path>,
    existing_env: &BTreeMap<String, OsString>,
) -> Option<RegistryCachePlan> {
    appdir.filter(|path| !path.as_os_str().is_empty())?;
    if env_nonempty(existing_env, ENV_REGISTRY_VERSIONED).is_some()
        || env_nonempty(existing_env, ENV_REGISTRY).is_some()
    {
        return None;
    }
    let path = registry_cache_home(existing_env)?
        .join(APP_CACHE_DIR)
        .join(GSTREAMER_CACHE_DIR)
        .join(format!("registry.{REGISTRY_ARCH}.bin"));
    let mut env = BTreeMap::new();
    env.insert(
        ENV_REGISTRY_VERSIONED.to_string(),
        path.as_os_str().to_os_string(),
    );
    Some(RegistryCachePlan { path, env })
}

const STARTUP_ENV_KEYS: [&str; 7] = [
    ENV_APPDIR,
    ENV_SCANNER_VERSIONED,
    ENV_SCANNER,
    ENV_REGISTRY_VERSIONED,
    ENV_REGISTRY,
    ENV_XDG_CACHE_HOME,
    ENV_HOME,
];

fn collect_startup_environment() -> BTreeMap<String, OsString> {
    let mut relevant = BTreeMap::new();
    for key in STARTUP_ENV_KEYS {
        if let Some(value) = std::env::var_os(key) {
            relevant.insert(key.to_string(), value);
        }
    }
    relevant
}

/// Repairs a broken bundled scanner pointer and configures the app-specific
/// registry cache in an AppImage process before WebKit/GStreamer starts.
/// Outside an AppImage, or when a plan is not needed, the process environment
/// is untouched.
pub fn configure_startup_environment() {
    let existing = collect_startup_environment();
    let Some(appdir) = existing
        .get(ENV_APPDIR)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
    else {
        return;
    };

    if let Some(repair) = plan_scanner_repair(Some(&appdir), &existing, |path| path.is_file()) {
        for (key, value) in &repair.env {
            std::env::set_var(key, value);
        }
        let repaired = repair
            .env
            .keys()
            .map(String::as_str)
            .collect::<Vec<_>>()
            .join(",");
        eprintln!(
            "[gst_env] INFO scannerRepair=applied repaired={} scanner={}",
            repaired,
            repair.scanner.display()
        );
    }

    if let Some(registry) = plan_registry_cache(Some(&appdir), &existing) {
        let Some(parent) = registry.path.parent() else {
            return;
        };
        match std::fs::create_dir_all(parent) {
            Ok(()) => {
                for (key, value) in &registry.env {
                    std::env::set_var(key, value);
                }
                eprintln!(
                    "[gst_env] INFO registryCache=applied key={} path={}",
                    ENV_REGISTRY_VERSIONED,
                    registry.path.display()
                );
            }
            Err(error) => {
                eprintln!(
                    "[gst_env] WARN registryCache=directoryFailed path={} error={}",
                    registry.path.display(),
                    error
                );
            }
        }
    }
}

#[cfg(target_os = "linux")]
extern "C" {
    fn gst_init_check(
        argc: *mut std::os::raw::c_int,
        argv: *mut *mut *mut std::os::raw::c_char,
        error: *mut *mut std::os::raw::c_void,
    ) -> std::os::raw::c_int;
}

#[cfg(target_os = "linux")]
fn initialize_gstreamer_registry() -> bool {
    // SAFETY: null argc/argv/GError pointers are explicitly supported by
    // GStreamer; gst_init_check loads/updates the registry and returns FALSE
    // instead of aborting on failure.
    let initialized = unsafe {
        gst_init_check(
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    initialized != 0
}

/// Warm the GStreamer registry cache in a background thread of the UI process
/// after the environment is final, so the WebProcess reads a populated cache
/// instead of blocking its event loop on the first full plugin scan. Failures
/// are logged and ignored; startup is never blocked.
pub fn start_registry_warmup() {
    #[cfg(target_os = "linux")]
    {
        let spawned = std::thread::Builder::new()
            .name("gst-registry-warm".to_string())
            .spawn(|| {
                use std::io::Write;

                let started = Instant::now();
                let initialized = initialize_gstreamer_registry();
                let elapsed_ms = started.elapsed().as_millis();
                if initialized {
                    let registry = std::env::var_os(ENV_REGISTRY_VERSIONED)
                        .or_else(|| std::env::var_os(ENV_REGISTRY));
                    let metadata = registry
                        .as_deref()
                        .and_then(|path| std::fs::metadata(Path::new(path)).ok());
                    let (exists, bytes) = metadata
                        .map(|info| (true, info.len()))
                        .unwrap_or((false, 0));
                    let _ = writeln!(
                        std::io::stderr(),
                        "[gst_env] INFO registryWarm=completed elapsedMs={elapsed_ms} registryExists={exists} registryBytes={bytes}"
                    );
                } else {
                    let _ = writeln!(
                        std::io::stderr(),
                        "[gst_env] WARN registryWarm=failed elapsedMs={elapsed_ms}"
                    );
                }
            });
        if let Err(error) = spawned {
            eprintln!("[gst_env] WARN registryWarm=spawnFailed error={error}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    use std::ffi::OsString;
    use std::path::{Path, PathBuf};

    fn env(pairs: &[(&str, &str)]) -> BTreeMap<String, OsString> {
        pairs
            .iter()
            .map(|(key, value)| ((*key).to_string(), OsString::from(value)))
            .collect()
    }

    fn only<'a>(paths: &'a [&'a str]) -> impl Fn(&Path) -> bool + 'a {
        move |candidate: &Path| paths.iter().any(|path| candidate == Path::new(path))
    }

    const APPDIR: &str = "/tmp/Modora.AppDir";
    const ARCH_SCANNER: &str = "/tmp/Modora.AppDir/usr/lib/gstreamer-1.0/gst-plugin-scanner";
    const DEBIAN_SCANNER: &str =
        "/tmp/Modora.AppDir/usr/lib/gstreamer1.0/gstreamer-1.0/gst-plugin-scanner";

    #[test]
    fn repairs_missing_debian_scanner_to_the_arch_bundled_scanner() {
        let plan = plan_scanner_repair(
            Some(Path::new(APPDIR)),
            &env(&[(ENV_SCANNER_VERSIONED, DEBIAN_SCANNER)]),
            only(&[ARCH_SCANNER]),
        )
        .expect("missing Debian scanner should be repaired");

        assert_eq!(plan.scanner, Path::new(ARCH_SCANNER));
        assert_eq!(
            plan.env
                .get(ENV_SCANNER_VERSIONED)
                .map(|value| Path::new(value)),
            Some(Path::new(ARCH_SCANNER))
        );
        assert!(!plan.env.contains_key(ENV_SCANNER));
        assert_eq!(plan.env.len(), 1);
    }

    #[test]
    fn repairs_unversioned_scanner_when_it_is_the_missing_one() {
        let plan = plan_scanner_repair(
            Some(Path::new(APPDIR)),
            &env(&[(ENV_SCANNER, "/missing/gst-plugin-scanner")]),
            only(&[ARCH_SCANNER]),
        )
        .expect("missing unversioned scanner should be repaired");

        assert_eq!(
            plan.env.get(ENV_SCANNER).map(|value| Path::new(value)),
            Some(Path::new(ARCH_SCANNER))
        );
        assert!(!plan.env.contains_key(ENV_SCANNER_VERSIONED));
    }

    #[test]
    fn repairs_both_missing_scanner_variables() {
        let plan = plan_scanner_repair(
            Some(Path::new(APPDIR)),
            &env(&[
                (ENV_SCANNER_VERSIONED, DEBIAN_SCANNER),
                (ENV_SCANNER, "/missing/gst-plugin-scanner"),
            ]),
            only(&[ARCH_SCANNER]),
        )
        .expect("both missing scanner variables should be repaired");

        assert_eq!(plan.env.len(), 2);
        assert_eq!(
            plan.env
                .get(ENV_SCANNER_VERSIONED)
                .map(|value| Path::new(value)),
            Some(Path::new(ARCH_SCANNER))
        );
        assert_eq!(
            plan.env.get(ENV_SCANNER).map(|value| Path::new(value)),
            Some(Path::new(ARCH_SCANNER))
        );
    }

    #[test]
    fn finds_each_known_bundled_layout() {
        let candidates = [
            "usr/lib/gstreamer-1.0/gst-plugin-scanner",
            "usr/lib/gstreamer1.0/gstreamer-1.0/gst-plugin-scanner",
            "usr/lib/x86_64-linux-gnu/gstreamer1.0/gstreamer-1.0/gst-plugin-scanner",
            "usr/lib/aarch64-linux-gnu/gstreamer1.0/gstreamer-1.0/gst-plugin-scanner",
            "usr/lib64/gstreamer-1.0/gst-plugin-scanner",
        ];
        for relative in candidates {
            let expected = Path::new(APPDIR).join(relative);
            let expected_str = expected.to_str().expect("utf8 test path");
            let plan = plan_scanner_repair(
                Some(Path::new(APPDIR)),
                &env(&[(ENV_SCANNER_VERSIONED, "/missing/scanner")]),
                only(&[expected_str]),
            )
            .unwrap_or_else(|| panic!("layout {relative} should be discovered"));
            assert_eq!(plan.scanner, expected);
        }
    }

    #[test]
    fn leaves_an_existing_scanner_pointer_untouched() {
        let custom = "/opt/custom/gst-plugin-scanner";
        assert!(plan_scanner_repair(
            Some(Path::new(APPDIR)),
            &env(&[(ENV_SCANNER_VERSIONED, custom)]),
            only(&[custom, ARCH_SCANNER]),
        )
        .is_none());
    }

    #[test]
    fn leaves_unset_scanner_variables_untouched() {
        assert!(plan_scanner_repair(
            Some(Path::new(APPDIR)),
            &BTreeMap::new(),
            only(&[ARCH_SCANNER]),
        )
        .is_none());
        assert!(plan_scanner_repair(
            Some(Path::new(APPDIR)),
            &env(&[(ENV_SCANNER_VERSIONED, "")]),
            only(&[ARCH_SCANNER]),
        )
        .is_none());
    }

    #[test]
    fn does_nothing_outside_an_appimage() {
        assert!(plan_scanner_repair(
            None,
            &env(&[(ENV_SCANNER_VERSIONED, DEBIAN_SCANNER)]),
            only(&[ARCH_SCANNER]),
        )
        .is_none());
        assert!(plan_scanner_repair(
            Some(Path::new("")),
            &env(&[(ENV_SCANNER_VERSIONED, DEBIAN_SCANNER)]),
            only(&[ARCH_SCANNER]),
        )
        .is_none());
    }

    #[test]
    fn does_nothing_when_no_bundled_scanner_exists() {
        assert!(plan_scanner_repair(
            Some(Path::new(APPDIR)),
            &env(&[(ENV_SCANNER_VERSIONED, DEBIAN_SCANNER)]),
            |_| false,
        )
        .is_none());
    }

    #[cfg(unix)]
    #[test]
    fn handles_non_unicode_scanner_paths_without_panicking() {
        use std::os::unix::ffi::OsStringExt;

        let missing = PathBuf::from(OsString::from_vec(b"/missing/\xffscanner".to_vec()));
        let mut existing = BTreeMap::new();
        existing.insert(
            ENV_SCANNER_VERSIONED.to_string(),
            missing.clone().into_os_string(),
        );
        let plan = plan_scanner_repair(
            Some(Path::new(APPDIR)),
            &existing,
            |candidate| candidate == Path::new(ARCH_SCANNER),
        )
        .expect("non-unicode missing path should be repaired");
        assert_eq!(
            plan.env
                .get(ENV_SCANNER_VERSIONED)
                .map(|value| Path::new(value)),
            Some(Path::new(ARCH_SCANNER))
        );

        let present = PathBuf::from(OsString::from_vec(b"/existing/\xffscanner".to_vec()));
        let mut existing = BTreeMap::new();
        existing.insert(
            ENV_SCANNER_VERSIONED.to_string(),
            present.clone().into_os_string(),
        );
        let plan = plan_scanner_repair(Some(Path::new(APPDIR)), &existing, |candidate| {
            candidate == Path::new(ARCH_SCANNER) || candidate == present
        });
        assert!(
            plan.is_none(),
            "a non-unicode existing scanner path is left untouched"
        );
    }

    #[test]
    fn candidate_paths_cover_arch_first_and_are_unique() {
        let paths = scanner_candidate_paths(Path::new(APPDIR));
        assert_eq!(paths.first().map(PathBuf::as_path), Some(Path::new(ARCH_SCANNER)));
        let mut unique = paths.clone();
        unique.sort();
        unique.dedup();
        assert_eq!(unique.len(), paths.len());
    }

    #[cfg(unix)]
    #[test]
    fn preserves_a_non_unicode_appdir_in_the_repaired_scanner_environment() {
        use std::os::unix::ffi::OsStringExt;

        let appdir = PathBuf::from(OsString::from_vec(b"/tmp/Modora-\xff.AppDir".to_vec()));
        let scanner = appdir.join("usr/lib/gstreamer-1.0/gst-plugin-scanner");
        let missing = appdir
            .join("usr/lib/gstreamer1.0/gstreamer-1.0/gst-plugin-scanner");
        let mut existing = BTreeMap::new();
        existing.insert(
            ENV_SCANNER_VERSIONED.to_string(),
            missing.into_os_string(),
        );

        let plan = plan_scanner_repair(Some(&appdir), &existing, |candidate| candidate == scanner)
            .expect("non-unicode APPDIR scanner should be repaired");
        assert_eq!(plan.scanner, scanner);
        let repaired = plan
            .env
            .get(ENV_SCANNER_VERSIONED)
            .expect("scanner variable should be repaired");
        assert_eq!(
            Path::new(repaired),
            scanner.as_path(),
            "the repaired scanner value must preserve the non-UTF-8 APPDIR bytes"
        );
    }

    fn env_with(pairs: &[(&str, &Path)]) -> BTreeMap<String, OsString> {
        pairs
            .iter()
            .map(|(key, value)| ((*key).to_string(), value.as_os_str().to_os_string()))
            .collect()
    }

    fn arch_registry_path(cache_home: &Path) -> PathBuf {
        cache_home
            .join("com.modora.app")
            .join("gstreamer-1.0")
            .join(format!("registry.{}.bin", std::env::consts::ARCH))
    }

    #[test]
    fn appimage_registry_cache_uses_the_app_specific_xdg_cache_path() {
        let cache_home = Path::new("/home/tester/.cache");
        let plan = plan_registry_cache(
            Some(Path::new(APPDIR)),
            &env_with(&[("XDG_CACHE_HOME", cache_home)]),
        )
        .expect("AppImage should get an app-specific registry cache");

        let expected = arch_registry_path(cache_home);
        assert_eq!(plan.path, expected);
        assert_eq!(
            plan.env.get(ENV_REGISTRY_VERSIONED).map(|value| Path::new(value)),
            Some(expected.as_path())
        );
        assert_eq!(plan.env.len(), 1);
    }

    #[test]
    fn registry_cache_falls_back_to_home_cache_when_xdg_cache_home_is_unusable() {
        let home = Path::new("/home/tester");
        let expected = arch_registry_path(&home.join(".cache"));
        for pairs in [
            vec![("HOME", home)],
            vec![("HOME", home), ("XDG_CACHE_HOME", Path::new("relative/cache"))],
            vec![("HOME", home), ("XDG_CACHE_HOME", Path::new(""))],
        ] {
            let plan = plan_registry_cache(Some(Path::new(APPDIR)), &env_with(&pairs))
                .expect("HOME should provide the default cache directory");
            assert_eq!(plan.path, expected);
        }
    }

    #[test]
    fn registry_cache_is_skipped_outside_appimage_or_without_a_cache_home() {
        let cache_home = Path::new("/home/tester/.cache");
        assert!(plan_registry_cache(None, &env_with(&[("XDG_CACHE_HOME", cache_home)]))
            .is_none());
        assert!(plan_registry_cache(
            Some(Path::new("")),
            &env_with(&[("XDG_CACHE_HOME", cache_home)])
        )
        .is_none());
        assert!(plan_registry_cache(Some(Path::new(APPDIR)), &BTreeMap::new()).is_none());
    }

    #[test]
    fn registry_cache_respects_user_registry_file_overrides() {
        let cache_home = Path::new("/home/tester/.cache");
        let appdir = Path::new(APPDIR);
        for pairs in [
            vec![
                ("XDG_CACHE_HOME", cache_home),
                (ENV_REGISTRY_VERSIONED, Path::new("/custom/registry.bin")),
            ],
            vec![
                ("XDG_CACHE_HOME", cache_home),
                (ENV_REGISTRY, Path::new("/custom/registry.bin")),
            ],
        ] {
            assert!(
                plan_registry_cache(Some(appdir), &env_with(&pairs)).is_none(),
                "a user GST_REGISTRY path override must be preserved"
            );
        }
        // The AppImage hook always sets GST_REGISTRY_REUSE_PLUGIN_SCANNER;
        // unrelated registry flags must not disable the app-specific cache.
        assert!(
            plan_registry_cache(
                Some(appdir),
                &env_with(&[
                    ("XDG_CACHE_HOME", cache_home),
                    ("GST_REGISTRY_REUSE_PLUGIN_SCANNER", Path::new("no")),
                ])
            )
            .is_some()
        );
    }

    #[cfg(unix)]
    #[test]
    fn registry_cache_preserves_non_unicode_paths() {
        use std::os::unix::ffi::OsStringExt;

        let cache_home = PathBuf::from(OsString::from_vec(b"/tmp/cache-\xfe".to_vec()));
        let mut env = BTreeMap::new();
        env.insert(
            "XDG_CACHE_HOME".to_string(),
            cache_home.as_os_str().to_os_string(),
        );
        let plan = plan_registry_cache(Some(Path::new(APPDIR)), &env)
            .expect("non-unicode cache path should be usable");
        let expected = arch_registry_path(&cache_home);
        assert_eq!(plan.path, expected);
        assert_eq!(
            plan.env
                .get(ENV_REGISTRY_VERSIONED)
                .map(|value| Path::new(value)),
            Some(expected.as_path())
        );
    }
}
