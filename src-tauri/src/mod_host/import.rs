use super::manifest::{self, ParsedManifest, ProcessManifest, UiFile, UiSpec};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{File, OpenOptions},
    io::{Read, Seek, SeekFrom},
    path::Path,
};

#[cfg(target_os = "linux")]
const ENTRY: &str = "E_ENTRY";
const DIGEST: &str = "E_DIGEST";
const SCHEMA: &str = "E_SCHEMA";
const PLATFORM: &str = "E_PLATFORM";
/// Hard cap for one v2 entry, enforced while hashing and while copying. The
/// metadata length alone is not trusted because the source can grow meanwhile.
pub(super) const MAX_ENTRY_BYTES: u64 = 256 * 1024 * 1024;

pub(super) fn sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// The already-verified platform entry. The open descriptor is carried into the
/// package copy so the published bytes are the ones this host checked.
pub(super) struct ProcessEntry {
    pub(super) relative: String,
    pub(super) digest: String,
    pub(super) size: u64,
    pub(super) file: std::fs::File,
}

pub(super) struct Candidate {
    pub bytes: Vec<u8>,
    pub manifest: ParsedManifest,
    pub digest: String,
    pub entry: Option<ProcessEntry>,
    pub ui: Option<VerifiedUi>,
}

/// One declared v5 ui file opened from the verified source tree. The open
/// descriptor is carried into the staged package copy so the published bytes
/// are the ones this host hashed, never a second path lookup.
pub(super) struct UiFileEntry {
    pub(super) relative: String,
    pub(super) size: u64,
    pub(super) file: File,
}

/// Verified v5 ui bundle: the validated declaration and one pinned descriptor
/// per declared file, in manifest order.
pub(super) struct VerifiedUi {
    pub(super) spec: UiSpec,
    pub(super) files: Vec<UiFileEntry>,
}

fn package_dir(manifest_path: &Path) -> &Path {
    manifest_path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."))
}

impl Candidate {
    pub fn read(path: &Path) -> Result<Self, &'static str> {
        let mut options = OpenOptions::new();
        options.read(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            // FILE_FLAG_OPEN_REPARSE_POINT: inspect the final entry, not its target.
            options.custom_flags(0x0020_0000);
        }
        let file = options.open(path).map_err(|_| SCHEMA)?;
        let metadata = file.metadata().map_err(|_| SCHEMA)?;
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if metadata.file_attributes() & 0x400 != 0 {
                return Err(SCHEMA);
            }
        }
        if !metadata.is_file() {
            return Err(SCHEMA);
        }
        let mut bytes = Vec::new();
        file.take((super::strict_json::MAX_BYTES + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|_| SCHEMA)?;
        let manifest = manifest::validate_candidate(&bytes)?;
        let entry = match manifest.process() {
            Some(process) => Some(verify_process_entry(path, process)?),
            None => None,
        };
        // Only v5 declares a ui bundle; v1-v4 manifests never reach the source
        // tree, so a stray ui/ directory in one of those packages stays ignored
        // exactly as it was before v5 existed.
        let ui = match manifest.ui() {
            Some(spec) => Some(verify_ui_bundle(package_dir(path), spec)?),
            None => None,
        };
        let digest = sha256(&bytes);
        Ok(Self {
            bytes,
            manifest,
            digest,
            entry,
            ui,
        })
    }
}

/// Verifies the v2 entry for the current platform before any preview,
/// approval, restart projection or rollback. The package root is the directory
/// that holds the manifest file.
pub(super) fn verify_process_entry(
    manifest_path: &Path,
    process: &ProcessManifest,
) -> Result<ProcessEntry, &'static str> {
    let platform = process
        .platforms
        .iter()
        .find(|platform| {
            platform.os == std::env::consts::OS && platform.arch == std::env::consts::ARCH
        })
        .ok_or(PLATFORM)?;
    let package = package_dir(manifest_path);
    verified_entry(package, &process.entry, &platform.digest)
}

/// Verifies every declared v5 ui file and rejects any undeclared entry or
/// symlink under the package's `ui/` directory. Structural package failures
/// (missing, symlink, non-regular or extra entry) are `E_SCHEMA`, matching the
/// manifest/schema rejections that already govern source packages; content
/// length or digest mismatches are `E_DIGEST`, matching the verified process
/// entry. Every declared read is bounded to its manifest length plus one byte.
pub(super) fn verify_ui_bundle(
    package: &Path,
    spec: &UiSpec,
) -> Result<VerifiedUi, &'static str> {
    if spec.files.is_empty() || spec.files.len() > manifest::UI_MAX_FILES {
        return Err(SCHEMA);
    }
    let mut declared: BTreeMap<String, &UiFile> = BTreeMap::new();
    let mut needed_dirs: BTreeSet<String> = BTreeSet::new();
    let mut total: u64 = 0;
    for file in &spec.files {
        let Some(path) = manifest::normalize_ui_path(&file.path) else {
            return Err(SCHEMA);
        };
        if path != file.path || declared.insert(path, file).is_some() {
            return Err(SCHEMA);
        }
        if file.bytes > manifest::UI_MAX_FILE_BYTES {
            return Err(SCHEMA);
        }
        total = total
            .checked_add(file.bytes)
            .filter(|total| *total <= manifest::UI_MAX_TOTAL_BYTES)
            .ok_or(SCHEMA)?;
        let Some(relative) = manifest::ui_relative(&file.path) else {
            return Err(SCHEMA);
        };
        let parts: Vec<&str> = relative.split('/').collect();
        let mut prefix = String::from("ui");
        for component in &parts[..parts.len() - 1] {
            prefix.push('/');
            prefix.push_str(component);
            needed_dirs.insert(prefix.clone());
        }
    }
    let Some(entry) = manifest::normalize_ui_path(&spec.entry) else {
        return Err(SCHEMA);
    };
    if entry != spec.entry || !entry.ends_with(".html") || !declared.contains_key(&entry) {
        return Err(SCHEMA);
    }
    #[cfg(unix)]
    {
        verify_ui_bundle_unix(package, spec, &declared, &needed_dirs, &entry)
    }
    #[cfg(not(unix))]
    {
        verify_ui_bundle_portable(package, spec, &declared, &needed_dirs, &entry)
    }
}

#[cfg(unix)]
fn openat_ui_nofollow(
    directory: &File,
    name: &str,
    flags: libc::c_int,
) -> std::io::Result<File> {
    use std::{
        ffi::CString,
        os::fd::{AsRawFd, FromRawFd},
    };

    let name = CString::new(name).map_err(|_| std::io::Error::from(std::io::ErrorKind::InvalidInput))?;
    // SAFETY: the directory descriptor is live for the call and `name` is a
    // NUL-terminated string that outlives it.
    let fd = unsafe {
        libc::openat(
            directory.as_raw_fd(),
            name.as_ptr(),
            flags | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    if fd < 0 {
        return Err(std::io::Error::last_os_error());
    }
    // SAFETY: `openat` returned a new owned descriptor.
    Ok(unsafe { File::from_raw_fd(fd) })
}

#[cfg(unix)]
struct UiDirStream(*mut libc::DIR);

#[cfg(unix)]
impl Drop for UiDirStream {
    fn drop(&mut self) {
        // SAFETY: the pointer came from `fdopendir` and is closed exactly once.
        unsafe {
            libc::closedir(self.0);
        }
    }
}

#[cfg(unix)]
fn scan_ui_tree(
    directory: &File,
    prefix: &str,
    declared: &BTreeMap<String, &UiFile>,
    needed_dirs: &BTreeSet<String>,
) -> Result<(), &'static str> {
    use std::{
        ffi::{CStr, CString},
        os::fd::AsRawFd,
    };

    // `dup` gives `fdopendir` its own descriptor so closing the stream never
    // closes the pinned directory the caller still walks.
    let duplicated = unsafe { libc::dup(directory.as_raw_fd()) };
    if duplicated < 0 {
        return Err(SCHEMA);
    }
    let stream = unsafe { libc::fdopendir(duplicated) };
    if stream.is_null() {
        unsafe {
            libc::close(duplicated);
        }
        return Err(SCHEMA);
    }
    let stream = UiDirStream(stream);
    loop {
        #[cfg(target_os = "linux")]
        unsafe {
            *libc::__errno_location() = 0;
        }
        let entry = unsafe { libc::readdir(stream.0) };
        if entry.is_null() {
            #[cfg(target_os = "linux")]
            unsafe {
                if *libc::__errno_location() != 0 {
                    return Err(SCHEMA);
                }
            }
            break;
        }
        // SAFETY: `d_name` is a NUL-terminated array inside the live dirent.
        let name_bytes = unsafe { CStr::from_ptr((*entry).d_name.as_ptr()) }.to_bytes();
        if name_bytes == b"." || name_bytes == b".." {
            continue;
        }
        let name = std::str::from_utf8(name_bytes).map_err(|_| SCHEMA)?;
        let relative = format!("{prefix}/{name}");
        let c_name = CString::new(name_bytes).map_err(|_| SCHEMA)?;
        let mut stat: libc::stat = unsafe { std::mem::zeroed() };
        // SAFETY: both the descriptor and the C string are valid for the call;
        // AT_SYMLINK_NOFOLLOW classifies a symlink itself, never its target.
        let status = unsafe {
            libc::fstatat(
                directory.as_raw_fd(),
                c_name.as_ptr(),
                &mut stat,
                libc::AT_SYMLINK_NOFOLLOW,
            )
        };
        if status != 0 {
            return Err(SCHEMA);
        }
        match stat.st_mode & libc::S_IFMT {
            libc::S_IFDIR => {
                if !needed_dirs.contains(&relative) {
                    return Err(SCHEMA);
                }
                let child = openat_ui_nofollow(directory, name, libc::O_RDONLY | libc::O_DIRECTORY)
                    .map_err(|_| SCHEMA)?;
                scan_ui_tree(&child, &relative, declared, needed_dirs)?;
            }
            libc::S_IFREG => {
                if !declared.contains_key(&relative) {
                    return Err(SCHEMA);
                }
            }
            // Symlinks, FIFOs, sockets and devices are all rejected.
            _ => return Err(SCHEMA),
        }
    }
    Ok(())
}

#[cfg(unix)]
fn open_ui_declared_file(base: &File, path: &str) -> Result<File, &'static str> {
    let Some(relative) = manifest::ui_relative(path) else {
        return Err(SCHEMA);
    };
    let segments: Vec<&str> = relative.split('/').collect();
    let Some((name, directories)) = segments.split_last() else {
        return Err(SCHEMA);
    };
    if name.is_empty() || directories.iter().any(|part| part.is_empty()) {
        return Err(SCHEMA);
    }
    let mut owned: Option<File> = None;
    for component in directories {
        let parent = owned.as_ref().unwrap_or(base);
        let next = openat_ui_nofollow(parent, component, libc::O_RDONLY | libc::O_DIRECTORY)
            .map_err(|_| SCHEMA)?;
        owned = Some(next);
    }
    let parent = owned.as_ref().unwrap_or(base);
    openat_ui_nofollow(parent, name, libc::O_RDONLY | libc::O_NONBLOCK).map_err(|_| SCHEMA)
}

#[cfg(unix)]
fn verify_ui_bundle_unix(
    package: &Path,
    spec: &UiSpec,
    declared: &BTreeMap<String, &UiFile>,
    needed_dirs: &BTreeSet<String>,
    entry: &str,
) -> Result<VerifiedUi, &'static str> {
    use std::os::unix::fs::OpenOptionsExt;

    let root = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(package)
        .map_err(|_| SCHEMA)?;
    let ui_directory = openat_ui_nofollow(&root, "ui", libc::O_RDONLY | libc::O_DIRECTORY)
        .map_err(|_| SCHEMA)?;
    if !ui_directory.metadata().map_err(|_| SCHEMA)?.is_dir() {
        return Err(SCHEMA);
    }
    scan_ui_tree(&ui_directory, "ui", declared, needed_dirs)?;

    let mut files = Vec::with_capacity(spec.files.len());
    let mut has_entry = false;
    for file in &spec.files {
        let mut opened = open_ui_declared_file(&ui_directory, &file.path)?;
        if !opened.metadata().map_err(|_| SCHEMA)?.is_file() {
            return Err(SCHEMA);
        }
        // Never read more than the manifest-declared length plus one byte, so
        // an oversized source cannot be consumed in full.
        let bound = file.bytes.saturating_add(1);
        let mut hasher = Sha256::new();
        let mut handle = (&opened).take(bound);
        let mut buffer = [0u8; 64 * 1024];
        let mut total = 0u64;
        loop {
            let read = handle.read(&mut buffer).map_err(|_| DIGEST)?;
            if read == 0 {
                break;
            }
            total += read as u64;
            if total > file.bytes {
                return Err(DIGEST);
            }
            hasher.update(&buffer[..read]);
        }
        if total != file.bytes || format!("{:x}", hasher.finalize()) != file.sha256 {
            return Err(DIGEST);
        }
        opened.seek(SeekFrom::Start(0)).map_err(|_| SCHEMA)?;
        if file.path == entry {
            has_entry = true;
        }
        files.push(UiFileEntry {
            relative: file.path.clone(),
            size: file.bytes,
            file: opened,
        });
    }
    if !has_entry {
        return Err(SCHEMA);
    }
    Ok(VerifiedUi {
        spec: spec.clone(),
        files,
    })
}

#[cfg(not(unix))]
fn scan_ui_tree_portable(
    directory: &Path,
    prefix: &str,
    declared: &BTreeMap<String, &UiFile>,
    needed_dirs: &BTreeSet<String>,
) -> Result<(), &'static str> {
    for entry in std::fs::read_dir(directory).map_err(|_| SCHEMA)? {
        let entry = entry.map_err(|_| SCHEMA)?;
        let name = entry.file_name().into_string().map_err(|_| SCHEMA)?;
        let relative = format!("{prefix}/{name}");
        let metadata = std::fs::symlink_metadata(entry.path()).map_err(|_| SCHEMA)?;
        if metadata.file_type().is_symlink() {
            return Err(SCHEMA);
        }
        if metadata.is_dir() {
            if !needed_dirs.contains(&relative) {
                return Err(SCHEMA);
            }
            scan_ui_tree_portable(&entry.path(), &relative, declared, needed_dirs)?;
        } else if metadata.is_file() {
            if !declared.contains_key(&relative) {
                return Err(SCHEMA);
            }
        } else {
            return Err(SCHEMA);
        }
    }
    Ok(())
}

#[cfg(not(unix))]
/// Portable (non-Unix) verification path. On Windows, the path-based
/// `symlink_metadata` checks before opening a declared file leave a residual
/// TOCTOU window between the reparse check and the final open; private host
/// directory permissions, startup re-verification and serve-time hash checks
/// bound the exposure, but there is no descriptor-relative `O_NOFOLLOW`
/// equivalent on this path.
fn verify_ui_bundle_portable(
    package: &Path,
    spec: &UiSpec,
    declared: &BTreeMap<String, &UiFile>,
    needed_dirs: &BTreeSet<String>,
    entry: &str,
) -> Result<VerifiedUi, &'static str> {
    let ui_directory = package.join("ui");
    let metadata = std::fs::symlink_metadata(&ui_directory).map_err(|_| SCHEMA)?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err(SCHEMA);
    }
    scan_ui_tree_portable(&ui_directory, "ui", declared, needed_dirs)?;
    let mut files = Vec::with_capacity(spec.files.len());
    let mut has_entry = false;
    for file in &spec.files {
        let relative = manifest::ui_relative(&file.path).ok_or(SCHEMA)?;
        let path = ui_directory.join(relative);
        let metadata = std::fs::symlink_metadata(&path).map_err(|_| SCHEMA)?;
        if !metadata.is_file() || metadata.file_type().is_symlink() {
            return Err(SCHEMA);
        }
        let mut opened = OpenOptions::new().read(true).open(&path).map_err(|_| SCHEMA)?;
        let bound = file.bytes.saturating_add(1);
        let mut hasher = Sha256::new();
        let mut handle = (&opened).take(bound);
        let mut buffer = [0u8; 64 * 1024];
        let mut total = 0u64;
        loop {
            let read = handle.read(&mut buffer).map_err(|_| DIGEST)?;
            if read == 0 {
                break;
            }
            total += read as u64;
            if total > file.bytes {
                return Err(DIGEST);
            }
            hasher.update(&buffer[..read]);
        }
        if total != file.bytes || format!("{:x}", hasher.finalize()) != file.sha256 {
            return Err(DIGEST);
        }
        opened.seek(SeekFrom::Start(0)).map_err(|_| SCHEMA)?;
        if file.path == entry {
            has_entry = true;
        }
        files.push(UiFileEntry {
            relative: file.path.clone(),
            size: file.bytes,
            file: opened,
        });
    }
    if !has_entry {
        return Err(SCHEMA);
    }
    Ok(VerifiedUi {
        spec: spec.clone(),
        files,
    })
}

/// Opens and hashes a source entry through directory file descriptors so no
/// component is followed as a symlink. The verified file is rewound to its
/// start so a later launch can use it without loading it into memory.
#[cfg(target_os = "linux")]
pub(super) fn verified_entry(
    package: &Path,
    relative: &str,
    digest: &str,
) -> Result<ProcessEntry, &'static str> {
    use std::{
        io::{Seek, SeekFrom},
        os::unix::fs::{MetadataExt, OpenOptionsExt},
    };

    // A top-level "mod.json" component would collide with the manifest file the
    // store writes in every package. Other names are not restricted.
    if relative.split('/').next() == Some("mod.json") {
        return Err(ENTRY);
    }
    // The parser already rejects non-normal entry components; each remaining
    // name is opened under a pinned directory descriptor, never by full path.
    let mut parts = relative.split('/');
    let name = parts.next_back().ok_or(ENTRY)?;
    if name.is_empty() || name == ".." || parts.clone().any(|part| part.is_empty() || part == "..")
    {
        return Err(ENTRY);
    }
    let mut directory = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(package)
        .map_err(|_| ENTRY)?;
    for part in parts {
        directory = open_nofollow(&directory, part, libc::O_DIRECTORY | libc::O_RDONLY)?;
    }
    let mut file = open_nofollow(&directory, name, libc::O_RDONLY | libc::O_NONBLOCK)?;
    let metadata = file.metadata().map_err(|_| ENTRY)?;
    if !metadata.is_file() || metadata.mode() & 0o111 == 0 {
        return Err(ENTRY);
    }
    if metadata.len() > MAX_ENTRY_BYTES {
        return Err(ENTRY);
    }
    let mut hash = Sha256::new();
    let mut size = 0u64;
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer).map_err(|_| DIGEST)?;
        if read == 0 {
            break;
        }
        size += read as u64;
        if size > MAX_ENTRY_BYTES {
            return Err(ENTRY);
        }
        hash.update(&buffer[..read]);
    }
    if format!("{:x}", hash.finalize()) != digest {
        return Err(DIGEST);
    }
    file.seek(SeekFrom::Start(0)).map_err(|_| ENTRY)?;
    Ok(ProcessEntry {
        relative: relative.to_owned(),
        digest: digest.to_owned(),
        size,
        file,
    })
}

/// `openat(2)` with `O_NOFOLLOW`, so a replaced component cannot redirect us.
#[cfg(target_os = "linux")]
fn open_nofollow(
    directory: &std::fs::File,
    name: &str,
    flags: libc::c_int,
) -> Result<std::fs::File, &'static str> {
    use std::{
        ffi::CString,
        os::fd::{AsRawFd, FromRawFd},
    };

    let name = CString::new(name).map_err(|_| ENTRY)?;
    // SAFETY: the directory descriptor is live for the call and `name` is a
    // NUL-terminated string that outlives it.
    let fd = unsafe {
        libc::openat(
            directory.as_raw_fd(),
            name.as_ptr(),
            flags | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    if fd < 0 {
        return Err(ENTRY);
    }
    // SAFETY: `openat` returned a new owned descriptor.
    Ok(unsafe { std::fs::File::from_raw_fd(fd) })
}

/// Process manifests are Linux-only in v0; other targets refuse the check.
#[cfg(not(target_os = "linux"))]
pub(super) fn verified_entry(
    _package: &Path,
    _relative: &str,
    _digest: &str,
) -> Result<ProcessEntry, &'static str> {
    Err("E_UNSUPPORTED")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::{fs, path::PathBuf};

    const INPUT: &[u8] = br#"{"schemaVersion":1,"id":"fixture.data","version":"1.0.0","hostApi":{"min":"1.0.0","max":"1.0.0"},"capabilities":[],"exclusive":[],"settings":{}}"#;

    fn ui_spec(files: &[(&str, &[u8])]) -> Value {
        json!({
            "entry": "ui/index.html",
            "files": files.iter().map(|(path, bytes)| json!({
                "path": path,
                "sha256": sha256(bytes),
                "bytes": bytes.len(),
            })).collect::<Vec<_>>()
        })
    }

    fn v5_manifest(ui: Value) -> Vec<u8> {
        serde_json::to_vec(&json!({
            "schemaVersion": 5,
            "kind": "screens",
            "id": "fixture.ui",
            "version": "1.0.0",
            "hostApi": {"min": "1.0.0", "max": "1.0.0"},
            "capabilities": ["ui.screens", "companion.profile"],
            "settings": {},
            "screen": {
                "id": "list",
                "title": "Fixture",
                "titleField": "name",
                "maxRecords": 8,
                "fields": [{"id": "name", "label": "Name", "type": "string", "maxLength": 80, "default": ""}],
                "actions": ["create", "edit", "delete", "select"]
            },
            "ui": ui
        }))
        .unwrap()
    }

    fn v4_manifest() -> Vec<u8> {
        serde_json::to_vec(&json!({
            "schemaVersion": 4,
            "kind": "screens",
            "id": "fixture.ui",
            "version": "1.0.0",
            "hostApi": {"min": "1.0.0", "max": "1.0.0"},
            "capabilities": ["ui.screens", "companion.profile"],
            "settings": {},
            "screen": {
                "id": "list",
                "title": "Fixture",
                "titleField": "name",
                "maxRecords": 8,
                "fields": [{"id": "name", "label": "Name", "type": "string", "maxLength": 80, "default": ""}],
                "actions": ["create", "edit", "delete", "select"]
            }
        }))
        .unwrap()
    }

    fn write_ui_files(package: &Path, files: &[(&str, &[u8])]) {
        for (path, bytes) in files {
            let destination = package.join(path);
            fs::create_dir_all(destination.parent().unwrap()).unwrap();
            fs::write(destination, bytes).unwrap();
        }
    }

    fn v5_package(
        directory: &Path,
        files: &[(&str, &[u8])],
        ui: Value,
    ) -> (PathBuf, PathBuf) {
        let package = directory.join("package");
        fs::create_dir_all(&package).unwrap();
        write_ui_files(&package, files);
        let manifest = package.join("mod.json");
        fs::write(&manifest, v5_manifest(ui)).unwrap();
        (manifest, package)
    }

    fn default_files() -> Vec<(&'static str, &'static [u8])> {
        vec![
            ("ui/index.html", b"<!doctype html><html><body>ok</body></html>".as_slice()),
            ("ui/app.js", b"console.log('fixture');".as_slice()),
        ]
    }

    #[test]
    fn binds_digest_and_validated_manifest_to_exact_bytes() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("mod.json");
        fs::write(&path, INPUT).unwrap();
        let first = Candidate::read(&path).unwrap();
        assert_eq!(first.bytes, INPUT);
        assert_eq!(first.manifest.id(), "fixture.data");
        assert_eq!(first.digest.len(), 64);
        fs::write(&path, [INPUT, b"\n"].concat()).unwrap();
        assert_ne!(first.digest, Candidate::read(&path).unwrap().digest);
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlink_input() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("mod.json");
        fs::write(&path, INPUT).unwrap();
        let alias = directory.path().join("alias.json");
        std::os::unix::fs::symlink(&path, &alias).unwrap();
        assert_eq!(Candidate::read(&alias).err(), Some("E_SCHEMA"));
    }

    #[test]
    fn v5_valid_package_with_declared_ui_files_is_accepted() {
        let directory = tempfile::tempdir().unwrap();
        let files = default_files();
        let (manifest, package) = v5_package(directory.path(), &files, ui_spec(&files));
        // A stray file outside ui/ is outside the declared protocol surface and
        // keeps the v1-v4 import behavior of ignoring package-root extras.
        fs::write(package.join("notes.txt"), b"not part of ui").unwrap();
        assert!(Candidate::read(&manifest).is_ok());
    }

    #[test]
    fn v5_rejects_sha256_and_byte_length_mismatches_with_e_digest() {
        let directory = tempfile::tempdir().unwrap();
        let files = default_files();
        let (manifest, package) = v5_package(directory.path(), &files, ui_spec(&files));
        fs::write(package.join("ui/app.js"), b"console.log('fixturX');").unwrap();
        assert_eq!(Candidate::read(&manifest).err(), Some("E_DIGEST"));

        let directory = tempfile::tempdir().unwrap();
        let files = default_files();
        let (manifest, package) = v5_package(directory.path(), &files, ui_spec(&files));
        fs::write(package.join("ui/app.js"), b"console.log('fixture');extra").unwrap();
        assert_eq!(Candidate::read(&manifest).err(), Some("E_DIGEST"));

        let directory = tempfile::tempdir().unwrap();
        let files = default_files();
        let (manifest, package) = v5_package(directory.path(), &files, ui_spec(&files));
        fs::write(package.join("ui/app.js"), b"short").unwrap();
        assert_eq!(Candidate::read(&manifest).err(), Some("E_DIGEST"));
    }

    #[test]
    fn v5_rejects_missing_and_non_regular_declared_files_with_e_schema() {
        let directory = tempfile::tempdir().unwrap();
        let files = default_files();
        let (manifest, package) = v5_package(directory.path(), &files, ui_spec(&files));
        fs::remove_file(package.join("ui/app.js")).unwrap();
        assert_eq!(Candidate::read(&manifest).err(), Some("E_SCHEMA"));

        let directory = tempfile::tempdir().unwrap();
        let files = default_files();
        let (manifest, package) = v5_package(directory.path(), &files, ui_spec(&files));
        fs::remove_file(package.join("ui/app.js")).unwrap();
        fs::create_dir(package.join("ui/app.js")).unwrap();
        assert_eq!(Candidate::read(&manifest).err(), Some("E_SCHEMA"));
    }

    #[cfg(unix)]
    #[test]
    fn v5_rejects_symlinked_declared_file_with_e_schema() {
        use std::os::unix::fs::symlink;
        let directory = tempfile::tempdir().unwrap();
        let files = default_files();
        let (manifest, package) = v5_package(directory.path(), &files, ui_spec(&files));
        let outside = directory.path().join("outside.js");
        fs::write(&outside, files[1].1).unwrap();
        fs::remove_file(package.join("ui/app.js")).unwrap();
        symlink(&outside, package.join("ui/app.js")).unwrap();
        assert_eq!(Candidate::read(&manifest).err(), Some("E_SCHEMA"));
        assert_eq!(fs::read(&outside).unwrap(), files[1].1);
    }

    #[cfg(unix)]
    #[test]
    fn v5_rejects_symlinked_ui_directory_and_intermediate_directories() {
        use std::os::unix::fs::symlink;
        let directory = tempfile::tempdir().unwrap();
        let files = default_files();
        let package = directory.path().join("package");
        let outside = directory.path().join("outside-ui");
        fs::create_dir_all(&outside).unwrap();
        write_ui_files(&outside, &files);
        fs::create_dir_all(&package).unwrap();
        fs::write(package.join("mod.json"), v5_manifest(ui_spec(&files))).unwrap();
        symlink(&outside, package.join("ui")).unwrap();
        assert_eq!(
            Candidate::read(&package.join("mod.json")).err(),
            Some("E_SCHEMA")
        );

        let directory = tempfile::tempdir().unwrap();
        let files = vec![
            ("ui/index.html", b"<html></html>".as_slice()),
            ("ui/assets/style.css", b"body { color: red; }".as_slice()),
        ];
        let package = directory.path().join("package");
        let assets_outside = directory.path().join("assets-outside");
        fs::create_dir_all(&assets_outside).unwrap();
        fs::write(assets_outside.join("style.css"), files[1].1).unwrap();
        fs::create_dir_all(package.join("ui")).unwrap();
        fs::write(package.join("ui/index.html"), files[0].1).unwrap();
        symlink(&assets_outside, package.join("ui/assets")).unwrap();
        fs::write(package.join("mod.json"), v5_manifest(ui_spec(&files))).unwrap();
        assert_eq!(
            Candidate::read(&package.join("mod.json")).err(),
            Some("E_SCHEMA")
        );
        assert_eq!(
            fs::read(assets_outside.join("style.css")).unwrap(),
            files[1].1
        );
    }

    #[test]
    fn v5_rejects_undeclared_extra_files_under_ui_with_e_schema() {
        let directory = tempfile::tempdir().unwrap();
        let files = default_files();
        let (manifest, package) = v5_package(directory.path(), &files, ui_spec(&files));
        fs::write(package.join("ui/extra.txt"), b"extra").unwrap();
        assert_eq!(Candidate::read(&manifest).err(), Some("E_SCHEMA"));

        let directory = tempfile::tempdir().unwrap();
        let files = vec![
            ("ui/index.html", b"<html></html>".as_slice()),
            ("ui/assets/style.css", b"body {}".as_slice()),
        ];
        let (manifest, package) = v5_package(directory.path(), &files, ui_spec(&files));
        fs::write(package.join("ui/assets/extra.js"), b"bad").unwrap();
        assert_eq!(Candidate::read(&manifest).err(), Some("E_SCHEMA"));
    }

    #[test]
    fn v4_and_earlier_packages_ignore_a_stray_ui_directory_as_before() {
        let directory = tempfile::tempdir().unwrap();
        let package = directory.path().join("package");
        fs::create_dir_all(package.join("ui/nested")).unwrap();
        fs::write(package.join("ui/index.html"), b"stray").unwrap();
        fs::write(package.join("ui/nested/more.js"), b"stray").unwrap();
        let manifest = package.join("mod.json");
        fs::write(&manifest, v4_manifest()).unwrap();
        let candidate = Candidate::read(&manifest).unwrap();
        assert_eq!(candidate.digest, sha256(&v4_manifest()));
    }
}
