use serde::{de::DeserializeOwned, Serialize};
use serde_json::Value;
use std::{
    collections::BTreeMap,
    fs::{self, DirBuilder, File, OpenOptions, TryLockError},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};
#[cfg(unix)]
use std::{
    ffi::CString,
    os::fd::{AsRawFd, FromRawFd},
};

use super::{
    companion::{self, AppliedSnapshot},
    import,
    manifest::{self, ProcessManifest, Setting},
    records::{self, RecordsDocument},
};

const STORAGE: &str = "E_STORAGE";
const SNAPSHOT_DIR: &str = "companion";
const SNAPSHOT_FILE: &str = "snapshot.json";
const SNAPSHOT_REVISION_FILE: &str = "revision";
const MAX_REVISION_BYTES: usize = 32;

pub(super) struct Store {
    root: PathBuf,
    _lock: File,
    #[cfg(test)]
    fail_after_rename: std::sync::atomic::AtomicBool,
    #[cfg(test)]
    fail_records_before_rename: std::sync::atomic::AtomicBool,
    #[cfg(test)]
    fail_records_after_rename: std::sync::atomic::AtomicBool,
    #[cfg(test)]
    fail_snapshot_before_rename: std::sync::atomic::AtomicBool,
    #[cfg(test)]
    fail_snapshot_after_rename: std::sync::atomic::AtomicBool,
    #[cfg(test)]
    fail_snapshot_clear_sync: std::sync::atomic::AtomicBool,
    #[cfg(test)]
    snapshot_clear_syncs: std::sync::atomic::AtomicU32,
}

impl Store {
    pub fn open(root: &Path) -> Result<Self, &'static str> {
        let mut dir = DirBuilder::new();
        dir.recursive(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            dir.mode(0o700);
        }
        dir.create(root).map_err(|_| STORAGE)?;
        let metadata = fs::symlink_metadata(root).map_err(|_| STORAGE)?;
        if !metadata.is_dir() {
            return Err(STORAGE);
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if metadata.permissions().mode() & 0o077 != 0 {
                return Err(STORAGE);
            }
        }
        let lock = private_write()
            .read(true)
            .create(true)
            .open(root.join("registry.lock"))
            .map_err(|_| STORAGE)?;
        lock.try_lock().map_err(|e| match e {
            TryLockError::WouldBlock => "E_BUSY",
            _ => STORAGE,
        })?;
        let pending = root.join("registry.pending");
        match fs::rename(&pending, root.join("registry.interrupted")) {
            Ok(()) => sync_dir(root).map_err(|_| STORAGE)?,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(_) => return Err(STORAGE),
        }
        Ok(Self {
            root: root.to_path_buf(),
            _lock: lock,
            #[cfg(test)]
            fail_after_rename: std::sync::atomic::AtomicBool::new(false),
            #[cfg(test)]
            fail_records_before_rename: std::sync::atomic::AtomicBool::new(false),
            #[cfg(test)]
            fail_records_after_rename: std::sync::atomic::AtomicBool::new(false),
            #[cfg(test)]
            fail_snapshot_before_rename: std::sync::atomic::AtomicBool::new(false),
            #[cfg(test)]
            fail_snapshot_after_rename: std::sync::atomic::AtomicBool::new(false),
            #[cfg(test)]
            fail_snapshot_clear_sync: std::sync::atomic::AtomicBool::new(false),
            #[cfg(test)]
            snapshot_clear_syncs: std::sync::atomic::AtomicU32::new(0),
        })
    }

    pub fn load<T: DeserializeOwned>(&self) -> Result<Option<T>, &'static str> {
        match fs::read(self.root.join("registry.json")) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map(Some)
                .map_err(|_| STORAGE),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(_) => Err(STORAGE),
        }
    }

    pub fn commit<T: Serialize>(&self, state: &T) -> Result<(), &'static str> {
        let bytes = serde_json::to_vec(state).map_err(|_| STORAGE)?;
        let pending = self.root.join("registry.pending");
        let mut file = private_write()
            .create_new(true)
            .open(&pending)
            .map_err(|_| STORAGE)?;
        let _staging = Staging(&pending);
        file.write_all(&bytes)
            .and_then(|_| file.sync_all())
            .map_err(|_| STORAGE)?;
        drop(file);
        sync_dir(&self.root).map_err(|_| STORAGE)?;
        fs::rename(&pending, self.root.join("registry.json")).map_err(|_| STORAGE)?;
        #[cfg(test)]
        if self
            .fail_after_rename
            .swap(false, std::sync::atomic::Ordering::SeqCst)
        {
            return Err("E_SAFE_MODE");
        }
        // After rename the new state is visible, even if the directory sync fails.
        sync_dir(&self.root).map_err(|_| "E_SAFE_MODE")
    }

    /// Exact host-owned copy of one installed manifest version.
    pub(super) fn package_bytes(&self, id: &str, version: &str) -> Result<Vec<u8>, &'static str> {
        let path = self
            .root
            .join("packages")
            .join(id)
            .join(version)
            .join("mod.json");
        let metadata = fs::symlink_metadata(&path).map_err(|_| STORAGE)?;
        if !metadata.is_file() {
            return Err(STORAGE);
        }
        fs::read(path).map_err(|_| STORAGE)
    }

    /// Re-verifies the stored platform entry without launching it.
    pub(super) fn verify_process_entry(
        &self,
        id: &str,
        version: &str,
        process: &ProcessManifest,
    ) -> Result<(), &'static str> {
        let manifest = self
            .root
            .join("packages")
            .join(id)
            .join(version)
            .join("mod.json");
        import::verify_process_entry(&manifest, process).map(|_| ())
    }

    /// Writes the exact imported bytes before the registry commit. Repeating the
    /// same version and bytes is idempotent; different bytes are rejected.
    pub(super) fn place_package(
        &self,
        id: &str,
        version: &str,
        bytes: &[u8],
    ) -> Result<(), &'static str> {
        let packages = self.root.join("packages");
        let package = packages.join(id);
        let directory = package.join(version);
        ensure_dir(&directory)?;
        let path = directory.join("mod.json");
        match fs::symlink_metadata(&path) {
            Ok(metadata) if !metadata.is_file() => return Err(STORAGE),
            Ok(_) => {
                if fs::read(&path).map_err(|_| STORAGE)? != bytes {
                    return Err("E_DIGEST");
                }
                // An identical retry may follow an interrupted placement.
                sync_dir(&directory).map_err(|_| STORAGE)?;
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                write_atomic(&directory, "mod.json", bytes)?;
            }
            Err(_) => return Err(STORAGE),
        }
        // The version directory is synced above; persist its entry and each
        // ancestor entry inside the store before the registry can reference it.
        for parent in [&package, &packages, &self.root] {
            sync_dir(parent).map_err(|_| STORAGE)?;
        }
        Ok(())
    }

    /// Publishes a v5 screens package: `mod.json` plus every declared `ui/`
    /// file, staged privately and published by one rename. An existing version
    /// is accepted only when its manifest bytes and entire ui bundle verify.
    pub(super) fn place_ui_package(
        &self,
        id: &str,
        version: &str,
        bytes: &[u8],
        ui: &import::VerifiedUi,
    ) -> Result<(), &'static str> {
        let packages = self.root.join("packages");
        let package = packages.join(id);
        let directory = package.join(version);
        match fs::symlink_metadata(&directory) {
            Ok(metadata) if !metadata.is_dir() => return Err(STORAGE),
            Ok(_) => {
                let manifest = directory.join("mod.json");
                let metadata = fs::symlink_metadata(&manifest).map_err(|_| STORAGE)?;
                if !metadata.is_file() || fs::read(&manifest).map_err(|_| STORAGE)? != bytes {
                    return Err("E_DIGEST");
                }
                let verified = import::verify_ui_bundle(&directory, &ui.spec)?;
                drop(verified);
                sync_package(&directory, &package, &packages, &self.root)?;
                return Ok(());
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(_) => return Err(STORAGE),
        }

        let staging = self.staging_install_dir(id, version)?;
        let mut staged = StagingDir::new(staging);
        let root = staged.path.clone();
        write_private(&root.join("mod.json"), bytes, 0o600)?;
        let mut directories = Vec::new();
        for entry in &ui.files {
            let parts: Vec<&str> = entry.relative.split('/').collect();
            let (name, parents) = parts.split_last().ok_or("E_SCHEMA")?;
            if name.is_empty() || parents.is_empty() {
                return Err("E_SCHEMA");
            }
            let mut parent = root.clone();
            for component in parents {
                parent.push(component);
                match create_private_dir(&parent) {
                    Ok(()) => directories.push(parent.clone()),
                    Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                    Err(_) => return Err(STORAGE),
                }
            }
            copy_private(&entry.file, &parent.join(name), entry.size, 0o600, "E_DIGEST")?;
        }
        for directory in directories.iter().rev() {
            sync_dir(directory).map_err(|_| STORAGE)?;
        }
        sync_dir(&root).map_err(|_| STORAGE)?;

        // Re-read the staged tree before it can become the committed package:
        // a source modified after candidate verification can never publish.
        let verified = import::verify_ui_bundle(&root, &ui.spec)?;
        drop(verified);
        ensure_dir(&package)?;
        fs::rename(&root, &directory).map_err(|_| STORAGE)?;
        staged.disarm();
        // Persist the source removal too, so a crash cannot resurrect staging.
        sync_dir(&self.root.join("staging")).map_err(|_| STORAGE)?;
        sync_package(&directory, &package, &packages, &self.root)
    }

    /// Verifies a stored package whose manifest digest is trusted by the
    /// caller: manifest digest, validated manifest and (for v5) the complete
    /// stored `ui/` bundle. A v1-v4 package returns `None`.
    pub(super) fn verified_ui_bundle_at(
        &self,
        id: &str,
        version: &str,
        digest: &str,
    ) -> Result<Option<(PathBuf, manifest::UiSpec)>, &'static str> {
        if !manifest::valid_id(id) || semver::Version::parse(version).is_err() {
            return Ok(None);
        }
        let bytes = self.package_bytes(id, version)?;
        if import::sha256(&bytes) != digest {
            return Err("E_DIGEST");
        }
        let parsed = manifest::validate_candidate(&bytes).map_err(|_| "E_SCHEMA")?;
        let Some(spec) = parsed.ui() else {
            return Ok(None);
        };
        let spec = spec.clone();
        let directory = self.package_dir(id, version);
        let verified = import::verify_ui_bundle(&directory, &spec)?;
        drop(verified);
        let root = fs::canonicalize(directory.join("ui")).map_err(|_| STORAGE)?;
        if !fs::symlink_metadata(&root).map_err(|_| STORAGE)?.is_dir() {
            return Err(STORAGE);
        }
        Ok(Some((root, spec)))
    }

    /// Standalone store-level resolver for one committed active v5 screens
    /// version to its fully re-verified ui bundle and absolute `ui/` root.
    /// "Active" here is the persisted registry flag (`Installed.active`) for
    /// that exact id and version; runtime-only gates (safe mode and the
    /// in-memory disabled map) are enforced by `Host::active_ui_bundle`, which
    /// now returns the committed validated declaration without filesystem I/O
    /// on the serve path (the protocol verifies the requested file at serve
    /// time). This method keeps the complete bundle re-verification for
    /// callers that only hold the store.
    pub(super) fn active_ui_bundle(
        &self,
        id: &str,
        version: &str,
    ) -> Result<Option<(PathBuf, manifest::UiSpec)>, &'static str> {
        if !manifest::valid_id(id) || semver::Version::parse(version).is_err() {
            return Ok(None);
        }
        let state = self.load::<super::host::State>()?.unwrap_or_default();
        let Some(digest) = state.active_screens_digest(id, version) else {
            return Ok(None);
        };
        let digest = digest.to_owned();
        self.verified_ui_bundle_at(id, version, &digest)
    }

    /// Publishes a v2 process package: only `mod.json` and the current-platform
    /// entry executable are inside. An interpreter, runtime libraries and model
    /// files the entry loads stay outside the package and are not covered by the
    /// manifest digest or the entry digest; this host installs only the verified
    /// bytes and later launches only the entry.
    ///
    /// The complete version directory is staged privately on the same filesystem
    /// and published by one rename, so no partially visible package can exist.
    pub(super) fn place_process_package(
        &self,
        id: &str,
        version: &str,
        bytes: &[u8],
        entry: &import::ProcessEntry,
    ) -> Result<(), &'static str> {
        let packages = self.root.join("packages");
        let package = packages.join(id);
        let directory = package.join(version);
        match fs::symlink_metadata(&directory) {
            Ok(metadata) if !metadata.is_dir() => return Err(STORAGE),
            Ok(_) => {
                let manifest = directory.join("mod.json");
                let metadata = fs::symlink_metadata(&manifest).map_err(|_| STORAGE)?;
                if !metadata.is_file() || fs::read(&manifest).map_err(|_| STORAGE)? != bytes {
                    return Err("E_DIGEST");
                }
                let verified =
                    import::verified_entry(&directory, &entry.relative, &entry.digest)?;
                if verified.size != entry.size {
                    return Err("E_DIGEST");
                }
                sync_package(&directory, &package, &packages, &self.root)?;
                return Ok(());
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(_) => return Err(STORAGE),
        }

        // A top-level "mod.json" component would collide with the manifest file
        // every package writes itself. No other entry name is restricted.
        if entry.relative.split('/').next() == Some("mod.json") {
            return Err("E_ENTRY");
        }
        let staging = self.staging_install_dir(id, version)?;
        let mut staged = StagingDir::new(staging);
        let root = staged.path.clone();
        write_private(&root.join("mod.json"), bytes, 0o600)?;

        let parts: Vec<&str> = entry.relative.split('/').collect();
        let (name, parents) = parts.split_last().ok_or("E_ENTRY")?;
        let mut parent = root.clone();
        let mut directories = Vec::new();
        for component in parents {
            parent.push(component);
            match create_private_dir(&parent) {
                Ok(()) => directories.push(parent.clone()),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                    return Err("E_ENTRY")
                }
                Err(_) => return Err(STORAGE),
            }
        }
        copy_entry(&entry.file, &parent.join(name), entry.size)?;
        for directory in directories.iter().rev() {
            sync_dir(directory).map_err(|_| STORAGE)?;
        }
        sync_dir(&root).map_err(|_| STORAGE)?;

        // Re-read the staged bytes. A source modified after approval can never
        // become the published package because the digest and size must match.
        let verified = import::verified_entry(&root, &entry.relative, &entry.digest)?;
        if verified.size != entry.size {
            return Err("E_DIGEST");
        }
        drop(verified);
        ensure_dir(&package)?;
        // The store lock admits one writer; the destination was absent or was
        // verified idempotent above, so no existing version is replaced.
        fs::rename(&root, &directory).map_err(|_| STORAGE)?;
        staged.disarm();
        // Persist the source removal too, so a crash cannot resurrect staging.
        sync_dir(&self.root.join("staging")).map_err(|_| STORAGE)?;
        sync_package(&directory, &package, &packages, &self.root)
    }

    fn staging_install_dir(&self, id: &str, version: &str) -> Result<PathBuf, &'static str> {
        let staging = self.root.join("staging");
        ensure_dir(&staging)?;
        let digest = import::sha256(format!("install/{id}/{version}").as_bytes());
        let stem = format!("install-{}", &digest[..32]);
        let mut suffix = 0u32;
        loop {
            let path = if suffix == 0 {
                staging.join(&stem)
            } else {
                staging.join(format!("{stem}-{suffix}"))
            };
            match create_private_dir(&path) {
                Ok(()) => return Ok(path),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => suffix += 1,
                Err(_) => return Err(STORAGE),
            }
            if suffix > 1000 {
                return Err(STORAGE);
            }
        }
    }

    /// Replaces the preserved settings mirror atomically. The committed
    /// registry remains the authority; this file carries data across uninstall.
    pub(super) fn write_settings(
        &self,
        id: &str,
        settings: &BTreeMap<String, Value>,
    ) -> Result<(), &'static str> {
        let directory = self.root.join("data").join(id);
        ensure_dir(&directory)?;
        match fs::symlink_metadata(directory.join("settings.json")) {
            Ok(metadata) if !metadata.is_file() => return Err(STORAGE),
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(_) => return Err(STORAGE),
        }
        let bytes = serde_json::to_vec(settings).map_err(|_| STORAGE)?;
        write_atomic(&directory, "settings.json", &bytes)
    }

    /// Repairs an uncommitted or tampered mirror from the committed registry.
    pub(super) fn ensure_settings(
        &self,
        id: &str,
        settings: &BTreeMap<String, Value>,
    ) -> Result<(), &'static str> {
        let directory = self.root.join("data").join(id);
        ensure_dir(&directory)?;
        let path = directory.join("settings.json");
        let bytes = serde_json::to_vec(settings).map_err(|_| STORAGE)?;
        match fs::symlink_metadata(&path) {
            Ok(metadata) if !metadata.is_file() => return Err(STORAGE),
            Ok(_) => match fs::read(&path).map_err(|_| STORAGE)? {
                existing if existing == bytes => return Ok(()),
                _ => {}
            },
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(_) => return Err(STORAGE),
        }
        write_atomic(&directory, "settings.json", &bytes)
    }

    pub(super) fn load_settings(
        &self,
        id: &str,
    ) -> Result<Option<BTreeMap<String, Value>>, &'static str> {
        let path = self.root.join("data").join(id).join("settings.json");
        let metadata = match fs::symlink_metadata(&path) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(STORAGE),
        };
        if !metadata.is_file() {
            return Err(STORAGE);
        }
        fs::read(path)
            .map_err(|_| STORAGE)
            .and_then(|bytes| serde_json::from_slice(&bytes).map_err(|_| STORAGE))
            .map(Some)
    }

    /// Installed package root for one committed version.
    pub(super) fn package_dir(&self, id: &str, version: &str) -> PathBuf {
        self.root.join("packages").join(id).join(version)
    }

    /// Private per-mod data directory; also the worker's cwd.
    pub(super) fn data_dir(&self, id: &str) -> PathBuf {
        self.root.join("data").join(id)
    }

    /// Publishes the per-launch settings document. The committed registry values
    /// are authoritative; defaults fill only missing declared keys. A failing
    /// value, directory or write returns `E_STORAGE` before anything is launched.
    pub(super) fn write_launch_settings(
        &self,
        id: &str,
        schema: &BTreeMap<String, Setting>,
        stored: &BTreeMap<String, Value>,
    ) -> Result<(), &'static str> {
        let values = schema
            .iter()
            .map(|(key, field)| {
                let value = match stored.get(key) {
                    Some(value) if field.accepts(value) => value.clone(),
                    Some(_) => return Err(STORAGE),
                    None => field.default_value(),
                };
                Ok((key.clone(), value))
            })
            .collect::<Result<BTreeMap<String, Value>, &'static str>>()?;
        let bytes = serde_json::to_vec(&LaunchSettings {
            schema_version: 1,
            mod_id: id,
            values,
        })
        .map_err(|_| STORAGE)?;
        write_launch_atomic(&self.private_data_dir(id)?, &bytes)
    }

    #[cfg(test)]
    pub(super) fn fail_after_rename(&self) {
        self.fail_after_rename
            .store(true, std::sync::atomic::Ordering::SeqCst);
    }

    #[cfg(test)]
    pub(super) fn fail_records_before_rename(&self) {
        self.fail_records_before_rename
            .store(true, std::sync::atomic::Ordering::SeqCst);
    }

    #[cfg(test)]
    pub(super) fn fail_records_after_rename(&self) {
        self.fail_records_after_rename
            .store(true, std::sync::atomic::Ordering::SeqCst);
    }

    #[cfg(test)]
    pub(super) fn fail_snapshot_before_rename(&self) {
        self.fail_snapshot_before_rename
            .store(true, std::sync::atomic::Ordering::SeqCst);
    }

    #[cfg(test)]
    pub(super) fn fail_snapshot_after_rename(&self) {
        self.fail_snapshot_after_rename
            .store(true, std::sync::atomic::Ordering::SeqCst);
    }

    #[cfg(test)]
    pub(super) fn fail_snapshot_clear_sync(&self) { self.fail_snapshot_clear_sync.store(true, std::sync::atomic::Ordering::SeqCst); }

    pub(super) fn package_dir_exists(&self, id: &str) -> Result<bool, &'static str> {
        match fs::symlink_metadata(self.root.join("packages").join(id)) {
            Ok(metadata) if metadata.is_dir() => Ok(true),
            Ok(_) => Err(STORAGE),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
            Err(_) => Err(STORAGE),
        }
    }

    /// Installed version directories currently present on disk for one id.
    pub(super) fn package_versions(&self, id: &str) -> Result<Vec<String>, &'static str> {
        read_dir_names(&self.root.join("packages").join(id))
    }

    /// Every package id directory present on disk, including unreferenced ones.
    pub(super) fn packages(&self) -> Result<Vec<String>, &'static str> {
        read_dir_names(&self.root.join("packages"))
    }

    /// Package directory detached by an interrupted uninstall, if it is still
    /// staged under the expected committed transaction name.
    pub(super) fn detached_packages(
        &self,
        id: &str,
        transaction: &str,
    ) -> Result<Option<PathBuf>, &'static str> {
        let path = self
            .root
            .join("staging")
            .join(format!("uninstall-{transaction}-{id}"));
        match fs::symlink_metadata(&path) {
            Ok(metadata) if metadata.is_dir() => Ok(Some(path)),
            Ok(_) => Err(STORAGE),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(_) => Err(STORAGE),
        }
    }

    /// Quarantines an unreferenced package version so it cannot block a retry.
    pub(super) fn quarantine_packages(
        &self,
        id: &str,
        version: &str,
        transaction: &str,
    ) -> Result<(), &'static str> {
        let source = self.root.join("packages").join(id).join(version);
        match fs::symlink_metadata(&source) {
            Ok(metadata) if metadata.is_dir() => {}
            Ok(_) => return Err(STORAGE),
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(_) => return Err(STORAGE),
        }
        let staging = self.root.join("staging");
        ensure_dir(&staging)?;
        // Ids may be 255 bytes, so the name derives from a bounded digest instead.
        let digest = import::sha256(format!("{transaction}/{id}/{version}").as_bytes());
        let stem = format!("orphan-{}", &digest[..32]);
        let mut suffix = 0u32;
        let mut target = staging.join(&stem);
        while fs::symlink_metadata(&target).is_ok() {
            suffix += 1;
            if suffix > 1000 {
                return Err(STORAGE);
            }
            target = staging.join(format!("{stem}-{suffix}"));
        }
        fs::rename(&source, &target).map_err(|_| STORAGE)?;
        sync_dir(&self.root.join("packages")).map_err(|_| STORAGE)?;
        Ok(())
    }

    /// Moves package files out of the live tree so a failed commit can restore
    /// them. The caller discards the detached tree only after a committed removal.
    pub(super) fn detach_packages(
        &self,
        id: &str,
        transaction: &str,
    ) -> Result<Option<PathBuf>, &'static str> {
        let source = self.root.join("packages").join(id);
        match fs::symlink_metadata(&source) {
            Ok(metadata) if metadata.is_dir() => {}
            Ok(_) => return Err(STORAGE),
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(STORAGE),
        }
        let staging = self.root.join("staging");
        ensure_dir(&staging)?;
        let target = staging.join(format!("uninstall-{transaction}-{id}"));
        fs::rename(&source, &target).map_err(|_| STORAGE)?;
        if sync_dir(&self.root.join("packages")).is_err() {
            // Keep the committed package reachable instead of stranded in staging.
            let _ = fs::rename(&target, &source);
            return Err(STORAGE);
        }
        Ok(Some(target))
    }

    pub(super) fn reattach_packages(&self, id: &str, detached: &Path) -> Result<(), &'static str> {
        ensure_dir(&self.root.join("packages"))?;
        fs::rename(detached, self.root.join("packages").join(id)).map_err(|_| STORAGE)
    }

    pub(super) fn discard(&self, path: &Path) -> Result<(), &'static str> {
        fs::remove_dir_all(path).map_err(|_| STORAGE)
    }

    /// The only per-mod data deletion; callers gate it by explicit confirmation.
    pub(super) fn remove_data(&self, id: &str) -> Result<(), &'static str> {
        match fs::remove_dir_all(self.root.join("data").join(id)) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err(STORAGE),
        }
    }

    /// Classifies the stored document; an unreadable file is reported, never
    /// treated as absent, so a later save cannot silently overwrite it.
    ///
    /// A load creates and modifies nothing. On Unix every parent directory is
    /// opened one component at a time from the verified store root descriptor,
    /// with `O_DIRECTORY | O_NOFOLLOW`, and each opened descriptor is checked
    /// for the private owner/mode rule before the document is opened relative
    /// to the pinned screens descriptor. An absent directory reads exactly like
    /// an absent file.
    pub(super) fn load_records(
        &self,
        id: &str,
        screen: &str,
        max_records: u32,
    ) -> Result<RecordsLoad, &'static str> {
        let path = self.records_path(id, screen)?;
        #[cfg(unix)]
        {
            // The path only validated both identifiers; it is never resolved
            // again on Unix, where the load walks by descriptor from the root.
            drop(path);
            let directory = match self.open_records_screens(id)? {
                Some(directory) => directory,
                None => return Ok(RecordsLoad::Missing),
            };
            read_records_document(&directory, screen, max_records)
        }
        #[cfg(not(unix))]
        {
            self.load_records_path(id, &path, max_records)
        }
    }

    /// Path-based fallback for platforms without the Unix descriptor walk.
    #[cfg(not(unix))]
    fn load_records_path(
        &self,
        id: &str,
        path: &Path,
        max_records: u32,
    ) -> Result<RecordsLoad, &'static str> {
        let data = self.root.join("data");
        let module = data.join(id);
        let screens = module.join("screens");
        for directory in [&data, &module, &screens] {
            if !private_dir_exists(directory)? {
                return Ok(RecordsLoad::Missing);
            }
        }
        let metadata = match fs::symlink_metadata(path) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Ok(RecordsLoad::Missing)
            }
            Err(_) => return Err(STORAGE),
        };
        if !metadata.is_file() {
            return Ok(RecordsLoad::Incompatible("E_RECORD_PATH"));
        }
        // Bound the read before parsing: an oversized regular file gets the same
        // verdict the parser gives, without being read in full.
        if metadata.len() > records::MAX_BYTES as u64 {
            return Ok(RecordsLoad::Incompatible("E_RECORD_LIMIT"));
        }
        // O_NOFOLLOW keeps a final component swapped in after the check above
        // from being followed; `take` bounds a file that grew since then.
        let file = match private_read().open(path) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Ok(RecordsLoad::Missing)
            }
            Err(_) => return Err(STORAGE),
        };
        let mut bytes = Vec::new();
        file.take(records::MAX_BYTES as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| STORAGE)?;
        Ok(match records::parse(&bytes, max_records) {
            Ok(document) => RecordsLoad::Loaded(document),
            Err(reason) => RecordsLoad::Incompatible(reason),
        })
    }

    /// Writes the next revision under this store's single-writer lock. The
    /// expected revision must equal the disk (0 when absent); a document that
    /// cannot be parsed is refused instead of being replaced.
    pub(super) fn save_records(
        &self,
        id: &str,
        screen: &str,
        max_records: u32,
        expected: u64,
        document: &RecordsDocument,
    ) -> Result<u64, &'static str> {
        document.check(max_records)?;
        if document.revision != expected {
            return Err("E_REVISION");
        }
        #[cfg(unix)]
        return self.save_records_unix(id, screen, max_records, expected, document);
        #[cfg(not(unix))]
        return self.save_records_path(id, screen, max_records, expected, document);
    }

    /// Path-based write fallback for platforms without the Unix descriptor walk.
    #[cfg(not(unix))]
    fn save_records_path(
        &self,
        id: &str,
        screen: &str,
        max_records: u32,
        expected: u64,
        document: &RecordsDocument,
    ) -> Result<u64, &'static str> {
        verify_save_precondition(self.load_records(id, screen, max_records)?, expected)?;
        let revision = expected.checked_add(1).ok_or("E_REVISION")?;
        let next = RecordsDocument {
            revision,
            ..document.clone()
        };
        let bytes = records::serialize(&next)?;
        let directory = self.records_dir(id)?;
        self.write_records_atomic(&directory, &format!("{screen}.json"), &bytes)?;
        Ok(revision)
    }

    /// Unix save pins one verified screens directory descriptor for the revision
    /// precheck and every write. Missing parents are created relative to their
    /// verified parent descriptor; an absent directory is resolved again and rechecked.
    #[cfg(unix)]
    fn save_records_unix(
        &self,
        id: &str,
        screen: &str,
        max_records: u32,
        expected: u64,
        document: &RecordsDocument,
    ) -> Result<u64, &'static str> {
        drop(self.records_path(id, screen)?);
        let existing = self.open_records_screens(id)?;
        match &existing {
            Some(directory) => verify_save_precondition(
                read_records_document(directory, screen, max_records)?,
                expected,
            )?,
            None => verify_save_precondition(RecordsLoad::Missing, expected)?,
        }
        let revision = expected.checked_add(1).ok_or("E_REVISION")?;
        let next = RecordsDocument {
            revision,
            ..document.clone()
        };
        let bytes = records::serialize(&next)?;
        let directory = match existing {
            Some(directory) => directory,
            None => {
                self.create_records_screens(id)?;
                let directory = self.open_records_screens(id)?.ok_or(STORAGE)?;
                verify_save_precondition(
                    read_records_document(&directory, screen, max_records)?,
                    expected,
                )?;
                directory
            }
        };
        self.write_records_atomic(&directory, &format!("{screen}.json"), &bytes)?;
        Ok(revision)
    }

    /// Publishes one screen document through the shared atomic write. Only this
    /// call site takes the test-only failure hooks; production asks no hook.
    #[cfg(unix)]
    fn write_records_atomic(
        &self,
        directory: &File,
        name: &str,
        bytes: &[u8],
    ) -> Result<(), &'static str> {
        #[cfg(test)]
        let (before_rename, after_rename) = (
            || {
                self.fail_records_before_rename
                    .swap(false, std::sync::atomic::Ordering::SeqCst)
            },
            || {
                self.fail_records_after_rename
                    .swap(false, std::sync::atomic::Ordering::SeqCst)
            },
        );
        #[cfg(not(test))]
        let (before_rename, after_rename) = (|| false, || false);
        write_atomic_at_hooked(directory, name, bytes, &before_rename, &after_rename)
    }

    #[cfg(not(unix))]
    fn write_records_atomic(
        &self,
        directory: &Path,
        name: &str,
        bytes: &[u8],
    ) -> Result<(), &'static str> {
        #[cfg(test)]
        let (before_rename, after_rename) = (
            || {
                self.fail_records_before_rename
                    .swap(false, std::sync::atomic::Ordering::SeqCst)
            },
            || {
                self.fail_records_after_rename
                    .swap(false, std::sync::atomic::Ordering::SeqCst)
            },
        );
        #[cfg(not(test))]
        let (before_rename, after_rename) = (|| false, || false);
        write_atomic_hooked(directory, name, bytes, &before_rename, &after_rename)
    }

    /// Consecutive unclean starts inferred from the durable run marker. Every
    /// caller holds this Store, so the marker is only touched under the OS lock.
    pub(super) fn unclean_starts(&self) -> Result<u32, &'static str> {
        let path = self.root.join("run.marker");
        let metadata = match fs::symlink_metadata(&path) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(0),
            Err(_) => return Err(STORAGE),
        };
        if !metadata.is_file() {
            // A corrupt marker is treated as a repeated unclean start.
            return Ok(2);
        }
        let previous = match fs::read(&path) {
            Ok(bytes) => std::str::from_utf8(&bytes)
                .ok()
                .and_then(|text| text.trim().parse::<u32>().ok())
                .unwrap_or(1),
            Err(_) => 1,
        };
        Ok(previous.saturating_add(1))
    }

    /// Marks this run in progress before the host is handed to the app. A clean
    /// integration shutdown removes it; a crash leaves it for the next start.
    pub(super) fn begin_run(&self, unclean_starts: u32) -> Result<(), &'static str> {
        write_atomic(
            &self.root,
            "run.marker",
            unclean_starts.to_string().as_bytes(),
        )
    }

    /// The only clean-shutdown signal; callers ignore failures so Core stays up.
    pub(super) fn mark_clean(&self) -> Result<(), &'static str> {
        match fs::remove_file(self.root.join("run.marker")) {
            Ok(()) => sync_dir(&self.root).map_err(|_| STORAGE),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err(STORAGE),
        }
    }
}

fn read_dir_names(path: &Path) -> Result<Vec<String>, &'static str> {
    let entries = match fs::read_dir(path) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => return Err(STORAGE),
    };
    let mut names = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|_| STORAGE)?;
        if !entry.file_type().map_err(|_| STORAGE)?.is_dir() {
            continue;
        }
        if let Some(name) = entry.file_name().to_str() {
            names.push(name.to_owned());
        }
    }
    Ok(names)
}

fn ensure_dir(path: &Path) -> Result<(), &'static str> {
    let mut builder = DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path).map_err(|_| STORAGE)?;
    let metadata = fs::symlink_metadata(path).map_err(|_| STORAGE)?;
    if !metadata.is_dir() {
        return Err(STORAGE);
    }
    Ok(())
}

fn create_private_dir(path: &Path) -> io::Result<()> {
    let mut builder = DirBuilder::new();
    builder.recursive(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path)
}

fn write_private(path: &Path, bytes: &[u8], mode: u32) -> Result<(), &'static str> {
    let mut options = private_write();
    options.create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(mode);
    }
    #[cfg(not(unix))]
    let _ = mode;
    let mut file = options.open(path).map_err(|_| STORAGE)?;
    file.write_all(bytes)
        .and_then(|_| file.sync_all())
        .map_err(|_| STORAGE)
}

fn copy_entry(source: &File, path: &Path, size: u64) -> Result<(), &'static str> {
    copy_private(source, path, size, 0o700, "E_ENTRY")
}

/// Copies one verified source descriptor into a private destination file while
/// reading at most `size + 1` source bytes. Both the v2 entry (0700, read
/// failures reported as `E_ENTRY`) and v5 ui files (0600, integrity failures
/// as `E_DIGEST`) reuse this one bounded, no-follow output path.
fn copy_private(
    source: &File,
    path: &Path,
    size: u64,
    mode: u32,
    read_error: &'static str,
) -> Result<(), &'static str> {
    let mut output = private_write()
        .create_new(true)
        .open(path)
        .map_err(|_| STORAGE)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        output
            .set_permissions(fs::Permissions::from_mode(mode))
            .map_err(|_| STORAGE)?;
    }
    #[cfg(not(unix))]
    let _ = mode;
    let source = source;
    let mut reader = source.take(size.saturating_add(1));
    let mut copied = 0u64;
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = reader.read(&mut buffer).map_err(|_| read_error)?;
        if read == 0 {
            break;
        }
        copied += read as u64;
        if copied > import::MAX_ENTRY_BYTES {
            return Err("E_ENTRY");
        }
        if copied > size {
            return Err("E_DIGEST");
        }
        output.write_all(&buffer[..read]).map_err(|_| STORAGE)?;
    }
    if copied != size {
        return Err("E_DIGEST");
    }
    output.sync_all().map_err(|_| STORAGE)
}

fn sync_package(
    directory: &Path,
    package: &Path,
    packages: &Path,
    root: &Path,
) -> Result<(), &'static str> {
    for parent in [directory, package, packages, root] {
        sync_dir(parent).map_err(|_| STORAGE)?;
    }
    Ok(())
}

/// Removes this call's own partial version directory on failure.
struct StagingDir {
    path: PathBuf,
    armed: bool,
}

impl StagingDir {
    fn new(path: PathBuf) -> Self {
        Self { path, armed: true }
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for StagingDir {
    fn drop(&mut self) {
        if self.armed {
            let _ = fs::remove_dir_all(&self.path);
        }
    }
}

/// Removes this call's own staging file on drop; a renamed file no longer exists.
struct Staging<'a>(&'a Path);

impl Drop for Staging<'_> {
    fn drop(&mut self) {
        let _ = fs::remove_file(self.0);
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LaunchSettings<'a> {
    schema_version: u32,
    mod_id: &'a str,
    values: BTreeMap<String, Value>,
}

/// On-disk state of one screen document; `Incompatible` is a document the host
/// must never overwrite silently. Its reason is carried unchanged so the read
/// view can report it and every write can still refuse it.
pub(super) enum RecordsLoad {
    Missing,
    Loaded(RecordsDocument),
    Incompatible(&'static str),
}

/// On-disk state of the single host-owned applied snapshot. Only `Valid`
/// carries a snapshot; every failure is explicit and never partial.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum AppliedSnapshotState {
    Absent,
    Empty,
    Corrupt,
    Unreadable,
    Oversized,
    UnknownKey,
    InvalidSchema,
    Valid(AppliedSnapshot),
}

/// Applies the save revision fence to one classified document.
fn verify_save_precondition(load: RecordsLoad, expected: u64) -> Result<(), &'static str> {
    match load {
        RecordsLoad::Missing if expected == 0 => Ok(()),
        RecordsLoad::Loaded(current) if current.revision == expected => Ok(()),
        RecordsLoad::Incompatible(_) => Err("E_DATA_INCOMPATIBLE"),
        _ => Err("E_REVISION"),
    }
}

impl Store {
    /// Creates or validates the real private data directory used as the worker cwd.
    fn private_data_dir(&self, id: &str) -> Result<PathBuf, &'static str> {
        if !super::manifest::valid_id(id) {
            return Err(STORAGE);
        }
        let data = self.root.join("data");
        ensure_dir(&data)?;
        private_real_dir(&data)?;
        let directory = data.join(id);
        match create_private_dir(&directory) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(_) => return Err(STORAGE),
        }
        private_real_dir(&directory)?;
        Ok(directory)
    }

    /// Both ids follow the shared identifier rules before either becomes a path
    /// component; the mod rule also rejects empty, dotted-only and oversized ids.
    fn records_path(&self, id: &str, screen: &str) -> Result<PathBuf, &'static str> {
        if !super::manifest::valid_id(id) || !super::screen::valid_identifier(screen) {
            return Err(STORAGE);
        }
        Ok(self
            .root
            .join("data")
            .join(id)
            .join("screens")
            .join(format!("{screen}.json")))
    }

    /// Private `<data>/<mod>/screens` directory, created on first save only.
    #[cfg(not(unix))]
    fn records_dir(&self, id: &str) -> Result<PathBuf, &'static str> {
        let data = self.private_data_dir(id)?;
        let directory = data.join("screens");
        match create_private_dir(&directory) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(_) => return Err(STORAGE),
        }
        private_real_dir(&directory)?;
        sync_dir(&data).map_err(|_| STORAGE)?;
        Ok(directory)
    }

    /// Opens and validates the private store root descriptor that anchors the
    /// Unix records walk.
    #[cfg(unix)]
    fn open_records_root(&self) -> Result<Option<File>, &'static str> {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let root = match OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(&self.root)
        {
            Ok(root) => root,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(STORAGE),
        };
        let metadata = root.metadata().map_err(|_| STORAGE)?;
        if !metadata.is_dir() || metadata.permissions().mode() & 0o077 != 0 {
            return Err(STORAGE);
        }
        Ok(Some(root))
    }

    /// Opens the existing private `<data>/<mod>/screens` directory from a
    /// descriptor walk of the verified store root. Returns `None` when any
    /// component is absent, so a load never creates one. Every opened
    /// descendant descriptor is checked for the exact private owner/mode rule.
    #[cfg(unix)]
    fn open_records_screens(&self, id: &str) -> Result<Option<File>, &'static str> {
        use std::os::unix::fs::MetadataExt;
        if !super::manifest::valid_id(id) {
            return Err(STORAGE);
        }
        let mut directory = match self.open_records_root()? {
            Some(root) => root,
            None => return Ok(None),
        };
        // SAFETY: `geteuid` takes no arguments and has no failure mode.
        let owner = unsafe { libc::geteuid() };
        for name in ["data", id, "screens"] {
            let next = match openat_nofollow(&directory, name, libc::O_RDONLY | libc::O_DIRECTORY)
            {
                Ok(next) => next,
                Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
                Err(_) => return Err(STORAGE),
            };
            let metadata = next.metadata().map_err(|_| STORAGE)?;
            if !metadata.is_dir()
                || metadata.mode() & 0o777 != 0o700
                || metadata.uid() != owner
            {
                return Err(STORAGE);
            }
            directory = next;
        }
        Ok(Some(directory))
    }

    /// Creates any missing private parent under the verified root with `mkdirat`
    /// relative to the verified parent descriptor; each opened child is checked
    /// with the read walk's rule and a parent whose child was created is synced.
    #[cfg(unix)]
    fn create_records_screens(&self, id: &str) -> Result<(), &'static str> {
        use std::os::unix::fs::MetadataExt;
        if !super::manifest::valid_id(id) {
            return Err(STORAGE);
        }
        let mut directory = self.open_records_root()?.ok_or(STORAGE)?;
        // SAFETY: `geteuid` takes no arguments and has no failure mode.
        let owner = unsafe { libc::geteuid() };
        for name in ["data", id, "screens"] {
            let created = match mkdir_at(&directory, name) {
                Ok(()) => true,
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => false,
                Err(_) => return Err(STORAGE),
            };
            let next = openat_nofollow(&directory, name, libc::O_RDONLY | libc::O_DIRECTORY)
                .map_err(|_| STORAGE)?;
            let metadata = next.metadata().map_err(|_| STORAGE)?;
            if !metadata.is_dir() || metadata.mode() & 0o777 != 0o700 || metadata.uid() != owner {
                return Err(STORAGE);
            }
            if created {
                directory.sync_all().map_err(|_| STORAGE)?;
            }
            directory = next;
        }
        Ok(())
    }
}

impl Store {
    /// Reads the single host-owned applied snapshot without creating or
    /// changing storage; it never resolves inside any mod's data directory.
    pub(super) fn load_applied_snapshot(&self) -> AppliedSnapshotState {
        #[cfg(unix)]
        {
            self.load_snapshot_unix()
        }
        #[cfg(not(unix))]
        {
            self.load_snapshot_path()
        }
    }

    #[cfg(unix)]
    fn load_snapshot_unix(&self) -> AppliedSnapshotState {
        let directory = match self.open_companion_dir() {
            Ok(Some(directory)) => directory,
            Ok(None) => return AppliedSnapshotState::Absent,
            Err(_) => return AppliedSnapshotState::Unreadable,
        };
        match openat_nofollow(&directory, SNAPSHOT_FILE, libc::O_RDONLY | libc::O_NONBLOCK) {
            Ok(file) => read_snapshot(file),
            Err(error) if error.kind() == io::ErrorKind::NotFound => AppliedSnapshotState::Absent,
            Err(_) => AppliedSnapshotState::Unreadable,
        }
    }

    #[cfg(not(unix))]
    fn load_snapshot_path(&self) -> AppliedSnapshotState {
        let directory = self.root.join(SNAPSHOT_DIR);
        match private_dir_exists(&directory) {
            Ok(true) => {}
            Ok(false) => return AppliedSnapshotState::Absent,
            Err(_) => return AppliedSnapshotState::Unreadable,
        }
        let path = directory.join(SNAPSHOT_FILE);
        match fs::symlink_metadata(&path) {
            Ok(metadata) if metadata.is_file() => {}
            Ok(_) => return AppliedSnapshotState::Unreadable,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return AppliedSnapshotState::Absent
            }
            Err(_) => return AppliedSnapshotState::Unreadable,
        }
        match private_read().open(&path) {
            Ok(file) => read_snapshot(file),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                AppliedSnapshotState::Absent
            }
            Err(_) => AppliedSnapshotState::Unreadable,
        }
    }

    /// Effective companion revision: monotonic max of the persisted counter and
    /// a valid snapshot's applied revision. A missing counter reads as 0; a
    /// corrupt or unreadable counter is `E_STORAGE`.
    pub(super) fn effective_companion_revision(&self) -> Result<u64, &'static str> {
        let counter = self.read_revision_counter()?.unwrap_or(0);
        let snapshot = match self.load_applied_snapshot() {
            AppliedSnapshotState::Valid(snapshot) => snapshot.applied_revision,
            _ => 0,
        };
        Ok(counter.max(snapshot))
    }

    fn read_revision_counter(&self) -> Result<Option<u64>, &'static str> {
        #[cfg(unix)]
        {
            match self.open_companion_dir()? {
                Some(directory) => read_revision_counter_at(&directory),
                None => Ok(None),
            }
        }
        #[cfg(not(unix))]
        {
            let directory = self.root.join(SNAPSHOT_DIR);
            if !private_dir_exists(&directory)? { return Ok(None); }
            read_revision_counter_path(&directory)
        }
    }

    /// Validates and encodes first, then atomically replaces the single
    /// host-owned applied snapshot; invalid snapshots never reach disk.
    pub(super) fn write_applied_snapshot(
        &self,
        snapshot: &AppliedSnapshot,
    ) -> Result<(), &'static str> {
        companion::serialize(snapshot)?;
        #[cfg(unix)]
        {
            self.write_snapshot_unix(snapshot)
        }
        #[cfg(not(unix))]
        {
            self.write_snapshot_path(snapshot)
        }
    }

    #[cfg(unix)]
    fn write_snapshot_unix(&self, snapshot: &AppliedSnapshot) -> Result<(), &'static str> {
        let directory = match self.open_companion_dir()? {
            Some(directory) => directory,
            None => self.create_companion_dir()?,
        };
        // Refuse an existing symlink or non-regular snapshot path before publishing.
        match openat_nofollow(&directory, SNAPSHOT_FILE, libc::O_RDONLY | libc::O_NONBLOCK) {
            Ok(file) => {
                if !file.metadata().map_err(|_| STORAGE)?.is_file() {
                    return Err(STORAGE);
                }
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(_) => return Err(STORAGE),
        }
        let counter = read_revision_counter_at(&directory)?.unwrap_or(0);
        let current = match self.load_applied_snapshot() {
            AppliedSnapshotState::Valid(snapshot) => snapshot.applied_revision,
            _ => 0,
        };
        let next = counter.max(current).checked_add(1).ok_or(STORAGE)?;
        let bytes = stamped_snapshot_bytes(snapshot, next)?;
        write_atomic_at_hooked(&directory, SNAPSHOT_REVISION_FILE, next.to_string().as_bytes(), &|| false, &|| false)?;
        #[cfg(test)]
        let (before_rename, after_rename) = (
            || {
                self.fail_snapshot_before_rename
                    .swap(false, std::sync::atomic::Ordering::SeqCst)
            },
            || {
                self.fail_snapshot_after_rename
                    .swap(false, std::sync::atomic::Ordering::SeqCst)
            },
        );
        #[cfg(not(test))]
        let (before_rename, after_rename) = (|| false, || false);
        write_atomic_at_hooked(&directory, SNAPSHOT_FILE, &bytes, &before_rename, &after_rename)
    }

    #[cfg(unix)]
    fn create_companion_dir(&self) -> Result<File, &'static str> {
        let root = self.open_records_root()?.ok_or(STORAGE)?;
        let created = match mkdir_at(&root, SNAPSHOT_DIR) {
            Ok(()) => true,
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => false,
            Err(_) => return Err(STORAGE),
        };
        let directory = self.open_companion_dir()?.ok_or(STORAGE)?;
        if created {
            root.sync_all().map_err(|_| STORAGE)?;
        }
        Ok(directory)
    }

    #[cfg(not(unix))]
    fn write_snapshot_path(&self, snapshot: &AppliedSnapshot) -> Result<(), &'static str> {
        let directory = self.root.join(SNAPSHOT_DIR);
        if !private_dir_exists(&directory)? {
            match create_private_dir(&directory) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(_) => return Err(STORAGE),
            }
            private_real_dir(&directory)?;
            sync_dir(&self.root).map_err(|_| STORAGE)?;
        }
        match fs::symlink_metadata(directory.join(SNAPSHOT_FILE)) {
            Ok(metadata) if metadata.is_file() => {}
            Ok(_) => return Err(STORAGE),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(_) => return Err(STORAGE),
        }
        let counter = read_revision_counter_path(&directory)?.unwrap_or(0);
        let current = match self.load_applied_snapshot() {
            AppliedSnapshotState::Valid(snapshot) => snapshot.applied_revision,
            _ => 0,
        };
        let next = counter.max(current).checked_add(1).ok_or(STORAGE)?;
        let bytes = stamped_snapshot_bytes(snapshot, next)?;
        write_atomic_hooked(&directory, SNAPSHOT_REVISION_FILE, next.to_string().as_bytes(), &|| false, &|| false)?;
        #[cfg(test)]
        let (before_rename, after_rename) = (
            || {
                self.fail_snapshot_before_rename
                    .swap(false, std::sync::atomic::Ordering::SeqCst)
            },
            || {
                self.fail_snapshot_after_rename
                    .swap(false, std::sync::atomic::Ordering::SeqCst)
            },
        );
        #[cfg(not(test))]
        let (before_rename, after_rename) = (|| false, || false);
        write_atomic_hooked(&directory, SNAPSHOT_FILE, &bytes, &before_rename, &after_rename)
    }

    /// Removes the single host-owned snapshot, bumping the persisted revision
    /// counter first whenever an entry exists; a missing file in an existing
    /// companion directory still syncs it so a retry is durable.
    pub(super) fn clear_applied_snapshot(&self) -> Result<(), &'static str> {
        self.clear_snapshot(false)
    }

    /// Strict clear removes the snapshot even when the auxiliary counter cannot
    /// be bumped, returning `E_UNCERTAIN` after the removal; best-effort mode
    /// (safe-mode open and purge only) stays silent. The counter is never
    /// repaired: Apply wrote it first, so it is always >= any applied revision
    /// (a later Apply cannot reuse a revision), while a corrupt counter keeps
    /// blocking Apply and the effective-revision getter with `E_STORAGE`.
    pub(super) fn clear_applied_snapshot_best_effort(&self) -> Result<(), &'static str> {
        self.clear_snapshot(true)
    }

    fn clear_snapshot(&self, ignore_counter_error: bool) -> Result<(), &'static str> {
        #[cfg(unix)]
        {
            self.clear_snapshot_unix(ignore_counter_error)
        }
        #[cfg(not(unix))]
        {
            self.clear_snapshot_path(ignore_counter_error)
        }
    }

    fn clear_sync_precheck(&self) -> Result<(), &'static str> {
        #[cfg(test)]
        {
            self.snapshot_clear_syncs.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            if self.fail_snapshot_clear_sync.swap(false, std::sync::atomic::Ordering::SeqCst) { return Err(STORAGE); }
        }
        Ok(())
    }

    #[cfg(unix)]
    fn clear_snapshot_unix(&self, ignore_counter_error: bool) -> Result<(), &'static str> {
        let Some(directory) = self.open_companion_dir()? else {
            return Ok(());
        };
        let mut bump_failed = false;
        match openat_nofollow(&directory, SNAPSHOT_FILE, libc::O_RDONLY | libc::O_NONBLOCK) {
            Ok(file) => {
                if !file.metadata().map_err(|_| STORAGE)?.is_file() { return Err(STORAGE); }
                drop(file);
                let bumped = (|| -> Result<(), &'static str> {
                    let current = match self.load_applied_snapshot() { AppliedSnapshotState::Valid(snapshot) => snapshot.applied_revision, _ => 0 };
                    let next = read_revision_counter_at(&directory)?.unwrap_or(0).max(current).checked_add(1).ok_or(STORAGE)?;
                    write_atomic_at_hooked(&directory, SNAPSHOT_REVISION_FILE, next.to_string().as_bytes(), &|| false, &|| false)
                })();
                bump_failed = !ignore_counter_error && bumped.is_err();
                match unlink_at(&directory, SNAPSHOT_FILE) {
                    Ok(()) => {}
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                    Err(_) => return Err(STORAGE),
                }
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(_) => return Err(STORAGE),
        }
        self.clear_sync_precheck()?;
        directory.sync_all().map_err(|_| STORAGE)?;
        if bump_failed { Err("E_UNCERTAIN") } else { Ok(()) }
    }

    #[cfg(not(unix))]
    fn clear_snapshot_path(&self, ignore_counter_error: bool) -> Result<(), &'static str> {
        let directory = self.root.join(SNAPSHOT_DIR);
        if !private_dir_exists(&directory)? {
            return Ok(());
        }
        let path = directory.join(SNAPSHOT_FILE);
        let mut bump_failed = false;
        match fs::symlink_metadata(&path) {
            Ok(metadata) if metadata.is_file() => {
                let bumped = (|| -> Result<(), &'static str> {
                    let current = match self.load_applied_snapshot() { AppliedSnapshotState::Valid(snapshot) => snapshot.applied_revision, _ => 0 };
                    let next = read_revision_counter_path(&directory)?.unwrap_or(0).max(current).checked_add(1).ok_or(STORAGE)?;
                    write_atomic_hooked(&directory, SNAPSHOT_REVISION_FILE, next.to_string().as_bytes(), &|| false, &|| false)
                })();
                bump_failed = !ignore_counter_error && bumped.is_err();
                if let Err(error) = fs::remove_file(&path) {
                    if error.kind() != io::ErrorKind::NotFound { return Err(STORAGE); }
                }
            }
            Ok(_) => return Err(STORAGE),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(_) => return Err(STORAGE),
        }
        self.clear_sync_precheck()?;
        sync_dir(&directory).map_err(|_| STORAGE)?;
        if bump_failed { Err("E_UNCERTAIN") } else { Ok(()) }
    }

    /// Opens the host-owned companion directory from the verified private
    /// root descriptor with the same `O_NOFOLLOW`/0700/owner rule as records.
    #[cfg(unix)]
    fn open_companion_dir(&self) -> Result<Option<File>, &'static str> {
        use std::os::unix::fs::MetadataExt;
        let Some(root) = self.open_records_root()? else {
            return Ok(None);
        };
        let directory = match openat_nofollow(&root, SNAPSHOT_DIR, libc::O_RDONLY | libc::O_DIRECTORY) {
            Ok(directory) => directory,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(STORAGE),
        };
        let metadata = directory.metadata().map_err(|_| STORAGE)?;
        // SAFETY: `geteuid` takes no arguments and has no failure mode.
        let owner = unsafe { libc::geteuid() };
        if !metadata.is_dir() || metadata.mode() & 0o777 != 0o700 || metadata.uid() != owner {
            return Err(STORAGE);
        }
        Ok(Some(directory))
    }
}

fn stamped_snapshot_bytes(snapshot: &AppliedSnapshot, applied_revision: u64) -> Result<Vec<u8>, &'static str> {
    let mut stamped = snapshot.clone();
    stamped.applied_revision = applied_revision;
    companion::serialize(&stamped)
}

#[cfg(unix)]
fn read_revision_counter_at(directory: &File) -> Result<Option<u64>, &'static str> {
    let file = match openat_nofollow(directory, SNAPSHOT_REVISION_FILE, libc::O_RDONLY | libc::O_NONBLOCK) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(STORAGE),
    };
    let metadata = file.metadata().map_err(|_| STORAGE)?;
    if !metadata.is_file() || metadata.len() > MAX_REVISION_BYTES as u64 {
        return Err(STORAGE);
    }
    let mut bytes = Vec::new();
    file.take(MAX_REVISION_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| STORAGE)?;
    parse_revision_counter(&bytes).map(Some)
}

#[cfg(not(unix))]
fn read_revision_counter_path(directory: &Path) -> Result<Option<u64>, &'static str> {
    let path = directory.join(SNAPSHOT_REVISION_FILE);
    match fs::symlink_metadata(&path) {
        Ok(metadata) if metadata.is_file() && metadata.len() <= MAX_REVISION_BYTES as u64 => {}
        Ok(_) => return Err(STORAGE),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(STORAGE),
    }
    let file = private_read().open(&path).map_err(|_| STORAGE)?;
    let mut bytes = Vec::new();
    file.take(MAX_REVISION_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| STORAGE)?;
    parse_revision_counter(&bytes).map(Some)
}

fn parse_revision_counter(bytes: &[u8]) -> Result<u64, &'static str> {
    if bytes.is_empty()
        || bytes.len() > MAX_REVISION_BYTES
        || (bytes.len() > 1 && bytes[0] == b'0')
        || !bytes.iter().all(|byte| byte.is_ascii_digit())
    {
        return Err(STORAGE);
    }
    std::str::from_utf8(bytes)
        .map_err(|_| STORAGE)?
        .parse::<u64>()
        .map_err(|_| STORAGE)
}

fn read_snapshot(file: File) -> AppliedSnapshotState {
    match file.metadata() {
        Ok(metadata) if metadata.is_file() => {
            if metadata.len() > companion::MAX_BYTES as u64 {
                return AppliedSnapshotState::Oversized;
            }
        }
        _ => return AppliedSnapshotState::Unreadable,
    }
    let mut bytes = Vec::new();
    if file
        .take(companion::MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .is_err()
    {
        return AppliedSnapshotState::Unreadable;
    }
    classify_snapshot(&bytes)
}

fn classify_snapshot(bytes: &[u8]) -> AppliedSnapshotState {
    if bytes.len() > companion::MAX_BYTES {
        return AppliedSnapshotState::Oversized;
    }
    if bytes.is_empty() {
        return AppliedSnapshotState::Empty;
    }
    match companion::parse(bytes) {
        Ok(snapshot) => AppliedSnapshotState::Valid(snapshot),
        Err("E_SNAPSHOT_LIMIT") => AppliedSnapshotState::Oversized,
        Err("E_SNAPSHOT_JSON") => AppliedSnapshotState::Corrupt,
        Err("E_SNAPSHOT_SCHEMA") if companion::has_unknown_key(bytes) => {
            AppliedSnapshotState::UnknownKey
        }
        Err(_) => AppliedSnapshotState::InvalidSchema,
    }
}

/// Opens one validated single-component record document relative to the pinned
/// screens directory descriptor, never by a path that can be swapped. The
/// opened descriptor itself decides type and size bounds before parsing.
#[cfg(unix)]
fn read_records_document(
    directory: &File,
    screen: &str,
    max_records: u32,
) -> Result<RecordsLoad, &'static str> {
    if !super::screen::valid_identifier(screen) {
        return Err(STORAGE);
    }
    let name = format!("{screen}.json");
    let file = match openat_nofollow(directory, &name, libc::O_RDONLY | libc::O_NONBLOCK) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Ok(RecordsLoad::Missing)
        }
        Err(error)
            if error.raw_os_error() == Some(libc::ELOOP)
                || error.raw_os_error() == Some(libc::ENXIO) =>
        {
            return Ok(RecordsLoad::Incompatible("E_RECORD_PATH"))
        }
        Err(_) => return Err(STORAGE),
    };
    let metadata = file.metadata().map_err(|_| STORAGE)?;
    if !metadata.is_file() {
        return Ok(RecordsLoad::Incompatible("E_RECORD_PATH"));
    }
    // Bound the read before parsing: an oversized regular file gets the same
    // verdict the parser gives, without being read in full.
    if metadata.len() > records::MAX_BYTES as u64 {
        return Ok(RecordsLoad::Incompatible("E_RECORD_LIMIT"));
    }
    let mut bytes = Vec::new();
    file.take(records::MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| STORAGE)?;
    Ok(match records::parse(&bytes, max_records) {
        Ok(document) => RecordsLoad::Loaded(document),
        Err(reason) => RecordsLoad::Incompatible(reason),
    })
}

/// `openat(2)` with `O_NOFOLLOW` and `O_CLOEXEC`, so a replaced component
/// cannot redirect the final open to another directory or file.
#[cfg(unix)]
fn openat_nofollow(directory: &File, name: &str, flags: libc::c_int) -> io::Result<File> {
    use std::{
        ffi::CString,
        os::fd::{AsRawFd, FromRawFd},
    };

    let name = CString::new(name).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?;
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
        return Err(io::Error::last_os_error());
    }
    // SAFETY: `openat` returned a new owned descriptor.
    Ok(unsafe { File::from_raw_fd(fd) })
}

/// Removes this call's own staging entry relative to the pinned directory.
#[cfg(unix)]
struct StagingAt<'a> {
    directory: &'a File,
    name: String,
}

#[cfg(unix)]
impl Drop for StagingAt<'_> {
    fn drop(&mut self) {
        let _ = unlink_at(self.directory, &self.name);
    }
}

/// Creates one private staging file relative to the pinned directory.
#[cfg(unix)]
fn create_at(directory: &File, name: &str, mode: u32) -> io::Result<File> {
    let name = CString::new(name).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?;
    // SAFETY: the directory descriptor is live for the call and `name` is a
    // NUL-terminated string that outlives it; O_CREAT's mode is supplied.
    let fd = unsafe {
        libc::openat(
            directory.as_raw_fd(),
            name.as_ptr(),
            libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC,
            mode as libc::c_uint,
        )
    };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: `openat` returned a new owned descriptor.
    Ok(unsafe { File::from_raw_fd(fd) })
}

/// Turns a zero/non-zero syscall result into `io::Result`.
#[cfg(unix)]
fn status_result(status: libc::c_int) -> io::Result<()> {
    if status == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

/// `mkdirat(2)` with the exact private mode under the verified parent.
#[cfg(unix)]
fn mkdir_at(directory: &File, name: &str) -> io::Result<()> {
    let name = CString::new(name).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?;
    // SAFETY: the directory descriptor is live and `name` is NUL-terminated.
    status_result(unsafe { libc::mkdirat(directory.as_raw_fd(), name.as_ptr(), 0o700) })
}

/// `renameat(2)` inside the pinned directory; replaces one entry atomically.
#[cfg(unix)]
fn rename_at(directory: &File, from: &str, to: &str) -> io::Result<()> {
    let from = CString::new(from).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?;
    let to = CString::new(to).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?;
    // SAFETY: both strings are NUL-terminated and the directory descriptor is live.
    status_result(unsafe {
        libc::renameat(
            directory.as_raw_fd(),
            from.as_ptr(),
            directory.as_raw_fd(),
            to.as_ptr(),
        )
    })
}

/// `unlinkat(2)` for one entry relative to the pinned directory.
#[cfg(unix)]
fn unlink_at(directory: &File, name: &str) -> io::Result<()> {
    let name = CString::new(name).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?;
    // SAFETY: the directory descriptor is live and `name` is NUL-terminated.
    status_result(unsafe { libc::unlinkat(directory.as_raw_fd(), name.as_ptr(), 0) })
}

/// One existing private directory, refused exactly like the save path refuses
/// it: a symlink, a non-directory, a wrong mode or a wrong owner is `E_STORAGE`.
/// An absent directory is reported as absent, so a load never creates one.
fn private_dir_exists(path: &Path) -> Result<bool, &'static str> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(_) => return Err(STORAGE),
    };
    if !metadata.is_dir() {
        return Err(STORAGE);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        if metadata.permissions().mode() & 0o777 != 0o700
            || metadata.uid() != unsafe { libc::geteuid() }
        {
            return Err(STORAGE);
        }
    }
    Ok(true)
}

fn private_real_dir(path: &Path) -> Result<(), &'static str> {
    private_dir_exists(path)?.then_some(()).ok_or(STORAGE)
}

/// Atomic, private delivery: exclusive temp inside the validated directory,
/// fsync before rename and a directory sync afterwards.
fn write_launch_atomic(directory: &Path, bytes: &[u8]) -> Result<(), &'static str> {
    const NAME: &str = "launch-settings.json";
    let pending = directory.join(format!("{NAME}.pending"));
    if fs::symlink_metadata(&pending).is_ok() {
        fs::rename(&pending, directory.join(format!("{NAME}.interrupted")))
            .map_err(|_| STORAGE)?;
    }
    let mut file = private_write()
        .create_new(true)
        .open(&pending)
        .map_err(|_| STORAGE)?;
    let _staging = Staging(&pending);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(fs::Permissions::from_mode(0o600))
            .map_err(|_| STORAGE)?;
    }
    file.write_all(bytes)
        .and_then(|_| file.sync_all())
        .map_err(|_| STORAGE)?;
    drop(file);
    sync_dir(directory).map_err(|_| STORAGE)?;
    fs::rename(&pending, directory.join(NAME)).map_err(|_| STORAGE)?;
    sync_dir(directory).map_err(|_| STORAGE)
}

fn write_atomic(directory: &Path, name: &str, bytes: &[u8]) -> Result<(), &'static str> {
    write_atomic_hooked(directory, name, bytes, &|| false, &|| false)
}

/// The one atomic publish. Each hook is asked once and fails the call: before
/// the rename the destination is untouched and the staging file is removed;
/// after the rename the destination already holds the new bytes.
fn write_atomic_hooked(
    directory: &Path,
    name: &str,
    bytes: &[u8],
    before_rename: &dyn Fn() -> bool,
    after_rename: &dyn Fn() -> bool,
) -> Result<(), &'static str> {
    let pending = directory.join(format!("{name}.pending"));
    // Uncommitted staging from an interrupted write is quarantined, never reused.
    if fs::symlink_metadata(&pending).is_ok() {
        fs::rename(&pending, directory.join(format!("{name}.interrupted"))).map_err(|_| STORAGE)?;
    }
    let mut file = private_write()
        .create_new(true)
        .open(&pending)
        .map_err(|_| STORAGE)?;
    let _staging = Staging(&pending);
    file.write_all(bytes)
        .and_then(|_| file.sync_all())
        .map_err(|_| STORAGE)?;
    drop(file);
    sync_dir(directory).map_err(|_| STORAGE)?;
    if before_rename() {
        // Nothing was published: the guard above removes this call's staging
        // file and the previous document stays readable and unchanged.
        return Err(STORAGE);
    }
    fs::rename(&pending, directory.join(name)).map_err(|_| STORAGE)?;
    if after_rename() {
        // Committed but unsynced; the new document is already visible, so the
        // caller must reload it before retrying. Only the entry is not durable.
        return Err(STORAGE);
    }
    sync_dir(directory).map_err(|_| STORAGE)
}

/// The descriptor-relative atomic publish for Unix record documents: staging,
/// rename, cleanup and sync all stay on the pinned directory descriptor.
#[cfg(unix)]
fn write_atomic_at_hooked(
    directory: &File,
    name: &str,
    bytes: &[u8],
    before_rename: &dyn Fn() -> bool,
    after_rename: &dyn Fn() -> bool,
) -> Result<(), &'static str> {
    let pending = format!("{name}.pending");
    let interrupted = format!("{name}.interrupted");
    // Uncommitted staging from an interrupted write is quarantined, never reused.
    match rename_at(directory, &pending, &interrupted) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(_) => return Err(STORAGE),
    }
    let mut file = create_at(directory, &pending, 0o600).map_err(|_| STORAGE)?;
    let _staging = StagingAt {
        directory,
        name: pending.clone(),
    };
    file.write_all(bytes)
        .and_then(|_| file.sync_all())
        .map_err(|_| STORAGE)?;
    drop(file);
    directory.sync_all().map_err(|_| STORAGE)?;
    if before_rename() {
        // Nothing was published: the guard removes this call's staging entry
        // and the previous document stays readable and unchanged.
        return Err(STORAGE);
    }
    rename_at(directory, &pending, name).map_err(|_| STORAGE)?;
    if after_rename() {
        // Committed but unsynced; the new document is already visible, so the
        // caller must reload it before retrying. Only the entry is not durable.
        return Err(STORAGE);
    }
    directory.sync_all().map_err(|_| STORAGE)
}

#[cfg(not(unix))]
fn private_read() -> OpenOptions {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    options
}

fn private_write() -> OpenOptions {
    let mut options = OpenOptions::new();
    options.write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    options
}

#[cfg(test)]
thread_local! {
    static DIR_SYNCS: std::cell::RefCell<Option<Vec<PathBuf>>> = const { std::cell::RefCell::new(None) };
}

fn sync_dir(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    File::open(path)?.sync_all()?;
    #[cfg(not(unix))]
    let _ = path;
    #[cfg(test)]
    DIR_SYNCS.with_borrow_mut(|log| {
        if let Some(log) = log {
            log.push(path.to_owned());
        }
    });
    Ok(())
}

/// How long a test reopen tolerates `E_BUSY` caused by a forked child.
///
/// `registry.lock` is locked with `flock` and opened close-on-exec. The process
/// launcher forks for every worker start, and the child keeps the inherited
/// duplicate descriptor, and with it the lock, until it reaches `exec`; tests
/// run concurrently in one binary, so a reopen right after an explicit drop of
/// the previous holder can be refused for as long as an unrelated child needs
/// to exec. The measured pre-exec window on a loaded machine reached ~5 s
/// (5.03 s observed), so this deadline doubles it to keep a margin instead of
/// matching the observation. Only a reopen after an explicit drop uses this
/// tolerance, and production never reopens the store: `lib.rs` opens it once
/// per process and keeps that handle, so no production call site needs it.
#[cfg(test)]
pub(in crate::mod_host) const REOPEN_BUSY_DEADLINE: std::time::Duration =
    std::time::Duration::from_secs(10);

/// Poll interval of a busy reopen: short enough to resume right after the child
/// execs, long enough not to spin.
#[cfg(test)]
const REOPEN_BUSY_POLL: std::time::Duration = std::time::Duration::from_millis(20);

/// Reopens a store or host at `root`, retrying only `E_BUSY` until `deadline`
/// expires. Any other error is a real reopen failure and panics immediately.
/// On the deadline the panic names the cause and lists the processes that hold
/// the lock file, so a genuine holder cannot be hidden by the tolerance (see
/// `REOPEN_BUSY_DEADLINE` for who legitimately holds the lock).
#[cfg(test)]
pub(in crate::mod_host) fn retry_reopen_while_busy<T>(
    root: &Path,
    deadline: std::time::Duration,
    mut reopen: impl FnMut() -> Result<T, &'static str>,
) -> T {
    let until = std::time::Instant::now() + deadline;
    loop {
        match reopen() {
            Ok(value) => return value,
            Err("E_BUSY") => {}
            Err(error) => panic!("reopen failed: {error}"),
        }
        let left = until.saturating_duration_since(std::time::Instant::now());
        if left.is_zero() {
            panic!("{}", busy_reopen_report(root, deadline));
        }
        std::thread::sleep(REOPEN_BUSY_POLL.min(left));
    }
}

/// Panic text for a reopen that stayed `E_BUSY` past its deadline.
#[cfg(test)]
fn busy_reopen_report(root: &Path, deadline: std::time::Duration) -> String {
    let lock = root.join("registry.lock");
    let head = format!(
        "reopen of {} stayed E_BUSY for {deadline:?}: a child forked by the process launcher in a concurrently running test may still hold the close-on-exec duplicate of {} until it execs",
        root.display(),
        lock.display()
    );
    #[cfg(target_os = "linux")]
    {
        let mut holders = lock_holders(&lock);
        holders.sort_by_key(|(pid, _)| *pid);
        let listed: Vec<_> = holders.into_iter().map(|(_, text)| text).collect();
        if listed.is_empty() {
            return format!(
                "{head}; no process currently holds the lock file (it may have been released between attempts)"
            );
        }
        format!(
            "{head}; current holders of the lock file: {} — a holder that is not a freshly forked child is a real owner",
            listed.join("; ")
        )
    }
    #[cfg(not(target_os = "linux"))]
    {
        format!("{head}; this build cannot enumerate the holders of the lock file")
    }
}

/// Every process whose descriptors include the lock file, described well enough
/// to tell a forked child (same test binary, direct child of this process) from
/// a real owner.
#[cfg(all(test, target_os = "linux"))]
fn lock_holders(lock: &Path) -> Vec<(u32, String)> {
    let me = std::process::id();
    let current_exe = std::env::current_exe().ok();
    let mut holders = Vec::new();
    let Ok(entries) = fs::read_dir("/proc") else {
        return holders;
    };
    for entry in entries.flatten() {
        let Some(pid) = entry
            .file_name()
            .to_str()
            .and_then(|name| name.parse::<u32>().ok())
        else {
            continue;
        };
        let Ok(fds) = fs::read_dir(entry.path().join("fd")) else {
            continue;
        };
        let holds = fds
            .flatten()
            .any(|fd| fs::read_link(fd.path()).is_ok_and(|target| target.as_path() == lock));
        if !holds {
            continue;
        }
        let parent = process_parent(pid);
        let exe = match (&current_exe, fs::read_link(format!("/proc/{pid}/exe"))) {
            (Some(current), Ok(exe)) if *current == exe => "same test binary",
            (_, Ok(_)) => "different executable",
            (_, Err(_)) => "executable unreadable",
        };
        holders.push((
            pid,
            format!(
                "pid {pid} (ppid {}, {exe}, {}, {})",
                parent.map_or_else(|| "unknown".to_owned(), |parent| parent.to_string()),
                if parent == Some(me) {
                    "direct child of this process"
                } else {
                    "not a child of this process"
                },
                if pid == me {
                    "this process"
                } else {
                    "another process"
                },
            ),
        ));
    }
    holders
}

/// `PPid` from `/proc/<pid>/status`; splitting `/proc/<pid>/stat` is unsafe
/// because the command name may contain spaces and parentheses.
#[cfg(all(test, target_os = "linux"))]
fn process_parent(pid: u32) -> Option<u32> {
    let status = fs::read_to_string(format!("/proc/{pid}/status")).ok()?;
    status
        .lines()
        .find_map(|line| line.strip_prefix("PPid:"))
        .and_then(|value| value.trim().parse().ok())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mod_host::{
        companion::{RoleValue, SnapshotOwner, SnapshotSource},
        manifest::CompanionRole,
        trust::ApprovalKind,
    };
    use serde_json::{json, Value};

    fn names(path: &Path) -> Vec<String> {
        let mut values: Vec<_> = fs::read_dir(path)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        values.sort();
        values
    }

    /// Reopens the store whose previous holder this test just dropped. Every
    /// reopen after an explicit drop goes through this helper; the by-design
    /// `E_BUSY` assertion keeps calling `Store::open` directly while the first
    /// store is still alive.
    fn reopen(root: &Path) -> Store {
        retry_reopen_while_busy(root, REOPEN_BUSY_DEADLINE, || Store::open(root))
    }

    /// Creates one directory with the 0700 mode the record paths require.
    fn private_dir(path: &Path) {
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(path).unwrap();
    }

    fn applied_snapshot() -> AppliedSnapshot {
        AppliedSnapshot {
            schema: companion::SCHEMA_VERSION,
            owner: SnapshotOwner {
                id: "profile.screens".into(),
                digest: "a".repeat(64),
                capabilities: vec!["ui.screens".into(), "companion.profile".into()],
                provenance: ApprovalKind::CuratedPin,
            },
            source: SnapshotSource {
                screen: "list".into(),
                record: "r3".into(),
                revision: 7,
            },
            applied_revision: 1,
            roles: BTreeMap::from([
                (CompanionRole::Name, Some(RoleValue::Scalar("Aki".into()))),
                (CompanionRole::Personality, None),
                (CompanionRole::Voice, Some(RoleValue::Scalar("voice-1".into()))),
                (CompanionRole::Avatar, Some(RoleValue::Scalar("default-vita".into()))),
                (CompanionRole::AnimationsIdle, Some(RoleValue::IdSet(vec!["idle-1".into()]))),
                (CompanionRole::AnimationsGesture, Some(RoleValue::IdSet(vec![]))),
            ]),
        }
    }

    fn seed_snapshot(root: &Path, bytes: &[u8]) {
        let directory = root.join("companion");
        if !directory.exists() {
            private_dir(&directory);
        }
        let path = directory.join("snapshot.json");
        fs::write(&path, bytes).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(path, fs::Permissions::from_mode(0o600)).unwrap();
        }
    }

    fn snapshot_revision(store: &Store) -> u64 {
        match store.load_applied_snapshot() {
            AppliedSnapshotState::Valid(snapshot) => snapshot.applied_revision,
            other => panic!("expected valid snapshot: {other:?}"),
        }
    }

    #[test]
    fn applied_snapshot_read_round_trips_provenance_and_typed_values() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        let original = applied_snapshot();
        seed_snapshot(&root, &companion::serialize(&original).unwrap());
        let AppliedSnapshotState::Valid(loaded) = store.load_applied_snapshot() else {
            panic!("expected a valid snapshot");
        };
        assert_eq!(loaded, original);
        assert_eq!(loaded.owner.provenance, ApprovalKind::CuratedPin);
        assert_eq!(loaded.roles.get(&CompanionRole::Personality), Some(&None));
        assert_eq!(loaded.roles.get(&CompanionRole::Poses), None);
        assert_eq!(
            loaded.roles.get(&CompanionRole::AnimationsIdle),
            Some(&Some(RoleValue::IdSet(vec!["idle-1".into()])))
        );
        assert!(!root.join("data").exists());
    }

    #[test]
    fn applied_snapshot_read_reports_each_explicit_state_never_partial() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        assert_eq!(store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert!(!root.join("companion").exists());
        let snapshot = applied_snapshot();
        let valid = companion::serialize(&snapshot).unwrap();
        let text = std::str::from_utf8(&valid).unwrap();
        seed_snapshot(&root, b"");
        assert_eq!(store.load_applied_snapshot(), AppliedSnapshotState::Empty);
        seed_snapshot(&root, b"{not json");
        assert_eq!(store.load_applied_snapshot(), AppliedSnapshotState::Corrupt);
        seed_snapshot(&root, b"   ");
        assert_eq!(store.load_applied_snapshot(), AppliedSnapshotState::Corrupt);
        seed_snapshot(&root, &vec![b' '; companion::MAX_BYTES + 1]);
        assert_eq!(store.load_applied_snapshot(), AppliedSnapshotState::Oversized);
        for (from, to, state) in [
            ("\"schema\":1", "\"schema\":1,\"path\":\"/tmp/x\"", AppliedSnapshotState::UnknownKey),
            ("\"name\":\"Aki\"", "\"name\":\"Aki\",\"extra\":true", AppliedSnapshotState::UnknownKey),
            ("\"schema\":1", "\"schema\":2", AppliedSnapshotState::InvalidSchema),
            ("\"revision\":7", "\"revision\":0", AppliedSnapshotState::InvalidSchema),
        ] {
            seed_snapshot(&root, text.replacen(from, to, 1).as_bytes());
            assert_eq!(store.load_applied_snapshot(), state);
        }
        seed_snapshot(&root, &valid);
        assert_eq!(store.load_applied_snapshot(), AppliedSnapshotState::Valid(snapshot));
    }

    #[test]
    #[cfg(unix)]
    fn applied_snapshot_read_is_private_and_refuses_symlinks() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        let bytes = companion::serialize(&applied_snapshot()).unwrap();
        seed_snapshot(&root, &bytes);
        let companion = root.join("companion");
        let path = companion.join("snapshot.json");
        let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&companion), 0o700);
        assert_eq!(mode(&path), 0o600);
        assert!(matches!(
            store.load_applied_snapshot(),
            AppliedSnapshotState::Valid(_)
        ));
        fs::set_permissions(&companion, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(store.load_applied_snapshot(), AppliedSnapshotState::Unreadable);
        fs::set_permissions(&companion, fs::Permissions::from_mode(0o700)).unwrap();
        let outside = dir.path().join("outside.json");
        fs::write(&outside, &bytes).unwrap();
        fs::remove_file(&path).unwrap();
        symlink(&outside, &path).unwrap();
        assert_eq!(store.load_applied_snapshot(), AppliedSnapshotState::Unreadable);
        assert_eq!(fs::read(&outside).unwrap(), bytes);
        let elsewhere = dir.path().join("elsewhere");
        private_dir(&elsewhere);
        fs::write(elsewhere.join("snapshot.json"), &bytes).unwrap();
        fs::remove_file(&path).unwrap();
        fs::remove_dir(&companion).unwrap();
        symlink(&elsewhere, &companion).unwrap();
        assert_eq!(store.load_applied_snapshot(), AppliedSnapshotState::Unreadable);
        assert_eq!(names(&elsewhere), ["snapshot.json"]);
        assert_eq!(fs::read(elsewhere.join("snapshot.json")).unwrap(), bytes);
    }

    #[test]
    fn applied_snapshot_read_does_not_read_or_change_mod_records_or_data() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        let doc = document(0, &["r1"], Some("r1"));
        assert_eq!(store.save_records("profile.screens", "list", 2, 0, &doc), Ok(1));
        let settings = BTreeMap::from([("volume".into(), json!(3))]);
        store.write_settings("profile.screens", &settings).unwrap();
        let module = root.join("data/profile.screens");
        let screens = module.join("screens");
        let record_path = screens.join("list.json");
        let settings_path = module.join("settings.json");
        let record_bytes = fs::read(&record_path).unwrap();
        let settings_bytes = fs::read(&settings_path).unwrap();
        let data_names = names(&module);
        let screens_names = names(&screens);
        let record = loaded(&store, "profile.screens", "list", 2);
        let snapshot = applied_snapshot();
        seed_snapshot(&root, &companion::serialize(&snapshot).unwrap());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&module, fs::Permissions::from_mode(0o000)).unwrap();
        }
        assert_eq!(store.load_applied_snapshot(), AppliedSnapshotState::Valid(snapshot));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&module, fs::Permissions::from_mode(0o700)).unwrap();
        }
        assert_eq!(fs::read(&record_path).unwrap(), record_bytes);
        assert_eq!(fs::read(&settings_path).unwrap(), settings_bytes);
        assert_eq!(names(&module), data_names);
        assert_eq!(names(&screens), screens_names);
        assert_eq!(loaded(&store, "profile.screens", "list", 2), record);
        assert!(!module.join("snapshot.json").exists());
        assert!(!root.join("data/companion").exists());
    }

    #[test]
    fn applied_snapshot_write_round_trips_overwrites_and_keeps_unset_distinct() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        assert_eq!(store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        let original = applied_snapshot();
        assert_eq!(store.write_applied_snapshot(&original), Ok(()));
        let path = root.join("companion/snapshot.json");
        assert_eq!(fs::read(&path).unwrap(), companion::serialize(&original).unwrap());
        assert_eq!(
            store.load_applied_snapshot(),
            AppliedSnapshotState::Valid(original.clone())
        );
        let AppliedSnapshotState::Valid(loaded) = store.load_applied_snapshot() else {
            panic!("expected a valid snapshot");
        };
        assert_eq!(loaded.owner.provenance, ApprovalKind::CuratedPin);
        assert_eq!(loaded.roles.get(&CompanionRole::Personality), Some(&None));
        assert_eq!(loaded.roles.get(&CompanionRole::Poses), None);
        assert_eq!(
            loaded.roles.get(&CompanionRole::AnimationsIdle),
            Some(&Some(RoleValue::IdSet(vec!["idle-1".into()])))
        );
        assert_eq!(names(&root.join("companion")), ["revision", "snapshot.json"]);

        let mut replacement = original.clone();
        replacement.owner.provenance = ApprovalKind::LocalApproval;
        replacement.source.revision = 8;
        replacement
            .roles
            .insert(CompanionRole::Name, Some(RoleValue::Scalar("Yuki".into())));
        replacement.roles.insert(CompanionRole::Voice, None);
        replacement.applied_revision = 2;
        assert_eq!(store.write_applied_snapshot(&replacement), Ok(()));
        assert_eq!(
            fs::read(&path).unwrap(),
            companion::serialize(&replacement).unwrap()
        );
        assert_eq!(
            store.load_applied_snapshot(),
            AppliedSnapshotState::Valid(replacement)
        );
        assert_eq!(names(&root.join("companion")), ["revision", "snapshot.json"]);
        assert!(!root.join("data").exists());
    }

    #[test]
    fn applied_snapshot_failed_writes_keep_previous_bytes_or_absence() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        let companion = root.join("companion");
        let path = companion.join("snapshot.json");

        store.fail_snapshot_before_rename();
        let mut first = applied_snapshot();
        assert_eq!(store.write_applied_snapshot(&first), Err(STORAGE));
        assert_eq!(store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert_eq!(names(&companion), ["revision"]);
        assert_eq!(fs::read(companion.join("revision")).unwrap(), b"1");

        assert_eq!(store.write_applied_snapshot(&first), Ok(()));
        first.applied_revision = 2;
        let before = fs::read(&path).unwrap();
        let mut next = first.clone();
        next.source.revision = 8;
        next.roles
            .insert(CompanionRole::Name, Some(RoleValue::Scalar("Yuki".into())));
        store.fail_snapshot_before_rename();
        assert_eq!(store.write_applied_snapshot(&next), Err(STORAGE));
        assert_eq!(fs::read(&path).unwrap(), before);
        assert_eq!(
            store.load_applied_snapshot(),
            AppliedSnapshotState::Valid(first)
        );
        assert_eq!(names(&companion), ["revision", "snapshot.json"]);
    }

    #[test]
    fn applied_snapshot_failure_after_rename_leaves_new_snapshot_visible() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        let first = applied_snapshot();
        assert_eq!(store.write_applied_snapshot(&first), Ok(()));
        let mut next = first.clone();
        next.source.revision = 8;
        next.applied_revision = 2;

        store.fail_snapshot_after_rename();
        assert_eq!(store.write_applied_snapshot(&next), Err(STORAGE));
        let companion = root.join("companion");
        assert_eq!(
            fs::read(companion.join("snapshot.json")).unwrap(),
            companion::serialize(&next).unwrap()
        );
        assert_eq!(
            store.load_applied_snapshot(),
            AppliedSnapshotState::Valid(next.clone())
        );
        assert_eq!(names(&companion), ["revision", "snapshot.json"]);
        // One-shot hook: the committed bytes are already visible, so a retry works.
        assert_eq!(store.write_applied_snapshot(&next), Ok(()));
    }

    #[test]
    fn invalid_applied_snapshot_is_rejected_without_touching_disk() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        let mut bad = applied_snapshot();
        bad.schema = companion::SCHEMA_VERSION + 1;
        let error = companion::serialize(&bad).unwrap_err();
        assert_eq!(error, "E_SNAPSHOT_SCHEMA");
        assert_eq!(store.write_applied_snapshot(&bad), Err(error));
        assert!(!root.join("companion").exists());
        assert_eq!(store.load_applied_snapshot(), AppliedSnapshotState::Absent);

        let valid = applied_snapshot();
        assert_eq!(store.write_applied_snapshot(&valid), Ok(()));
        let path = root.join("companion/snapshot.json");
        let before = fs::read(&path).unwrap();
        let mut bad_value = valid;
        bad_value
            .roles
            .insert(CompanionRole::Name, Some(RoleValue::Scalar(String::new())));
        let error = companion::serialize(&bad_value).unwrap_err();
        assert_eq!(error, "E_SNAPSHOT_VALUE");
        assert_eq!(store.write_applied_snapshot(&bad_value), Err(error));
        assert_eq!(fs::read(&path).unwrap(), before);
        assert_eq!(names(&root.join("companion")), ["revision", "snapshot.json"]);
    }

    #[test]
    fn clear_applied_snapshot_removes_and_is_idempotent() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        assert_eq!(store.clear_applied_snapshot(), Ok(()));
        assert_eq!(store.clear_applied_snapshot(), Ok(()));
        assert!(!root.join("companion").exists());

        assert_eq!(store.write_applied_snapshot(&applied_snapshot()), Ok(()));
        let companion = root.join("companion");
        assert_eq!(store.clear_applied_snapshot(), Ok(()));
        assert_eq!(store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert_eq!(names(&companion), ["revision"]);
        assert_eq!(store.clear_applied_snapshot(), Ok(()));
        assert_eq!(store.clear_applied_snapshot(), Ok(()));
        assert_eq!(names(&companion), ["revision"]);
        assert!(!root.join("data").exists());
    }

    #[test]
    #[cfg(unix)]
    fn applied_snapshot_write_and_clear_are_private_and_refuse_symlinks() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        let snapshot = applied_snapshot();
        let bytes = companion::serialize(&snapshot).unwrap();
        assert_eq!(store.write_applied_snapshot(&snapshot), Ok(()));
        let companion = root.join("companion");
        let path = companion.join("snapshot.json");
        let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&companion), 0o700);
        assert_eq!(mode(&path), 0o600);
        assert_eq!(mode(&companion.join("revision")), 0o600);

        fs::set_permissions(&companion, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(store.write_applied_snapshot(&snapshot), Err(STORAGE));
        assert_eq!(store.clear_applied_snapshot(), Err(STORAGE));
        assert_eq!(fs::read(&path).unwrap(), bytes);
        fs::set_permissions(&companion, fs::Permissions::from_mode(0o700)).unwrap();

        let outside = dir.path().join("outside.json");
        fs::write(&outside, b"outside").unwrap();
        fs::remove_file(&path).unwrap();
        symlink(&outside, &path).unwrap();
        assert_eq!(store.write_applied_snapshot(&snapshot), Err(STORAGE));
        assert_eq!(store.clear_applied_snapshot(), Err(STORAGE));
        assert_eq!(fs::read(&outside).unwrap(), b"outside");
        assert_eq!(names(&companion), ["revision", "snapshot.json"]);
        assert!(fs::symlink_metadata(&path).unwrap().file_type().is_symlink());

        fs::remove_file(&path).unwrap();
        fs::remove_file(companion.join("revision")).unwrap();
        fs::remove_dir(&companion).unwrap();
        let elsewhere = dir.path().join("elsewhere");
        private_dir(&elsewhere);
        let target = elsewhere.join("snapshot.json");
        fs::write(&target, b"outside").unwrap();
        fs::set_permissions(&target, fs::Permissions::from_mode(0o600)).unwrap();
        symlink(&elsewhere, &companion).unwrap();
        assert_eq!(store.write_applied_snapshot(&snapshot), Err(STORAGE));
        assert_eq!(store.clear_applied_snapshot(), Err(STORAGE));
        assert_eq!(names(&elsewhere), ["snapshot.json"]);
        assert_eq!(fs::read(&target).unwrap(), b"outside");
    }

    #[test]
    fn applied_snapshot_write_and_clear_do_not_touch_mod_records_or_data() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        let doc = document(0, &["r1"], Some("r1"));
        assert_eq!(store.save_records("profile.screens", "list", 2, 0, &doc), Ok(1));
        let settings = BTreeMap::from([("volume".into(), json!(3))]);
        store.write_settings("profile.screens", &settings).unwrap();
        let module = root.join("data/profile.screens");
        let screens = module.join("screens");
        let record_path = screens.join("list.json");
        let settings_path = module.join("settings.json");
        let record_bytes = fs::read(&record_path).unwrap();
        let settings_bytes = fs::read(&settings_path).unwrap();
        let data_names = names(&module);
        let screens_names = names(&screens);
        let record = loaded(&store, "profile.screens", "list", 2);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&module, fs::Permissions::from_mode(0o000)).unwrap();
        }
        let snapshot = applied_snapshot();
        assert_eq!(store.write_applied_snapshot(&snapshot), Ok(()));
        assert_eq!(store.clear_applied_snapshot(), Ok(()));
        assert_eq!(store.write_applied_snapshot(&snapshot), Ok(()));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&module, fs::Permissions::from_mode(0o700)).unwrap();
        }
        assert_eq!(fs::read(&record_path).unwrap(), record_bytes);
        assert_eq!(fs::read(&settings_path).unwrap(), settings_bytes);
        assert_eq!(names(&module), data_names);
        assert_eq!(names(&screens), screens_names);
        assert_eq!(loaded(&store, "profile.screens", "list", 2), record);
        assert!(!module.join("snapshot.json").exists());
        assert!(!root.join("data/companion").exists());
    }

    #[test]
    fn applied_snapshot_revision_is_monotonic_across_clear_updates_and_reopen() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        let original = applied_snapshot();
        assert_eq!(store.write_applied_snapshot(&original), Ok(()));
        assert_eq!(snapshot_revision(&store), 1);
        let mut updated = original.clone();
        updated.source.revision = 8;
        assert_eq!(store.write_applied_snapshot(&updated), Ok(()));
        assert_eq!(snapshot_revision(&store), 2);
        assert_eq!(store.clear_applied_snapshot(), Ok(()));
        assert_eq!(fs::read(root.join("companion/revision")).unwrap(), b"3");
        drop(store);
        let store = reopen(&root);
        assert_eq!(store.write_applied_snapshot(&original), Ok(()));
        assert_eq!(snapshot_revision(&store), 4);
        assert_eq!(fs::read(root.join("companion/revision")).unwrap(), b"4");
    }

    #[test]
    fn legacy_snapshot_without_applied_revision_loads_as_zero_and_next_write_publishes_one() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        let mut document = serde_json::to_value(applied_snapshot()).unwrap();
        document.as_object_mut().unwrap().remove("appliedRevision");
        seed_snapshot(&root, &serde_json::to_vec(&document).unwrap());
        let AppliedSnapshotState::Valid(legacy) = store.load_applied_snapshot() else { panic!() };
        assert_eq!(legacy.applied_revision, 0);
        assert_eq!(store.write_applied_snapshot(&legacy), Ok(()));
        assert_eq!(snapshot_revision(&store), 1);
        assert_eq!(fs::read(root.join("companion/revision")).unwrap(), b"1");
    }

    #[test]
    #[cfg(unix)]
    fn applied_snapshot_refuses_untrusted_revision_counter_without_writing() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        let snapshot = applied_snapshot();
        assert_eq!(store.write_applied_snapshot(&snapshot), Ok(()));
        let companion = root.join("companion");
        let snapshot_path = companion.join("snapshot.json");
        let counter_path = companion.join("revision");
        let snapshot_before = fs::read(&snapshot_path).unwrap();
        let mut next = snapshot.clone();
        next.source.revision = 8;
        let oversized = vec![b'9'; 33];
        for bad in [b"".as_slice(), b"abc", b"-1", b" 1", b"1\n", b"01", oversized.as_slice(), b"99999999999999999999"] {
            fs::write(&counter_path, bad).unwrap();
            assert_eq!(store.write_applied_snapshot(&next), Err(STORAGE), "{bad:?}");
            assert_eq!(fs::read(&snapshot_path).unwrap(), snapshot_before);
            assert_eq!(fs::read(&counter_path).unwrap(), bad);
        }
        assert_eq!(store.clear_applied_snapshot(), Err("E_UNCERTAIN"));
        assert_eq!(store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert!(!snapshot_path.exists());
        assert_eq!(fs::read(&counter_path).unwrap(), b"99999999999999999999");
        seed_snapshot(&root, &companion::serialize(&snapshot).unwrap());
        let outside = dir.path().join("outside");
        fs::write(&outside, b"2").unwrap();
        fs::remove_file(&counter_path).unwrap();
        symlink(&outside, &counter_path).unwrap();
        assert_eq!(store.write_applied_snapshot(&next), Err(STORAGE));
        assert_eq!(fs::read(&outside).unwrap(), b"2");
        assert_eq!(fs::read(&snapshot_path).unwrap(), snapshot_before);
        fs::remove_file(&counter_path).unwrap();
        fs::create_dir(&counter_path).unwrap();
        assert_eq!(store.write_applied_snapshot(&next), Err(STORAGE));
        assert_eq!(fs::read(&snapshot_path).unwrap(), snapshot_before);
        assert_eq!(fs::read_dir(&counter_path).unwrap().count(), 0);
        fs::remove_dir(&counter_path).unwrap();
        let max = u64::MAX.to_string();
        fs::write(&counter_path, &max).unwrap();
        assert_eq!(store.write_applied_snapshot(&next), Err(STORAGE));
        assert_eq!(fs::read(&counter_path).unwrap(), max.as_bytes());
        assert_eq!(fs::read(&snapshot_path).unwrap(), snapshot_before);
    }

    #[test]
    fn process_placement_publishes_only_verified_files_and_never_overwrites_a_version() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        let worker_path = dir.path().join("worker");
        fs::write(&worker_path, b"fixture worker").unwrap();
        fs::set_permissions(&worker_path, fs::Permissions::from_mode(0o700)).unwrap();
        let entry = import::ProcessEntry {
            relative: "bin/worker".into(),
            digest: import::sha256(b"fixture worker"),
            size: b"fixture worker".len() as u64,
            file: std::fs::File::open(&worker_path).unwrap(),
        };
        let bytes = br#"{"fixture":true}"#;
        let place = |bytes: &[u8]| {
            store.place_process_package("fixture.worker", "1.0.0", bytes, &entry)
        };
        place(bytes).unwrap();
        let package = root.join("packages/fixture.worker/1.0.0");
        let stored = package.join("bin/worker");
        assert_eq!(names(&package), ["bin", "mod.json"]);
        assert_eq!(names(&package.join("bin")), ["worker"]);
        assert_eq!(fs::read(package.join("mod.json")).unwrap(), bytes);
        assert_eq!(fs::read(&stored).unwrap(), b"fixture worker");
        assert_eq!(fs::metadata(&stored).unwrap().permissions().mode() & 0o777, 0o700);
        assert_eq!(fs::read_dir(root.join("staging")).unwrap().count(), 0);

        // Matching bytes and a still-verified entry are idempotent.
        place(bytes).unwrap();
        assert_eq!(place(b"{}"), Err("E_DIGEST"));
        assert_eq!(fs::read(package.join("mod.json")).unwrap(), bytes);

        // A matching manifest with a tampered stored entry is refused.
        fs::write(&stored, b"changed").unwrap();
        fs::set_permissions(&stored, fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(place(bytes), Err("E_DIGEST"));
    }

    #[test]
    fn package_directory_chain_is_synced_before_registry_commit() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        let package = root.join("packages/fixture.data/1.0.0");

        DIR_SYNCS.with_borrow_mut(|log| *log = Some(Vec::new()));
        store.place_package("fixture.data", "1.0.0", b"{}").unwrap();
        let before_commit = DIR_SYNCS.with_borrow(|log| log.as_ref().unwrap().len());
        store.commit(&json!({"revision":1})).unwrap();
        let syncs = DIR_SYNCS.with_borrow_mut(|log| log.take().unwrap());

        assert_eq!(
            &syncs[..before_commit],
            &[
                package.clone(),
                package,
                root.join("packages/fixture.data"),
                root.join("packages"),
                root.clone(),
            ]
        );
        assert_eq!(&syncs[before_commit..], &[root.clone(), root]);
    }

    #[test]
    fn restart_recovers_last_committed_revision_not_interrupted_stage() {
        let dir = tempfile::tempdir().unwrap();
        let state = json!({"revision":1});
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        store.commit(&state).unwrap();
        fs::write(root.join("registry.pending"), b"{\"revision\":2").unwrap();
        drop(store);
        let store = reopen(&root);
        assert_eq!(store.load::<Value>().unwrap(), Some(state));
        assert!(!root.join("registry.pending").exists());
        assert_eq!(
            fs::read(root.join("registry.interrupted")).unwrap(),
            b"{\"revision\":2"
        );
    }

    #[test]
    fn second_store_cannot_write_until_the_first_releases_the_lock() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        assert_eq!(Store::open(&root).err(), Some("E_BUSY"));
        drop(store);
        let _reopened = reopen(&root);
    }

    #[test]
    fn a_busy_reopen_waits_for_the_duplicate_lock_to_be_released_and_reports_a_real_holder() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        // A duplicate of the same lock file stands in for the descriptor a
        // forked child inherits: the first attempt observes the live holder,
        // which is released only after that real E_BUSY, so a retry succeeds
        // without any timer.
        let mut holder = Some(Store::open(&root).unwrap());
        let mut attempts = 0;
        let mut first_attempt_was_busy = false;
        let mut released_after_busy = false;
        let reopened = retry_reopen_while_busy(&root, REOPEN_BUSY_DEADLINE, || {
            attempts += 1;
            let attempt = attempts;
            match Store::open(&root) {
                Err("E_BUSY") => {
                    if attempt == 1 {
                        first_attempt_was_busy = true;
                    }
                    if holder.is_some() {
                        holder = None;
                        released_after_busy = true;
                    }
                    Err("E_BUSY")
                }
                outcome => {
                    assert!(
                        attempt > 1 && released_after_busy,
                        "success must follow a real E_BUSY that released the holder"
                    );
                    outcome
                }
            }
        });
        assert!(first_attempt_was_busy);
        assert!(released_after_busy);
        assert!(attempts >= 2);
        assert!(holder.is_none());
        assert_eq!(reopened.load::<Value>().unwrap(), None);
        drop(reopened);

        // A holder that never releases is a real owner, not the fork window:
        // the retry reports it with the holder diagnostic instead of hiding it.
        let holder = Store::open(&root).unwrap();
        let panic = std::panic::catch_unwind(|| {
            retry_reopen_while_busy::<Store>(&root, std::time::Duration::from_millis(100), || {
                Store::open(&root)
            })
        })
        .err()
        .expect("a permanent holder must fail the reopen");
        let message = panic
            .downcast_ref::<String>()
            .cloned()
            .or_else(|| panic.downcast_ref::<&str>().map(|text| (*text).to_owned()))
            .expect("panic text");
        assert!(message.contains("E_BUSY"), "{message}");
        assert!(message.contains("registry.lock"), "{message}");
        #[cfg(target_os = "linux")]
        assert!(
            message.contains(&format!("pid {}", std::process::id())),
            "{message}"
        );
        drop(holder);
    }

    #[test]
    fn a_non_busy_reopen_error_panics_without_retrying() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let attempts = std::sync::atomic::AtomicU32::new(0);
        let panic = std::panic::catch_unwind(|| {
            retry_reopen_while_busy::<Store>(&root, REOPEN_BUSY_DEADLINE, || {
                attempts.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                Err("E_SCHEMA")
            })
        })
        .err()
        .expect("a non-busy reopen error must fail immediately");
        assert_eq!(attempts.load(std::sync::atomic::Ordering::SeqCst), 1);
        let message = panic
            .downcast_ref::<String>()
            .cloned()
            .or_else(|| panic.downcast_ref::<&str>().map(|text| (*text).to_owned()))
            .expect("panic text");
        assert_eq!(message, "reopen failed: E_SCHEMA");
    }

    #[test]
    fn run_marker_tracks_unclean_starts_and_clears_on_clean_shutdown() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        assert_eq!(store.unclean_starts().unwrap(), 0);

        store.begin_run(0).unwrap();
        assert_eq!(store.unclean_starts().unwrap(), 1);
        store.begin_run(1).unwrap();
        assert_eq!(store.unclean_starts().unwrap(), 2);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(root.join("run.marker"))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
        }

        store.mark_clean().unwrap();
        assert_eq!(store.unclean_starts().unwrap(), 0);
        assert!(!root.join("run.marker").exists());
    }

    #[test]
    fn quarantine_names_stay_bounded_and_never_overwrite_a_collision() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        // A legitimate id may use the whole 255-byte length the schema allows.
        let id = format!("fixture.{}", "a".repeat(247));
        let source = root.join("packages").join(&id).join("1.0.0");
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join("mod.json"), b"{}").unwrap();
        let staging = root.join("staging");
        fs::create_dir_all(&staging).unwrap();
        let occupied = staging.join(format!(
            "orphan-{}",
            &crate::mod_host::import::sha256(format!("0/{id}/1.0.0").as_bytes())[..32]
        ));
        fs::write(&occupied, b"occupied").unwrap();

        store.quarantine_packages(&id, "1.0.0", "0").unwrap();

        assert!(!source.exists());
        assert_eq!(fs::read(&occupied).unwrap(), b"occupied");
        let names = read_dir_names(&staging).unwrap();
        assert_eq!(names.len(), 1);
        let quarantined = staging.join(&names[0]).join("mod.json");
        assert_eq!(fs::read(quarantined).unwrap(), b"{}");
    }

    #[test]
    fn pre_rename_staging_failure_removes_its_own_file_so_a_retry_succeeds() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        // A directory in place of the target blocks only the rename, after the
        // staging file was written and synced.
        let registry = root.join("registry.json");
        fs::create_dir(&registry).unwrap();
        assert_eq!(store.commit(&json!({"revision":1})), Err("E_STORAGE"));
        assert!(!root.join("registry.pending").exists());
        fs::remove_dir(&registry).unwrap();
        store.commit(&json!({"revision":1})).unwrap();
        assert_eq!(store.load::<Value>().unwrap(), Some(json!({"revision":1})));

        fs::create_dir(root.join("run.marker")).unwrap();
        assert_eq!(store.begin_run(0), Err("E_STORAGE"));
        assert!(!root.join("run.marker.pending").exists());
    }

    #[cfg(unix)]
    #[test]
    fn registry_and_host_directory_are_private() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        store.commit(&json!({"revision":1})).unwrap();
        assert_eq!(
            fs::metadata(&root).unwrap().permissions().mode() & 0o777,
            0o700
        );
        assert_eq!(
            fs::metadata(root.join("registry.json"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
    }

    /// R4-004 retry path: an identical placement must still sync the version
    /// directory before the registry can reference it, and different bytes must
    /// fail closed without syncing anything.
    #[test]
    fn identical_placement_resyncs_the_version_directory_before_the_registry() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        let version = root.join("packages/fixture.data/1.0.0");
        store.place_package("fixture.data", "1.0.0", b"{}").unwrap();

        DIR_SYNCS.with_borrow_mut(|log| *log = Some(Vec::new()));
        store.place_package("fixture.data", "1.0.0", b"{}").unwrap();
        let retried = DIR_SYNCS.with_borrow_mut(|log| log.take().unwrap());
        assert_eq!(
            &retried[..],
            &[
                version,
                root.join("packages/fixture.data"),
                root.join("packages"),
                root.clone(),
            ]
        );

        DIR_SYNCS.with_borrow_mut(|log| *log = Some(Vec::new()));
        assert_eq!(
            store.place_package("fixture.data", "1.0.0", b"{\"a\":1}"),
            Err("E_DIGEST")
        );
        assert_eq!(
            DIR_SYNCS.with_borrow_mut(|log| log.take().unwrap()).len(),
            0
        );
    }

    #[test]
    #[cfg(unix)]
    fn launch_settings_are_exact_private_and_keep_the_mirror() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        let schema: BTreeMap<String, Setting> = serde_json::from_value(json!({
            "enabled": {"type": "boolean", "default": true},
            "limit": {"type": "integer", "min": 1, "max": 5, "default": 1},
            "label": {"type": "string", "maxLength": 8, "default": "auto"},
            "mode": {"type": "enum", "values": ["observe", "show-normal"], "default": "observe"},
        }))
        .unwrap();
        store
            .write_settings(
                "fixture.worker",
                &BTreeMap::from([("mirror".to_owned(), json!(1))]),
            )
            .unwrap();
        let mirror = fs::read(root.join("data/fixture.worker/settings.json")).unwrap();
        let stored = BTreeMap::from([
            ("enabled".to_owned(), json!(false)),
            ("limit".to_owned(), json!(3)),
            ("label".to_owned(), json!("")),
            ("undeclared".to_owned(), json!("ignored")),
        ]);
        store.write_launch_settings("fixture.worker", &schema, &stored).unwrap();

        let data = root.join("data/fixture.worker");
        let launch = data.join("launch-settings.json");
        assert_eq!(
            fs::read(&launch).unwrap(),
            br#"{"schemaVersion":1,"modId":"fixture.worker","values":{"enabled":false,"label":"","limit":3,"mode":"observe"}}"#
        );
        assert_eq!(
            fs::metadata(&launch).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(
            fs::metadata(&data).unwrap().permissions().mode() & 0o777,
            0o700
        );
        assert_eq!(fs::read(data.join("settings.json")).unwrap(), mirror);
        assert_eq!(names(&data), ["launch-settings.json", "settings.json"]);

        // A later launch overwrites the file and still leaves the mirror alone.
        let stored = BTreeMap::from([("enabled".to_owned(), json!(true))]);
        store.write_launch_settings("fixture.worker", &schema, &stored).unwrap();
        assert_eq!(
            fs::read(&launch).unwrap(),
            br#"{"schemaVersion":1,"modId":"fixture.worker","values":{"enabled":true,"label":"auto","limit":1,"mode":"observe"}}"#
        );
        assert_eq!(fs::read(data.join("settings.json")).unwrap(), mirror);

        // An empty schema still writes the complete envelope.
        store
            .write_launch_settings("fixture.empty", &BTreeMap::new(), &BTreeMap::new())
            .unwrap();
        assert_eq!(
            fs::read(root.join("data/fixture.empty/launch-settings.json")).unwrap(),
            br#"{"schemaVersion":1,"modId":"fixture.empty","values":{}}"#
        );
    }

    #[test]
    #[cfg(unix)]
    fn launch_settings_fail_closed_without_partial_files_or_symlink_following() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        let schema = BTreeMap::from([("enabled".to_owned(), Setting::Boolean { default: true })]);
        store
            .write_settings("fixture.worker", &BTreeMap::new())
            .unwrap();
        let data = root.join("data/fixture.worker");
        fs::write(data.join("settings.json"), b"mirror").unwrap();

        assert_eq!(
            store.write_launch_settings(
                "fixture.worker",
                &schema,
                &BTreeMap::from([("enabled".to_owned(), json!("yes"))])
            ),
            Err(STORAGE)
        );
        assert!(!data.join("launch-settings.json").exists());
        assert!(!data.join("launch-settings.json.pending").exists());
        assert_eq!(fs::read(data.join("settings.json")).unwrap(), b"mirror");

        // The final rename fails deterministically and the staging file is removed.
        fs::create_dir(data.join("launch-settings.json")).unwrap();
        assert_eq!(
            store.write_launch_settings("fixture.worker", &schema, &BTreeMap::new()),
            Err(STORAGE)
        );
        assert!(data.join("launch-settings.json").is_dir());
        assert!(!data.join("launch-settings.json.pending").exists());

        // A public data dir and a symlinked one are both refused.
        let public = root.join("data/fixture.public");
        fs::create_dir(&public).unwrap();
        fs::set_permissions(&public, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(
            store.write_launch_settings("fixture.public", &schema, &BTreeMap::new()),
            Err(STORAGE)
        );
        fs::remove_dir_all(&data).unwrap();
        let outside = dir.path().join("outside");
        fs::create_dir(&outside).unwrap();
        symlink(&outside, &data).unwrap();
        assert_eq!(
            store.write_launch_settings("fixture.worker", &schema, &BTreeMap::new()),
            Err(STORAGE)
        );
        assert!(!outside.join("launch-settings.json").exists());
    }

    use crate::mod_host::records::{self, Record, RecordsDocument};

    fn document(revision: u64, ids: &[&str], selection: Option<&str>) -> RecordsDocument {
        // One past the highest numeric suffix, so the fixture is a document the
        // format accepts; tests that need another counter set it themselves.
        let next_id = ids
            .iter()
            .filter_map(|id| id.strip_prefix('r'))
            .filter_map(|digits| digits.parse::<u64>().ok())
            .max()
            .unwrap_or(0)
            + 1;
        RecordsDocument {
            schema: records::SCHEMA_VERSION,
            revision,
            next_id,
            records: ids
                .iter()
                .map(|id| Record {
                    id: (*id).to_owned(),
                    values: BTreeMap::from([("name".to_owned(), json!(*id))]),
                })
                .collect(),
            selection: selection.map(str::to_owned),
        }
    }

    fn loaded(store: &Store, id: &str, screen: &str, max_records: u32) -> RecordsDocument {
        match store.load_records(id, screen, max_records) {
            Ok(RecordsLoad::Loaded(document)) => document,
            _ => panic!("expected a loaded document"),
        }
    }

    #[test]
    fn documents_survive_a_reopen_are_private_and_isolated_per_mod() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        let first = document(0, &["one", "two"], Some("two"));
        assert_eq!(
            store.save_records("fixture.one", "list", 2, 0, &first),
            Ok(1)
        );
        let saved = RecordsDocument {
            revision: 1,
            ..first
        };
        assert_eq!(loaded(&store, "fixture.one", "list", 2), saved);
        assert!(matches!(
            store.load_records("fixture.two", "list", 2),
            Ok(RecordsLoad::Missing)
        ));
        let path = root.join("data/fixture.one/screens/list.json");
        assert_eq!(
            fs::read(&path).unwrap(),
            records::serialize(&saved).unwrap()
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&path), 0o600);
            assert_eq!(mode(path.parent().unwrap()), 0o700);
            assert_eq!(mode(&root.join("data/fixture.one")), 0o700);
        }
        drop(store);
        let store = reopen(&root);
        assert_eq!(loaded(&store, "fixture.one", "list", 2), saved);
        assert!(matches!(
            store.load_records("fixture.one", "list", 1),
            Ok(RecordsLoad::Incompatible("E_RECORD_LIMIT"))
        ));
        let other = document(0, &["other"], None);
        assert_eq!(
            store.save_records("fixture.two", "list", 2, 0, &other),
            Ok(1)
        );
        assert_eq!(loaded(&store, "fixture.one", "list", 2), saved);
        assert_eq!(
            loaded(&store, "fixture.two", "list", 2).records[0].id,
            "other"
        );
    }

    #[test]
    fn revision_fence_refuses_stale_expectations_and_increments() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        assert_eq!(
            store.save_records("fixture.one", "list", 1, 1, &document(1, &["a"], None)),
            Err("E_REVISION")
        );
        assert!(matches!(
            store.load_records("fixture.one", "list", 1),
            Ok(RecordsLoad::Missing)
        ));
        let first = document(0, &["a"], None);
        assert_eq!(
            store.save_records("fixture.one", "list", 1, 0, &first),
            Ok(1)
        );
        let path = root.join("data/fixture.one/screens/list.json");
        let before = fs::read(&path).unwrap();
        assert_eq!(
            store.save_records("fixture.one", "list", 1, 0, &first),
            Err("E_REVISION")
        );
        assert_eq!(
            store.save_records("fixture.one", "list", 1, 1, &first),
            Err("E_REVISION")
        );
        assert_eq!(fs::read(&path).unwrap(), before);
        assert_eq!(
            store.save_records("fixture.one", "list", 1, 1, &document(1, &["b"], None)),
            Ok(2)
        );
        assert_eq!(loaded(&store, "fixture.one", "list", 1).records[0].id, "b");
    }

    #[test]
    fn incompatible_documents_are_reported_and_never_rewritten() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        let path = root.join("data/fixture.one/screens/list.json");
        // The chain is built the way the store builds it: private 0700 dirs.
        let module = root.join("data/fixture.one");
        private_dir(&root.join("data"));
        private_dir(&module);
        private_dir(&module.join("screens"));
        let cases: [(&[u8], &str); 3] = [
            // A schema this host does not know is an explicit incompatibility:
            // never migrated, never rewritten, its bytes left exactly as they
            // were.
            (
                br#"{"schema":3,"revision":1,"records":[],"selection":null}"#,
                "E_RECORD_SCHEMA",
            ),
            (
                br#"{"schema":2,"nextId":1,"revision":1,"revision":1,"records":[],"selection":null}"#,
                "E_RECORD_JSON",
            ),
            (b"{", "E_RECORD_JSON"),
        ];
        for (bytes, reason) in cases {
            fs::write(&path, bytes).unwrap();
            assert!(matches!(
                store.load_records("fixture.one", "list", 1),
                Ok(RecordsLoad::Incompatible(got)) if got == reason
            ));
            assert_eq!(
                store.save_records("fixture.one", "list", 1, 0, &document(0, &[], None)),
                Err("E_DATA_INCOMPATIBLE")
            );
            assert_eq!(fs::read(&path).unwrap(), bytes);
            assert!(!path.with_extension("json.pending").exists());
        }
    }

    #[test]
    fn a_schema_one_document_loads_as_is_and_the_next_save_upgrades_it() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        let path = root.join("data/fixture.one/screens/list.json");
        // The chain is built the way the store builds it: private 0700 dirs.
        let module = root.join("data/fixture.one");
        private_dir(&root.join("data"));
        private_dir(&module);
        private_dir(&module.join("screens"));
        let legacy = br#"{"schema":1,"revision":2,"records":[{"id":"r1","values":{"name":"r1"}},{"id":"r7","values":{"name":"r7"}}],"selection":"r7"}"#;
        fs::write(&path, legacy).unwrap();

        // Loading converts in memory only: the stored document is untouched.
        let current = loaded(&store, "fixture.one", "list", 4);
        assert_eq!(current.schema, records::SCHEMA_VERSION);
        assert_eq!(current.revision, 2);
        assert_eq!(current.next_id, 8);
        assert_eq!(current.selection.as_deref(), Some("r7"));
        let ids: Vec<&str> = current
            .records
            .iter()
            .map(|record| record.id.as_str())
            .collect();
        assert_eq!(ids, ["r1", "r7"]);
        assert_eq!(fs::read(&path).unwrap(), legacy);

        // A fence that does not match the stored revision rewrites nothing.
        let mut stale = current.clone();
        stale.revision = 1;
        assert_eq!(
            store.save_records("fixture.one", "list", 4, 1, &stale),
            Err("E_REVISION")
        );
        assert_eq!(fs::read(&path).unwrap(), legacy);

        // The first explicit save writes the current schema and revision 3,
        // keeping the derived counter, the records and the selection.
        assert_eq!(
            store.save_records("fixture.one", "list", 4, 2, &current),
            Ok(3)
        );
        let written = fs::read(&path).unwrap();
        assert!(written.starts_with(br#"{"schema":2,"revision":3,"nextId":8,"#));
        let reloaded = loaded(&store, "fixture.one", "list", 4);
        assert_eq!(reloaded.revision, 3);
        assert_eq!(reloaded.next_id, 8);
        assert_eq!(reloaded.records, current.records);
        assert_eq!(reloaded.selection.as_deref(), Some("r7"));
        assert!(!path.with_extension("json.pending").exists());
    }

    #[test]
    fn screen_and_mod_ids_cannot_escape_the_data_directory() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        let long = "a".repeat(33);
        for screen in ["", "..", "a/b", "A", "a\\b", long.as_str(), ".hidden"] {
            assert_eq!(
                store.load_records("fixture.one", screen, 1).err(),
                Some(STORAGE)
            );
            assert_eq!(
                store
                    .save_records("fixture.one", screen, 1, 0, &document(0, &[], None))
                    .err(),
                Some(STORAGE)
            );
        }
        for id in ["..", "fixture.one/../other", "Fixture.one", ".hidden"] {
            assert_eq!(store.load_records(id, "list", 1).err(), Some(STORAGE));
        }
        assert_eq!(
            store
                .save_records(
                    "fixture.one/../other",
                    "list",
                    1,
                    0,
                    &document(0, &[], None),
                )
                .err(),
            Some(STORAGE)
        );
        assert!(!root.join("data").exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            store
                .save_records("fixture.one", "list", 1, 0, &document(0, &[], None))
                .unwrap();
            let screens = root.join("data/fixture.one/screens");
            fs::remove_dir_all(&screens).unwrap();
            let outside = dir.path().join("outside");
            fs::create_dir(&outside).unwrap();
            symlink(&outside, &screens).unwrap();
            assert_eq!(
                store
                    .save_records("fixture.one", "list", 1, 0, &document(0, &[], None))
                    .err(),
                Some(STORAGE)
            );
            assert!(!outside.join("list.json").exists());
        }
    }

    #[test]
    #[cfg(unix)]
    fn a_load_refuses_a_symlinked_parent_directory_and_returns_nothing() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        assert_eq!(
            store.save_records("fixture.one", "list", 2, 0, &document(0, &["one"], None)),
            Ok(1)
        );
        let bytes = records::serialize(&document(1, &["one"], None)).unwrap();
        let module = root.join("data/fixture.one");
        let screens = module.join("screens");

        // An external directory holding this mod's exact document must never be
        // returned as the mod's data: the load refuses instead of following.
        let outside = dir.path().join("outside");
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("list.json"), &bytes).unwrap();
        fs::remove_dir_all(&screens).unwrap();
        symlink(&outside, &screens).unwrap();
        assert_eq!(
            store.load_records("fixture.one", "list", 2).err(),
            Some(STORAGE)
        );
        assert_eq!(fs::read(outside.join("list.json")).unwrap(), bytes);
        assert_eq!(names(&outside), ["list.json"]);

        // The mod directory itself is protected the same way.
        let elsewhere = dir.path().join("elsewhere");
        private_dir(&elsewhere);
        fs::create_dir(elsewhere.join("screens")).unwrap();
        fs::write(elsewhere.join("screens/list.json"), &bytes).unwrap();
        fs::remove_file(&screens).unwrap();
        fs::remove_dir_all(&module).unwrap();
        symlink(&elsewhere, &module).unwrap();
        assert_eq!(
            store.load_records("fixture.one", "list", 2).err(),
            Some(STORAGE)
        );
        assert_eq!(names(&elsewhere.join("screens")), ["list.json"]);
    }

    #[test]
    #[cfg(unix)]
    fn an_absent_document_is_missing_and_a_load_creates_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        let data = root.join("data");
        let module = data.join("fixture.one");
        let screens = module.join("screens");
        let missing = |store: &Store| {
            assert!(matches!(
                store.load_records("fixture.one", "list", 1),
                Ok(RecordsLoad::Missing)
            ));
        };

        // No data directory, then no mod directory, then no screens directory.
        missing(&store);
        assert!(!data.exists());
        private_dir(&data);
        missing(&store);
        assert_eq!(names(&data), Vec::<String>::new());
        private_dir(&module);
        missing(&store);
        assert_eq!(names(&module), Vec::<String>::new());
        private_dir(&screens);
        missing(&store);
        assert_eq!(names(&screens), Vec::<String>::new());
    }

    #[test]
    #[cfg(unix)]
    fn a_load_refuses_a_public_screens_directory() {
        // A wrong owner cannot be created without root, so that branch of the same
        // check as the mode stays unexercised here.
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        let bytes = records::serialize(&document(1, &["one"], None)).unwrap();
        let data = root.join("data");
        let module = data.join("fixture.one");
        let screens = module.join("screens");
        private_dir(&data);
        private_dir(&module);
        private_dir(&screens);
        fs::write(screens.join("list.json"), &bytes).unwrap();

        // A valid document is refused while its directory is not private, and the
        // same bytes load once the mode is 0700 again.
        for mode in [0o755, 0o770, 0o777] {
            fs::set_permissions(&screens, fs::Permissions::from_mode(mode)).unwrap();
            assert_eq!(
                store.load_records("fixture.one", "list", 1).err(),
                Some(STORAGE)
            );
        }
        fs::set_permissions(&screens, fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(loaded(&store, "fixture.one", "list", 1).revision, 1);

        // A non-directory in the screens position is refused, not read.
        fs::remove_file(screens.join("list.json")).unwrap();
        fs::remove_dir(&screens).unwrap();
        fs::write(&screens, b"not a directory").unwrap();
        assert_eq!(
            store.load_records("fixture.one", "list", 1).err(),
            Some(STORAGE)
        );
    }

    #[test]
    fn an_oversized_document_is_refused_without_being_read_in_full() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        assert_eq!(
            store.save_records("fixture.one", "list", 2, 0, &document(0, &["one"], None)),
            Ok(1)
        );
        let screens = root.join("data/fixture.one/screens");
        let path = screens.join("list.json");
        // Sparse: the length alone decides, so a large advertised size stays cheap.
        let file = OpenOptions::new().write(true).open(&path).unwrap();
        file.set_len(records::MAX_BYTES as u64 * 4).unwrap();
        drop(file);

        assert!(matches!(
            store.load_records("fixture.one", "list", 2),
            Ok(RecordsLoad::Incompatible("E_RECORD_LIMIT"))
        ));
        // The document is reported, never rewritten, and no staging file appears.
        assert_eq!(
            fs::metadata(&path).unwrap().len(),
            records::MAX_BYTES as u64 * 4
        );
        assert_eq!(names(&screens), ["list.json"]);
        assert_eq!(
            store.save_records("fixture.one", "list", 2, 1, &document(1, &[], None)),
            Err("E_DATA_INCOMPATIBLE")
        );
    }

    #[test]
    fn a_failure_before_the_records_rename_keeps_the_committed_document() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        assert_eq!(
            store.save_records("fixture.one", "list", 2, 0, &document(0, &["one"], None)),
            Ok(1)
        );
        let screens = root.join("data/fixture.one/screens");
        let path = screens.join("list.json");
        let before = fs::read(&path).unwrap();

        store.fail_records_before_rename();
        let next = document(1, &["one", "two"], Some("two"));
        assert_eq!(
            store.save_records("fixture.one", "list", 2, 1, &next),
            Err(STORAGE)
        );
        // Nothing was published: the previous document is byte-identical, still
        // the only entry in its directory, and the expectation did not move.
        assert_eq!(fs::read(&path).unwrap(), before);
        assert_eq!(names(&screens), ["list.json"]);
        assert_eq!(loaded(&store, "fixture.one", "list", 2).revision, 1);

        // The failure is one-shot, so an unchanged retry commits the document.
        assert_eq!(
            store.save_records("fixture.one", "list", 2, 1, &next),
            Ok(2)
        );
        assert_eq!(
            loaded(&store, "fixture.one", "list", 2),
            RecordsDocument {
                revision: 2,
                ..next
            }
        );
    }

    #[test]
    fn a_failure_after_the_records_rename_leaves_the_new_document_visible() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        assert_eq!(
            store.save_records("fixture.one", "list", 2, 0, &document(0, &["one"], None)),
            Ok(1)
        );
        let screens = root.join("data/fixture.one/screens");
        let path = screens.join("list.json");

        store.fail_records_after_rename();
        let next = document(1, &["one", "two"], Some("two"));
        assert_eq!(
            store.save_records("fixture.one", "list", 2, 1, &next),
            Err(STORAGE)
        );
        // Committed but unsynced: the new document is already visible, no staging
        // file remains, and only a reload can tell the caller the new revision.
        let committed = RecordsDocument {
            revision: 2,
            ..next
        };
        assert_eq!(
            fs::read(&path).unwrap(),
            records::serialize(&committed).unwrap()
        );
        assert_eq!(names(&screens), ["list.json"]);
        drop(store);

        // A fresh store sees the committed revision and that reloaded expectation
        // is what makes the retry succeed.
        let store = reopen(&root);
        let current = loaded(&store, "fixture.one", "list", 2);
        assert_eq!(current, committed);
        assert_eq!(
            store.save_records("fixture.one", "list", 2, 2, &current),
            Ok(3)
        );
    }

    #[test]
    fn a_legacy_document_with_the_max_suffix_loads_and_persists_without_rewrite() {
        use crate::mod_host::screen;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        let path = root.join("data/fixture.one/screens/list.json");
        let screens = root.join("data/fixture.one/screens");
        private_dir(&root.join("data"));
        private_dir(&root.join("data/fixture.one"));
        private_dir(&screens);
        let legacy = br#"{"schema":1,"revision":1,"records":[{"id":"r1","values":{"name":"one"}},{"id":"r18446744073709551615","values":{"name":"max"}}],"selection":"r18446744073709551615"}"#;
        fs::write(&path, legacy).unwrap();

        // Loading converts in memory only: the stored bytes are untouched.
        let mut current = loaded(&store, "fixture.one", "list", 4);
        assert_eq!(current.schema, records::SCHEMA_VERSION);
        assert_eq!(current.revision, 1);
        assert_eq!(current.next_id, u64::MAX);
        assert_eq!(current.records[1].id, "r18446744073709551615");
        assert_eq!(
            current.selection.as_deref(),
            Some("r18446744073709551615")
        );
        assert_eq!(fs::read(&path).unwrap(), legacy);
        assert_eq!(names(&screens), ["list.json"]);

        let screen: screen::Screen = serde_json::from_value(json!({
            "id": "list", "title": "List", "titleField": "name", "maxRecords": 4,
            "fields": [{"id": "name", "label": "Name", "type": "string", "maxLength": 8, "default": "draft"}],
            "actions": ["create", "edit", "delete", "select"],
        }))
        .unwrap();

        // Explicit edit and select are allowed on the exhausted document and
        // persist as schema 2 with the sentinel counter intact.
        assert_eq!(
            records::edit(
                &screen,
                &mut current,
                "r18446744073709551615",
                BTreeMap::from([("name".to_owned(), json!("edited"))]),
            ),
            Ok(())
        );
        assert_eq!(records::select(&mut current, "r1"), Ok(()));
        assert_eq!(
            store.save_records("fixture.one", "list", 4, 1, &current),
            Ok(2)
        );
        let stored = fs::read(&path).unwrap();
        assert!(stored.starts_with(
            br#"{"schema":2,"revision":2,"nextId":18446744073709551615,"#
        ));
        assert_eq!(
            loaded(&store, "fixture.one", "list", 4),
            RecordsDocument {
                revision: 2,
                ..current.clone()
            }
        );
        assert_eq!(fs::read(&path).unwrap(), stored);

        // Create is owned by the record operation API (the host loads, calls
        // records::create, then saves): at the sentinel it reports E_RECORD_ID
        // without changing the document, its counter or the stored file.
        let mut reloaded = loaded(&store, "fixture.one", "list", 4);
        let before = records::serialize(&reloaded).unwrap();
        assert_eq!(
            records::create(
                &screen,
                &mut reloaded,
                BTreeMap::from([("name".to_owned(), json!("new"))]),
            ),
            Err("E_RECORD_ID")
        );
        assert_eq!(reloaded.next_id, u64::MAX);
        assert_eq!(records::serialize(&reloaded).unwrap(), before);
        assert_eq!(fs::read(&path).unwrap(), stored);

        // Deleting the max-suffix record persists the counter without lowering
        // it; a fresh load still refuses to allocate and never reissues the id.
        assert_eq!(
            records::delete(&mut reloaded, "r18446744073709551615"),
            Ok(())
        );
        assert_eq!(
            store.save_records("fixture.one", "list", 4, 2, &reloaded),
            Ok(3)
        );
        let deleted = loaded(&store, "fixture.one", "list", 4);
        assert_eq!(deleted.revision, 3);
        assert_eq!(deleted.next_id, u64::MAX);
        assert_eq!(deleted.records.len(), 1);
        assert_eq!(deleted.records[0].id, "r1");
        assert_eq!(deleted.selection.as_deref(), Some("r1"));
        let persisted = fs::read(&path).unwrap();
        assert_eq!(persisted, records::serialize(&deleted).unwrap());
        let mut exhausted = deleted;
        let before = records::serialize(&exhausted).unwrap();
        assert_eq!(
            records::create(
                &screen,
                &mut exhausted,
                BTreeMap::from([("name".to_owned(), json!("new"))]),
            ),
            Err("E_RECORD_ID")
        );
        assert_eq!(exhausted.next_id, u64::MAX);
        assert_eq!(records::serialize(&exhausted).unwrap(), before);
        assert_eq!(fs::read(&path).unwrap(), persisted);
        assert!(!path.with_extension("json.pending").exists());
    }

    #[test]
    fn a_legacy_document_at_the_old_bound_loads_and_its_same_length_edit_still_saves() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        let path = root.join("data/fixture.one/screens/list.json");
        let module = root.join("data/fixture.one");
        private_dir(&root.join("data"));
        private_dir(&module);
        private_dir(&module.join("screens"));
        // The widest counter a schema 1 document can derive, so the conversion
        // adds exactly the bytes the new bound allows for.
        let legacy_at = |size: u64| {
            let frame = |pad: &str| {
                format!(
                    r#"{{"schema":1,"revision":1,"records":[{{"id":"r18446744073709551614","values":{{"legacy":"{pad}"}}}},{{"id":"r2","values":{{"notes":"aaaaaaaa","ready":true}}}}],"selection":null}}"#
                )
            };
            frame(&"a".repeat((size - frame("").len() as u64) as usize))
        };
        let legacy = legacy_at(records::LEGACY_MAX_BYTES as u64);
        assert_eq!(legacy.len() as u64, records::LEGACY_MAX_BYTES as u64);
        fs::write(&path, &legacy).unwrap();

        let mut current = loaded(&store, "fixture.one", "list", 4);
        assert_eq!(current.schema, records::SCHEMA_VERSION);
        assert_eq!(current.next_id, u64::MAX);
        // A load converts in memory only and creates nothing.
        assert_eq!(fs::read(&path).unwrap(), legacy.as_bytes());

        // The same-length edit a user makes is savable: the old rule refused the
        // converted bytes, and the new bound is exactly what they need.
        current.records[1]
            .values
            .insert("notes".to_owned(), json!("bbbbbbbb"));
        assert_eq!(
            records::serialize(&current).unwrap().len() as u64,
            records::MAX_BYTES as u64
        );
        assert_eq!(
            store.save_records("fixture.one", "list", 4, 1, &current),
            Ok(2)
        );
        let written = fs::read(&path).unwrap();
        assert_eq!(written.len() as u64, records::MAX_BYTES as u64);
        assert!(written.starts_with(br#"{"schema":2,"revision":2,"nextId":18446744073709551615,"#));
        assert_eq!(loaded(&store, "fixture.one", "list", 4).next_id, u64::MAX);
        assert!(!path.with_extension("json.pending").exists());

        // One byte past the new bound is still reported without being read in
        // full: this sparse file is not JSON, so only the length check decides.
        let file = OpenOptions::new().write(true).open(&path).unwrap();
        file.set_len(records::MAX_BYTES as u64 + 1).unwrap();
        drop(file);
        assert!(matches!(
            store.load_records("fixture.one", "list", 4),
            Ok(RecordsLoad::Incompatible("E_RECORD_LIMIT"))
        ));
        assert_eq!(
            fs::metadata(&path).unwrap().len(),
            records::MAX_BYTES as u64 + 1
        );
        assert_eq!(names(&module.join("screens")), ["list.json"]);
    }

    #[test]
    #[cfg(unix)]
    fn a_pinned_screens_descriptor_keeps_reading_the_verified_directory() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        assert_eq!(
            store.save_records("fixture.one", "list", 2, 0, &document(0, &["one"], None)),
            Ok(1)
        );
        let original = loaded(&store, "fixture.one", "list", 2);
        let module = root.join("data/fixture.one");
        let screens_path = module.join("screens");
        let relocated = module.join("screens.relocated");

        let screens = match store.open_records_screens("fixture.one").unwrap() {
            Some(screens) => screens,
            None => panic!("expected the private screens directory"),
        };
        // Relocate the already-verified directory and put a symlink at its old
        // path: the pinned descriptor must keep resolving the original document
        // instead of resolving either replacement path.
        fs::rename(&screens_path, &relocated).unwrap();
        let outside = dir.path().join("outside");
        private_dir(&outside);
        let outside_bytes = records::serialize(&document(4, &["other"], None)).unwrap();
        fs::write(outside.join("list.json"), &outside_bytes).unwrap();
        symlink(&outside, &screens_path).unwrap();

        let anchored = match read_records_document(&screens, "list", 2) {
            Ok(RecordsLoad::Loaded(document)) => document,
            _ => panic!("expected the anchored document"),
        };
        assert_eq!(anchored, original);
        assert_eq!(fs::read(outside.join("list.json")).unwrap(), outside_bytes);
        assert_eq!(names(&outside), ["list.json"]);
        assert_eq!(names(&relocated), ["list.json"]);

        // A load through the public API resolves the swapped path and refuses
        // the symlinked parent; it must not read or mutate the outside file.
        assert_eq!(
            store.load_records("fixture.one", "list", 2).err(),
            Some(STORAGE)
        );
        assert_eq!(fs::read(outside.join("list.json")).unwrap(), outside_bytes);
        assert_eq!(names(&relocated), ["list.json"]);
    }

    #[test]
    #[cfg(unix)]
    fn a_descriptor_load_classifies_final_type_and_size_without_mutating() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        let data = root.join("data");
        let module = data.join("fixture.one");
        let screens_path = module.join("screens");
        private_dir(&data);
        private_dir(&module);
        private_dir(&screens_path);
        let screens = match store.open_records_screens("fixture.one").unwrap() {
            Some(screens) => screens,
            None => panic!("expected the private screens directory"),
        };
        assert!(store.open_records_screens("fixture.missing").unwrap().is_none());
        assert_eq!(names(&data), ["fixture.one"]);
        let document_path = screens_path.join("list.json");
        let valid = records::serialize(&document(1, &["one"], None)).unwrap();

        // Absent document: Missing, and reading creates nothing.
        assert!(matches!(
            read_records_document(&screens, "list", 2),
            Ok(RecordsLoad::Missing)
        ));
        assert_eq!(names(&screens_path), Vec::<String>::new());

        // Final symlink: classified as a non-regular path, never followed.
        let outside = dir.path().join("outside.json");
        fs::write(&outside, &valid).unwrap();
        symlink(&outside, &document_path).unwrap();
        assert!(matches!(
            read_records_document(&screens, "list", 2),
            Ok(RecordsLoad::Incompatible("E_RECORD_PATH"))
        ));
        assert!(matches!(
            store.load_records("fixture.one", "list", 2),
            Ok(RecordsLoad::Incompatible("E_RECORD_PATH"))
        ));
        assert_eq!(fs::read(&outside).unwrap(), valid);
        assert_eq!(names(&screens_path), ["list.json"]);

        // Final directory: same verdict and its contents stay untouched.
        fs::remove_file(&document_path).unwrap();
        fs::create_dir(&document_path).unwrap();
        fs::write(document_path.join("inside"), b"untouched").unwrap();
        assert!(matches!(
            read_records_document(&screens, "list", 2),
            Ok(RecordsLoad::Incompatible("E_RECORD_PATH"))
        ));
        assert!(matches!(
            store.load_records("fixture.one", "list", 2),
            Ok(RecordsLoad::Incompatible("E_RECORD_PATH"))
        ));
        assert_eq!(names(&document_path), ["inside"]);
        assert_eq!(
            fs::read(document_path.join("inside")).unwrap(),
            b"untouched"
        );

        // Regular documents keep the existing parse and size decisions; the
        // descriptor metadata bounds the read before parsing.
        fs::remove_dir_all(&document_path).unwrap();
        fs::write(&document_path, &valid).unwrap();
        let loaded_doc = match read_records_document(&screens, "list", 2) {
            Ok(RecordsLoad::Loaded(document)) => document,
            _ => panic!("expected a loaded document"),
        };
        assert_eq!(loaded_doc, document(1, &["one"], None));
        assert_eq!(names(&screens_path), ["list.json"]);
        assert_eq!(fs::read(&document_path).unwrap(), valid);

        let file = OpenOptions::new().write(true).open(&document_path).unwrap();
        file.set_len(records::MAX_BYTES as u64 + 32).unwrap();
        drop(file);
        assert!(matches!(
            read_records_document(&screens, "list", 2),
            Ok(RecordsLoad::Incompatible("E_RECORD_LIMIT"))
        ));
        assert!(matches!(
            store.load_records("fixture.one", "list", 2),
            Ok(RecordsLoad::Incompatible("E_RECORD_LIMIT"))
        ));
        assert_eq!(
            fs::metadata(&document_path).unwrap().len(),
            records::MAX_BYTES as u64 + 32
        );
        assert_eq!(names(&screens_path), ["list.json"]);

        // The helper accepts only single-component identifiers.
        for name in ["../list", "list/child", "", ".."] {
            assert_eq!(
                read_records_document(&screens, name, 2).err(),
                Some(STORAGE)
            );
        }
        for id in ["fixture.one/../other", "..", "Fixture.one"] {
            assert_eq!(store.open_records_screens(id).err(), Some(STORAGE));
        }
        assert_eq!(names(&screens_path), ["list.json"]);
    }

    #[test]
    #[cfg(unix)]
    fn a_load_refuses_a_store_root_replaced_by_a_symlink() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        assert_eq!(
            store.save_records("fixture.one", "list", 2, 0, &document(0, &["one"], None)),
            Ok(1)
        );
        let outside = dir.path().join("outside-root");
        private_dir(&outside);
        private_dir(&outside.join("data"));
        private_dir(&outside.join("data/fixture.one"));
        private_dir(&outside.join("data/fixture.one/screens"));
        let outside_bytes = records::serialize(&document(5, &["other"], None)).unwrap();
        let outside_document = outside.join("data/fixture.one/screens/list.json");
        fs::write(&outside_document, &outside_bytes).unwrap();
        let moved = dir.path().join("v1-old");
        fs::rename(&root, &moved).unwrap();
        symlink(&outside, &root).unwrap();

        assert_eq!(
            store.load_records("fixture.one", "list", 2).err(),
            Some(STORAGE)
        );
        assert_eq!(fs::read(&outside_document).unwrap(), outside_bytes);
        assert_eq!(
            names(&outside.join("data/fixture.one/screens")),
            ["list.json"]
        );
        assert_eq!(names(&moved.join("data/fixture.one/screens")), ["list.json"]);
    }

    #[test]
    #[cfg(unix)]
    fn a_pinned_screens_descriptor_publishes_and_cleans_up_on_the_held_directory() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        assert_eq!(
            store.save_records("fixture.one", "list", 2, 0, &document(0, &["one"], None)),
            Ok(1)
        );
        let module = root.join("data/fixture.one");
        let screens_path = module.join("screens");
        let relocated = module.join("screens.relocated");
        let screens = match store.open_records_screens("fixture.one").unwrap() {
            Some(screens) => screens,
            None => panic!("expected the private screens directory"),
        };
        // Relocating the directory and symlinking its old path keeps writes and
        // cleanup on the pinned descriptor, never the replacement path.
        fs::rename(&screens_path, &relocated).unwrap();
        let outside = dir.path().join("outside");
        private_dir(&outside);
        symlink(&outside, &screens_path).unwrap();
        let before = fs::read(relocated.join("list.json")).unwrap();
        fs::write(relocated.join("list.json.pending"), b"stale").unwrap();

        // The earlier staging entry is quarantined through the descriptor; the
        // injected early failure cleans pending and keeps the committed document.
        store.fail_records_before_rename();
        let next = records::serialize(&document(2, &["one", "two"], None)).unwrap();
        assert_eq!(
            store.write_records_atomic(&screens, "list.json", &next),
            Err(STORAGE)
        );
        assert_eq!(fs::read(relocated.join("list.json")).unwrap(), before);
        assert!(!relocated.join("list.json.pending").exists());
        assert_eq!(
            fs::read(relocated.join("list.json.interrupted")).unwrap(),
            b"stale"
        );
        // A successful publish reaches the pinned directory, not the old path.
        assert_eq!(
            store.write_records_atomic(&screens, "list.json", &next),
            Ok(())
        );
        assert_eq!(fs::read(relocated.join("list.json")).unwrap(), next);
        assert_eq!(names(&outside), Vec::<String>::new());
        assert_eq!(names(&relocated), ["list.json", "list.json.interrupted"]);
    }

    #[test]
    #[cfg(unix)]
    fn a_new_document_creates_only_private_parents_after_every_check_passes() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        let data = root.join("data");
        let module = data.join("fixture.one");
        let screens = module.join("screens");

        // A refused bound and a stale expectation leave the absent tree untouched.
        assert_eq!(
            store.save_records("fixture.one", "list", 0, 0, &document(0, &[], None)),
            Err("E_RECORD_LIMIT")
        );
        assert_eq!(
            store.save_records("fixture.one", "list", 1, 1, &document(1, &[], None)),
            Err("E_REVISION")
        );
        assert!(!data.exists());

        // The accepted save creates every missing parent as 0700 and publishes.
        assert_eq!(
            store.save_records("fixture.one", "list", 1, 0, &document(0, &["one"], None)),
            Ok(1)
        );
        let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&data), 0o700);
        assert_eq!(mode(&module), 0o700);
        assert_eq!(mode(&screens), 0o700);
        assert_eq!(mode(&screens.join("list.json")), 0o600);
        assert_eq!(
            store.save_records("fixture.one", "list", 1, 0, &document(0, &["two"], None)),
            Err("E_REVISION")
        );
        assert_eq!(names(&screens), ["list.json"]);
        assert_eq!(loaded(&store, "fixture.one", "list", 1).records[0].id, "one");

        // The creation walk refuses a non-private existing parent without creating below it.
        fs::set_permissions(&data, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(store.create_records_screens("fixture.two").err(), Some(STORAGE));
        assert!(!data.join("fixture.two").exists());
        fs::set_permissions(&data, fs::Permissions::from_mode(0o700)).unwrap();
    }

    #[test]
    fn effective_companion_revision_uses_max_of_counter_and_valid_snapshot() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        assert_eq!(store.effective_companion_revision(), Ok(0));
        let original = applied_snapshot();
        assert_eq!(store.write_applied_snapshot(&original), Ok(()));
        assert_eq!(store.effective_companion_revision(), Ok(1));
        let companion = root.join("companion");
        let mut higher: serde_json::Value = serde_json::to_value(&original).unwrap();
        higher["appliedRevision"] = json!(5);
        seed_snapshot(&root, &serde_json::to_vec(&higher).unwrap());
        fs::write(companion.join("revision"), b"2").unwrap();
        assert_eq!(store.effective_companion_revision(), Ok(5));
        fs::write(companion.join("revision"), b"9").unwrap();
        assert_eq!(store.effective_companion_revision(), Ok(9));
        fs::write(companion.join("revision"), b"abc").unwrap();
        assert_eq!(store.effective_companion_revision(), Err(STORAGE));
        fs::write(companion.join("revision"), b"9").unwrap();
        drop(store);
        let store = reopen(&root);
        assert_eq!(store.effective_companion_revision(), Ok(9));
    }

    #[test]
    fn clear_bumps_counter_only_when_it_removes_a_snapshot() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        let companion = root.join("companion");
        assert_eq!(store.clear_applied_snapshot(), Ok(()));
        assert!(!companion.exists());
        assert_eq!(store.effective_companion_revision(), Ok(0));
        let original = applied_snapshot();
        assert_eq!(store.write_applied_snapshot(&original), Ok(()));
        assert_eq!(fs::read(companion.join("revision")).unwrap(), b"1");
        assert_eq!(store.clear_applied_snapshot(), Ok(()));
        assert_eq!(store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert_eq!(fs::read(companion.join("revision")).unwrap(), b"2");
        assert_eq!(store.effective_companion_revision(), Ok(2));
        assert_eq!(store.clear_applied_snapshot(), Ok(()));
        assert_eq!(fs::read(companion.join("revision")).unwrap(), b"2");
        let mut higher: serde_json::Value = serde_json::to_value(&original).unwrap();
        higher["appliedRevision"] = json!(7);
        seed_snapshot(&root, &serde_json::to_vec(&higher).unwrap());
        assert_eq!(store.effective_companion_revision(), Ok(7));
        assert_eq!(store.clear_applied_snapshot(), Ok(()));
        assert_eq!(fs::read(companion.join("revision")).unwrap(), b"8");
        assert_eq!(store.effective_companion_revision(), Ok(8));
        seed_snapshot(&root, b"{not json");
        assert_eq!(store.clear_applied_snapshot(), Ok(()));
        assert_eq!(fs::read(companion.join("revision")).unwrap(), b"9");
        assert_eq!(store.load_applied_snapshot(), AppliedSnapshotState::Absent);
    }

    #[test]
    fn strict_clear_removes_snapshot_and_reports_uncertain_when_counter_cannot_be_read_or_written() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        let snapshot = applied_snapshot();
        assert_eq!(store.write_applied_snapshot(&snapshot), Ok(()));
        let companion = root.join("companion");
        let snapshot_path = companion.join("snapshot.json");
        let counter_path = companion.join("revision");
        fs::write(&counter_path, b"abc").unwrap();
        assert_eq!(store.clear_applied_snapshot(), Err("E_UNCERTAIN"));
        assert_eq!(store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert!(!snapshot_path.exists());
        assert_eq!(fs::read(&counter_path).unwrap(), b"abc");
        assert_eq!(store.effective_companion_revision(), Err(STORAGE));
        seed_snapshot(&root, &companion::serialize(&snapshot).unwrap());
        fs::remove_file(&counter_path).unwrap();
        fs::create_dir(&counter_path).unwrap();
        assert_eq!(store.clear_applied_snapshot(), Err("E_UNCERTAIN"));
        assert_eq!(store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert!(!snapshot_path.exists());
        assert!(counter_path.is_dir());
        fs::remove_dir(&counter_path).unwrap();
        fs::write(&counter_path, b"abc").unwrap();
        assert_eq!(store.clear_applied_snapshot(), Ok(()));
        assert_eq!(fs::read(&counter_path).unwrap(), b"abc");
        seed_snapshot(&root, &companion::serialize(&snapshot).unwrap());
        fs::remove_file(&snapshot_path).unwrap();
        fs::create_dir(&snapshot_path).unwrap();
        assert_eq!(store.clear_applied_snapshot(), Err(STORAGE));
        assert!(snapshot_path.is_dir());
        assert_eq!(fs::read(&counter_path).unwrap(), b"abc");
    }

    #[test]
    fn best_effort_clear_removes_snapshot_ignoring_corrupt_or_unwritable_counter() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        let snapshot = applied_snapshot();
        assert_eq!(store.write_applied_snapshot(&snapshot), Ok(()));
        let companion = root.join("companion");
        let snapshot_path = companion.join("snapshot.json");
        let counter_path = companion.join("revision");
        fs::write(&counter_path, b"abc").unwrap();
        assert_eq!(store.clear_applied_snapshot_best_effort(), Ok(()));
        assert_eq!(store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert_eq!(fs::read(&counter_path).unwrap(), b"abc");
        assert_eq!(store.effective_companion_revision(), Err(STORAGE));
        seed_snapshot(&root, &companion::serialize(&snapshot).unwrap());
        fs::remove_file(&counter_path).unwrap();
        fs::create_dir(&counter_path).unwrap();
        assert_eq!(store.clear_applied_snapshot_best_effort(), Ok(()));
        assert_eq!(store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert!(!snapshot_path.exists());
        assert!(counter_path.is_dir());
        fs::remove_dir(&counter_path).unwrap();
        seed_snapshot(&root, &companion::serialize(&snapshot).unwrap());
        assert_eq!(store.clear_applied_snapshot_best_effort(), Ok(()));
        let expected = (snapshot.applied_revision + 1).to_string().into_bytes();
        assert_eq!(fs::read(&counter_path).unwrap(), expected);
    }
}

#[cfg(test)]
mod ui_tests {
    use super::*;
    use crate::mod_host::import::Candidate;
    use serde_json::json;
    use std::path::PathBuf;

    fn names(path: &Path) -> Vec<String> {
        let mut values: Vec<_> = fs::read_dir(path)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        values.sort();
        values
    }

    fn v5_candidate(directory: &Path, files: &[(&str, &[u8])]) -> (PathBuf, Candidate) {
        let package = directory.join("package");
        fs::create_dir_all(&package).unwrap();
        for (path, bytes) in files {
            let destination = package.join(path);
            fs::create_dir_all(destination.parent().unwrap()).unwrap();
            fs::write(destination, bytes).unwrap();
        }
        let entry = files
            .iter()
            .find(|(path, _)| path.ends_with(".html"))
            .unwrap()
            .0;
        let manifest = serde_json::to_vec(&json!({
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
            "ui": {
                "entry": entry,
                "files": files.iter().map(|(path, bytes)| json!({
                    "path": path,
                    "sha256": import::sha256(bytes),
                    "bytes": bytes.len(),
                })).collect::<Vec<_>>()
            }
        }))
        .unwrap();
        let path = package.join("mod.json");
        fs::write(&path, &manifest).unwrap();
        let candidate = Candidate::read(&path).unwrap();
        (path, candidate)
    }

    fn ui_files() -> Vec<(&'static str, &'static [u8])> {
        vec![
            ("ui/index.html", b"<!doctype html><html><body>ui</body></html>".as_slice()),
            ("ui/assets/app.js", b"console.log('ui');".as_slice()),
        ]
    }

    #[test]
    fn ui_package_placement_is_private_complete_and_idempotent() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("v1");
        let store = Store::open(&root).unwrap();
        let files = ui_files();
        let (_manifest, candidate) = v5_candidate(dir.path(), &files);
        let ui = candidate.ui.as_ref().unwrap();
        let id = "fixture.ui";
        let version = "1.0.0";
        let package = root.join("packages").join(id).join(version);

        store
            .place_ui_package(id, version, &candidate.bytes, ui)
            .unwrap();
        assert_eq!(names(&package), ["mod.json", "ui"]);
        assert_eq!(names(&package.join("ui")), ["assets", "index.html"]);
        assert_eq!(fs::read(package.join("mod.json")).unwrap(), candidate.bytes);
        for (path, bytes) in &files {
            let stored = package.join(path);
            assert_eq!(fs::read(&stored).unwrap(), *bytes);
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                assert_eq!(fs::metadata(&stored).unwrap().permissions().mode() & 0o777, 0o600);
            }
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(package.join("ui")).unwrap().permissions().mode() & 0o777,
                0o700
            );
        }
        assert_eq!(fs::read_dir(root.join("staging")).unwrap().count(), 0);

        // Repeating the exact bytes is idempotent, resyncs the version tree and
        // refuses changed manifest bytes or a damaged stored ui bundle.
        store
            .place_ui_package(id, version, &candidate.bytes, ui)
            .unwrap();
        let mut changed_manifest = candidate.bytes.clone();
        changed_manifest.push(b'\n');
        assert_eq!(
            store.place_ui_package(id, version, &changed_manifest, ui),
            Err("E_DIGEST")
        );
        let stored = package.join("ui/assets/app.js");
        let original = fs::read(&stored).unwrap();
        let mut changed = original.clone();
        changed[0] ^= 1;
        fs::write(&stored, changed).unwrap();
        assert_eq!(
            store.place_ui_package(id, version, &candidate.bytes, ui),
            Err("E_DIGEST")
        );
        fs::write(&stored, &original).unwrap();
        fs::write(package.join("ui/extra.js"), b"extra").unwrap();
        assert_eq!(
            store.place_ui_package(id, version, &candidate.bytes, ui),
            Err("E_SCHEMA")
        );
    }

    #[test]
    fn failed_ui_package_placement_removes_its_staging_directory() {
        for mismatch in ["digest", "size"] {
            let dir = tempfile::tempdir().unwrap();
            let root = dir.path().join("v1");
            let store = Store::open(&root).unwrap();
            let files = ui_files();
            let (_manifest, mut candidate) = v5_candidate(dir.path(), &files);
            if mismatch == "digest" {
                candidate.ui.as_mut().unwrap().spec.files[0].sha256 = "0".repeat(64);
            } else {
                let size = candidate.ui.as_mut().unwrap().spec.files[0].bytes;
                candidate.ui.as_mut().unwrap().spec.files[0].bytes = size - 1;
            }
            let ui = candidate.ui.as_ref().unwrap();
            assert_eq!(
                store.place_ui_package("fixture.ui", "1.0.0", &candidate.bytes, ui),
                Err("E_DIGEST"),
                "{mismatch}"
            );
            assert!(!root.join("packages/fixture.ui/1.0.0").exists(), "{mismatch}");
            assert!(!root.join("packages/fixture.ui").exists(), "{mismatch}");
            assert_eq!(
                fs::read_dir(root.join("staging")).unwrap().count(),
                0,
                "{mismatch}"
            );
        }
    }
}

#[cfg(test)]
mod t5a_tests {
    use super::*;
    use std::sync::atomic::Ordering;

    fn snapshot() -> AppliedSnapshot {
        AppliedSnapshot {
            schema: companion::SCHEMA_VERSION,
            owner: companion::SnapshotOwner { id: "profile.screens".into(), digest: "a".repeat(64), capabilities: vec!["ui.screens".into(), "companion.profile".into()], provenance: crate::mod_host::trust::ApprovalKind::CuratedPin },
            source: companion::SnapshotSource { screen: "list".into(), record: "r3".into(), revision: 7 },
            applied_revision: 1,
            roles: BTreeMap::new(),
        }
    }
    #[test]
    fn clear_retries_directory_sync_when_file_is_already_missing() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("v1"); let store = Store::open(&root).unwrap();
        assert_eq!(store.clear_applied_snapshot(), Ok(())); assert!(!root.join("companion").exists());
        assert_eq!(store.snapshot_clear_syncs.load(Ordering::SeqCst), 0);
        assert_eq!(store.write_applied_snapshot(&snapshot()), Ok(()));
        fs::remove_file(root.join("companion/snapshot.json")).unwrap();
        store.fail_snapshot_clear_sync.store(true, Ordering::SeqCst);
        assert_eq!(store.clear_applied_snapshot(), Err(STORAGE));
        assert_eq!(store.snapshot_clear_syncs.load(Ordering::SeqCst), 1);
        assert_eq!(store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert_eq!(store.clear_applied_snapshot(), Ok(()));
        assert_eq!(store.snapshot_clear_syncs.load(Ordering::SeqCst), 2);
    }
    #[test]
    fn clear_after_unlink_sync_failure_retries_the_directory_sync() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("v1"); let store = Store::open(&root).unwrap();
        assert_eq!(store.write_applied_snapshot(&snapshot()), Ok(()));
        store.fail_snapshot_clear_sync.store(true, Ordering::SeqCst);
        assert_eq!(store.clear_applied_snapshot(), Err(STORAGE));
        assert_eq!(store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert_eq!(store.snapshot_clear_syncs.load(Ordering::SeqCst), 1);
        assert_eq!(store.clear_applied_snapshot(), Ok(()));
        assert_eq!(store.snapshot_clear_syncs.load(Ordering::SeqCst), 2);
        assert_eq!(fs::read(root.join("companion/revision")).unwrap(), b"2");
        assert_eq!(fs::read_dir(root.join("companion")).unwrap().count(), 1);
        assert!(!root.join("data").exists());
    }
}
