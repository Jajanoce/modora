use super::manifest::{self, ParsedManifest, ProcessManifest};
use sha2::{Digest, Sha256};
use std::{fs::OpenOptions, io::Read, path::Path};

#[cfg(target_os = "linux")]
const ENTRY: &str = "E_ENTRY";
#[cfg(target_os = "linux")]
const DIGEST: &str = "E_DIGEST";
const PLATFORM: &str = "E_PLATFORM";

pub(super) fn sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub(super) struct Candidate {
    pub bytes: Vec<u8>,
    pub manifest: ParsedManifest,
    pub digest: String,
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
        let file = options.open(path).map_err(|_| "E_SCHEMA")?;
        let metadata = file.metadata().map_err(|_| "E_SCHEMA")?;
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if metadata.file_attributes() & 0x400 != 0 {
                return Err("E_SCHEMA");
            }
        }
        if !metadata.is_file() {
            return Err("E_SCHEMA");
        }
        let mut bytes = Vec::new();
        file.take((super::strict_json::MAX_BYTES + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|_| "E_SCHEMA")?;
        let manifest = manifest::validate_candidate(&bytes)?;
        if let Some(process) = manifest.process() {
            verify_process_entry(path, process)?;
        }
        let digest = sha256(&bytes);
        Ok(Self {
            bytes,
            manifest,
            digest,
        })
    }
}

/// Verifies the v2 entry for the current platform before any preview or
/// approval. The package root is the directory that holds the manifest file.
fn verify_process_entry(manifest: &Path, process: &ProcessManifest) -> Result<(), &'static str> {
    let platform = process
        .platforms
        .iter()
        .find(|platform| {
            platform.os == std::env::consts::OS && platform.arch == std::env::consts::ARCH
        })
        .ok_or(PLATFORM)?;
    let package = manifest
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    verified_entry(package, &process.entry, &platform.digest).map(|_| ())
}

/// Opens and hashes a source entry through directory file descriptors so no
/// component is followed as a symlink. The verified file is rewound to its
/// start so a later launch can use it without loading it into memory.
#[cfg(target_os = "linux")]
pub(super) fn verified_entry(
    package: &Path,
    relative: &str,
    digest: &str,
) -> Result<std::fs::File, &'static str> {
    use std::{
        io::{Seek, SeekFrom},
        os::unix::fs::{MetadataExt, OpenOptionsExt},
    };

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
    let mut hash = Sha256::new();
    std::io::copy(&mut file, &mut hash).map_err(|_| DIGEST)?;
    if format!("{:x}", hash.finalize()) != digest {
        return Err(DIGEST);
    }
    file.seek(SeekFrom::Start(0)).map_err(|_| ENTRY)?;
    Ok(file)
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
) -> Result<std::fs::File, &'static str> {
    Err("E_UNSUPPORTED")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    const INPUT: &[u8] = br#"{"schemaVersion":1,"id":"fixture.data","version":"1.0.0","hostApi":{"min":"1.0.0","max":"1.0.0"},"capabilities":[],"exclusive":[],"settings":{}}"#;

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
}
