use serde::{de::DeserializeOwned, Serialize};
use serde_json::Value;
use std::{
    collections::BTreeMap,
    fs::{self, DirBuilder, File, OpenOptions, TryLockError},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

use super::{
    import,
    manifest::{ProcessManifest, Setting},
    records::{self, RecordsDocument},
};

const STORAGE: &str = "E_STORAGE";

pub(super) struct Store {
    root: PathBuf,
    _lock: File,
    #[cfg(test)]
    fail_after_rename: std::sync::atomic::AtomicBool,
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
    #[allow(dead_code)] // The screen action and IPC units (U3, U5) call this.
    pub(super) fn load_records(
        &self,
        id: &str,
        screen: &str,
        max_records: u32,
    ) -> Result<RecordsLoad, &'static str> {
        let path = self.records_path(id, screen)?;
        let metadata = match fs::symlink_metadata(&path) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Ok(RecordsLoad::Missing)
            }
            Err(_) => return Err(STORAGE),
        };
        if !metadata.is_file() {
            return Ok(RecordsLoad::Incompatible("E_RECORD_PATH"));
        }
        let bytes = fs::read(path).map_err(|_| STORAGE)?;
        Ok(match records::parse(&bytes, max_records) {
            Ok(document) => RecordsLoad::Loaded(document),
            Err(reason) => RecordsLoad::Incompatible(reason),
        })
    }

    /// Writes the next revision under this store's single-writer lock. The
    /// expected revision must equal the disk (0 when absent); a document that
    /// cannot be parsed is refused instead of being replaced.
    #[allow(dead_code)] // The screen action unit (U3) calls this.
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
        match self.load_records(id, screen, max_records)? {
            RecordsLoad::Missing if expected == 0 => {}
            RecordsLoad::Loaded(current) if current.revision == expected => {}
            RecordsLoad::Incompatible(_) => return Err("E_DATA_INCOMPATIBLE"),
            _ => return Err("E_REVISION"),
        }
        let revision = expected.checked_add(1).ok_or("E_REVISION")?;
        let next = RecordsDocument {
            revision,
            ..document.clone()
        };
        let bytes = records::serialize(&next)?;
        let directory = self.records_dir(id)?;
        write_atomic(&directory, &format!("{screen}.json"), &bytes)?;
        Ok(revision)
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
    let mut output = private_write()
        .create_new(true)
        .open(path)
        .map_err(|_| STORAGE)?;
    // The entry must be executable but never readable or writable by others.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        output
            .set_permissions(fs::Permissions::from_mode(0o700))
            .map_err(|_| STORAGE)?;
    }
    let mut source = source;
    let mut copied = 0u64;
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = source.read(&mut buffer).map_err(|_| "E_ENTRY")?;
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
/// must never overwrite silently.
#[allow(dead_code)] // The screen action and IPC units (U3, U5) consume this.
pub(super) enum RecordsLoad {
    Missing,
    Loaded(RecordsDocument),
    Incompatible(&'static str),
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
}

fn private_real_dir(path: &Path) -> Result<(), &'static str> {
    let metadata = fs::symlink_metadata(path).map_err(|_| STORAGE)?;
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
    Ok(())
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
    fs::rename(&pending, directory.join(name)).map_err(|_| STORAGE)?;
    sync_dir(directory).map_err(|_| STORAGE)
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn names(path: &Path) -> Vec<String> {
        let mut values: Vec<_> = fs::read_dir(path)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        values.sort();
        values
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
        let store = Store::open(&root).unwrap();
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
        assert!(Store::open(&root).is_ok());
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
        RecordsDocument {
            schema: 1,
            revision,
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
        let store = Store::open(&root).unwrap();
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
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let cases: [(&[u8], &str); 3] = [
            (
                br#"{"schema":2,"revision":1,"records":[],"selection":null}"#,
                "E_RECORD_SCHEMA",
            ),
            (
                br#"{"schema":1,"revision":1,"revision":1,"records":[],"selection":null}"#,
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
}
