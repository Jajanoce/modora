use super::manifest::{self, Manifest};
use sha2::{Digest, Sha256};
use std::{fs::OpenOptions, io::Read, path::Path};

pub(super) fn sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub(super) struct Candidate {
    pub bytes: Vec<u8>,
    pub manifest: Manifest,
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
        let manifest = manifest::validate(&bytes)?;
        let digest = sha256(&bytes);
        Ok(Self {
            bytes,
            manifest,
            digest,
        })
    }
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
        assert_eq!(first.manifest.id, "fixture.data");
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
