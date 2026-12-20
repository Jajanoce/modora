//! AppImage GStreamer plugin scanner repair (S11).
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
//! scanner when it exists. Every other environment is left untouched.

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};

pub const ENV_SCANNER_VERSIONED: &str = "GST_PLUGIN_SCANNER_1_0";
pub const ENV_SCANNER: &str = "GST_PLUGIN_SCANNER";
const ENV_APPDIR: &str = "APPDIR";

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
    pub env: BTreeMap<String, String>,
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
    let scanner_string = scanner.to_string_lossy().into_owned();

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
            env.insert(key.to_string(), scanner_string.clone());
        }
    }

    if env.is_empty() {
        return None;
    }
    Some(ScannerRepair { scanner, env })
}

fn collect_scanner_environment() -> BTreeMap<String, OsString> {
    let mut relevant = BTreeMap::new();
    for key in [ENV_SCANNER_VERSIONED, ENV_SCANNER] {
        if let Some(value) = std::env::var_os(key) {
            relevant.insert(key.to_string(), value);
        }
    }
    relevant
}

/// Repairs a broken bundled scanner pointer in an AppImage process before
/// WebKit/GStreamer starts. Outside an AppImage, or when nothing needs
/// repairing, the process environment is untouched.
pub fn configure_startup_environment() {
    let Some(appdir) = std::env::var_os(ENV_APPDIR).map(PathBuf::from) else {
        return;
    };
    let existing = collect_scanner_environment();
    let Some(repair) = plan_scanner_repair(Some(&appdir), &existing, |path| path.is_file())
    else {
        return;
    };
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
            plan.env.get(ENV_SCANNER_VERSIONED).map(String::as_str),
            Some(ARCH_SCANNER)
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
            plan.env.get(ENV_SCANNER).map(String::as_str),
            Some(ARCH_SCANNER)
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
            plan.env.get(ENV_SCANNER_VERSIONED).map(String::as_str),
            Some(ARCH_SCANNER)
        );
        assert_eq!(
            plan.env.get(ENV_SCANNER).map(String::as_str),
            Some(ARCH_SCANNER)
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
            plan.env.get(ENV_SCANNER_VERSIONED).map(String::as_str),
            Some(ARCH_SCANNER)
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
}
