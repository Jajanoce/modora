use super::{super::manifest::ProcessManifest, protocol::ErrorCode};
use std::path::Path;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum LaunchError {
    Unsupported,
    Platform,
    Entry,
    Digest,
    Data,
    Random,
    Spawn,
    Wire(ErrorCode),
    Timeout,
    Closed,
    Backpressure,
    Cleanup,
}

impl LaunchError {
    pub(super) fn code(self) -> &'static str {
        match self {
            Self::Unsupported => "E_UNSUPPORTED",
            Self::Platform => "E_PLATFORM",
            Self::Entry => "E_ENTRY",
            Self::Digest => "E_DIGEST",
            Self::Data => "E_STORAGE",
            Self::Random | Self::Spawn => "E_INTERNAL",
            Self::Wire(ErrorCode::Capability) => "E_CAPABILITY",
            Self::Wire(_) => "E_PROTOCOL",
            Self::Timeout => "E_TIMEOUT",
            Self::Closed => "E_WORKER_CLOSED",
            Self::Backpressure => "E_WORKER_BACKPRESSURE",
            Self::Cleanup => "E_WORKER_CLEANUP",
        }
    }
}

#[cfg(all(test, target_os = "linux"))]
use linux::launch_with;
#[cfg(target_os = "linux")]
pub(super) type RunningWorker = linux::RunningWorker;

#[cfg(target_os = "linux")]
pub(super) fn launch(
    manifest: &ProcessManifest,
    package: &Path,
    data: &Path,
    generation: u64,
) -> Result<RunningWorker, LaunchError> {
    // Production has no extra arguments and no environment variables.
    const HANDSHAKE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);
    linux::launch_with(
        manifest,
        package,
        data,
        generation,
        HANDSHAKE_TIMEOUT,
        |_| {},
    )
}

#[cfg(not(target_os = "linux"))]
pub(super) enum RunningWorker {}

#[cfg(not(target_os = "linux"))]
pub(super) fn launch(
    _: &ProcessManifest,
    _: &Path,
    _: &Path,
    _: u64,
) -> Result<RunningWorker, LaunchError> {
    Err(LaunchError::Unsupported)
}

#[cfg(target_os = "linux")]
mod linux {
    use super::{
        super::{framing::*, protocol::*},
        *,
    };
    use sha2::{Digest, Sha256};
    use std::{
        collections::VecDeque,
        fs::{self, DirBuilder, OpenOptions},
        io::{self, BufRead, BufReader, Read},
        os::{
            fd::AsRawFd,
            unix::{
                fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
                process::CommandExt,
            },
        },
        path::{Component, PathBuf},
        process::{Child, ChildStdin, Command, Stdio},
        sync::{
            atomic::{AtomicBool, Ordering},
            mpsc, Arc, Mutex,
        },
        thread::{self, JoinHandle},
        time::{Duration, Instant},
    };

    const STDERR_LINE_LIMIT: usize = 512;
    const STDERR_RING_LIMIT: usize = 65_536;
    const STDERR_LINES_PER_SECOND: usize = 128;
    const EVENT_QUEUE: usize = 16;
    const POLL_MS: i32 = 50;

    pub(super) fn launch_with(
        manifest: &ProcessManifest,
        package: &Path,
        data: &Path,
        generation: u64,
        timeout: Duration,
        configure: impl FnOnce(&mut Command),
    ) -> Result<RunningWorker, LaunchError> {
        let platform = manifest
            .platforms
            .iter()
            .find(|p| p.os == std::env::consts::OS && p.arch == std::env::consts::ARCH)
            .ok_or(LaunchError::Platform)?;
        let entry = checked_entry(package, &manifest.entry, &platform.digest)?;
        private_data(data).map_err(|_| LaunchError::Data)?;
        let token = token()?;
        let approved = manifest
            .capabilities
            .iter()
            .map(|cap| {
                serde_json::from_value(serde_json::Value::String(cap.clone()))
                    .map_err(|_| LaunchError::Wire(ErrorCode::Capability))
            })
            .collect::<Result<Vec<Capability>, _>>()?;
        let mut cmd = Command::new(entry);
        cmd.env_clear()
            .current_dir(data)
            .process_group(0)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        configure(&mut cmd);
        let child = cmd.spawn().map_err(|_| LaunchError::Spawn)?;
        let mut worker = RunningWorker::new(child);
        let result = worker.handshake(manifest.id.clone(), generation, token, approved, timeout);
        if let Err(error) = result {
            worker.kill_and_reap()?;
            return Err(error);
        }
        Ok(worker)
    }

    fn checked_entry(package: &Path, relative: &str, digest: &str) -> Result<PathBuf, LaunchError> {
        let relative_path = Path::new(relative);
        let entry = package.join(relative_path);
        if relative_path.is_absolute()
            || !relative_path
                .components()
                .all(|c| matches!(c, Component::Normal(_)))
        {
            return Err(LaunchError::Entry);
        }
        let dir = checked_parents(package).map_err(|_| LaunchError::Entry)?;
        if !private_dir(&dir) {
            return Err(LaunchError::Entry);
        }
        checked_parents(entry.parent().ok_or(LaunchError::Entry)?)
            .map_err(|_| LaunchError::Entry)?;
        let mut file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(&entry)
            .map_err(|_| LaunchError::Entry)?;
        let meta = file.metadata().map_err(|_| LaunchError::Entry)?;
        if !meta.is_file() || meta.mode() & 0o111 == 0 {
            return Err(LaunchError::Entry);
        }
        let mut hash = Sha256::new();
        io::copy(&mut file, &mut hash).map_err(|_| LaunchError::Digest)?;
        if format!("{:x}", hash.finalize()) != digest {
            return Err(LaunchError::Digest);
        }
        // exec resolves by path again: residual check-to-exec races are not eliminated.
        // Installed package directories are host-owned 0700, not a same-UID sandbox.
        Ok(entry)
    }

    // lstat each ancestor, never canonicalize through a symlink.
    fn checked_parents(path: &Path) -> io::Result<fs::Metadata> {
        if !path.is_absolute() {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let mut current = PathBuf::from("/");
        let mut meta = fs::symlink_metadata(&current)?;
        for part in path.components().skip(1) {
            let Component::Normal(name) = part else {
                return Err(io::ErrorKind::InvalidInput.into());
            };
            current.push(name);
            meta = fs::symlink_metadata(&current)?;
            if !meta.is_dir() {
                return Err(io::ErrorKind::InvalidInput.into());
            }
        }
        Ok(meta)
    }

    fn private_dir(meta: &fs::Metadata) -> bool {
        meta.is_dir() && meta.mode() & 0o777 == 0o700 && meta.uid() == unsafe { libc::geteuid() }
    }

    fn private_data(path: &Path) -> io::Result<()> {
        checked_parents(path.parent().ok_or(io::ErrorKind::InvalidInput)?)?;
        match DirBuilder::new().mode(0o700).create(path) {
            Ok(()) => {}
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {}
            Err(err) => return Err(err),
        }
        if !private_dir(&checked_parents(path)?) {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        Ok(())
    }

    fn token() -> Result<String, LaunchError> {
        let mut bytes = [0u8; 16];
        let mut filled = 0;
        while filled < bytes.len() {
            let rest = &mut bytes[filled..];
            // SAFETY: the remaining writable slice is valid for the supplied byte count.
            let n = unsafe { libc::getrandom(rest.as_mut_ptr().cast(), rest.len(), 0) };
            if n > 0 {
                filled += n as usize;
            } else if n == 0 || io::Error::last_os_error().kind() != io::ErrorKind::Interrupted {
                return Err(LaunchError::Random);
            }
        }
        Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
    }

    pub(crate) struct RunningWorker {
        child: Option<Child>,
        stdin: Option<ChildStdin>,
        events: Option<mpsc::Receiver<ModToHost>>,
        terminal: Arc<Mutex<LaunchError>>,
        stderr: Arc<Mutex<StderrTail>>,
        cancel: Arc<AtomicBool>,
        readers: Vec<JoinHandle<()>>,
        capabilities: Vec<Capability>,
    }

    impl RunningWorker {
        fn new(mut child: Child) -> Self {
            Self {
                stdin: child.stdin.take(),
                child: Some(child),
                events: None,
                terminal: Arc::new(Mutex::new(LaunchError::Closed)),
                stderr: Arc::default(),
                cancel: Arc::default(),
                readers: Vec::new(),
                capabilities: Vec::new(),
            }
        }

        fn handshake(
            &mut self,
            id: String,
            generation: u64,
            token: String,
            approved: Vec<Capability>,
            timeout: Duration,
        ) -> Result<(), LaunchError> {
            let child = self.child.as_mut().ok_or(LaunchError::Closed)?;
            let stdout = child.stdout.take().ok_or(LaunchError::Spawn)?;
            let stderr = child.stderr.take().ok_or(LaunchError::Spawn)?;
            let (tx, rx) = mpsc::sync_channel(EVENT_QUEUE);
            self.events = Some(rx);
            let (log, stop, label) = (
                Arc::clone(&self.stderr),
                Arc::clone(&self.cancel),
                id.clone(),
            );
            self.readers.push(
                thread::Builder::new()
                    .spawn(move || drain_stderr(Pipe(stderr, stop), &label, log))
                    .map_err(|_| LaunchError::Spawn)?,
            );
            let (terminal, stop, echo) = (
                Arc::clone(&self.terminal),
                Arc::clone(&self.cancel),
                token.clone(),
            );
            self.readers.push(
                thread::Builder::new()
                    .spawn(move || {
                        let result = read_events(
                            Pipe(stdout, stop),
                            Gate::new(generation, echo, approved),
                            &id,
                            &tx,
                        );
                        *terminal.lock().unwrap() = result;
                    })
                    .map_err(|_| LaunchError::Spawn)?,
            );
            self.send(HostToMod::Hello {
                protocol: PROTOCOL_VERSION,
                session_token: token,
                generation,
            })?;
            let ModToHost::Ready { capabilities, .. } = self.recv_timeout(timeout)? else {
                return Err(LaunchError::Wire(ErrorCode::Protocol));
            };
            self.capabilities = capabilities;
            Ok(())
        }

        pub(crate) fn send(&mut self, message: HostToMod) -> Result<(), LaunchError> {
            if message
                .required_capability()
                .is_some_and(|cap| !self.capabilities.contains(&cap))
            {
                return Err(LaunchError::Wire(ErrorCode::Capability));
            }
            let payload = message.encode().map_err(LaunchError::Wire)?;
            write_frame(self.stdin.as_mut().ok_or(LaunchError::Closed)?, &payload)
                .map_err(|_| LaunchError::Closed)
        }

        pub(crate) fn recv_timeout(&self, timeout: Duration) -> Result<ModToHost, LaunchError> {
            self.events
                .as_ref()
                .ok_or(LaunchError::Closed)?
                .recv_timeout(timeout)
                .map_err(|error| match error {
                    mpsc::RecvTimeoutError::Timeout => LaunchError::Timeout,
                    mpsc::RecvTimeoutError::Disconnected => *self.terminal.lock().unwrap(),
                })
        }

        pub(crate) fn stderr_tail(&self) -> String {
            self.stderr
                .lock()
                .unwrap()
                .lines
                .iter()
                .map(String::as_str)
                .collect()
        }

        pub(crate) fn kill_and_reap(&mut self) -> Result<(), LaunchError> {
            self.cancel.store(true, Ordering::Release);
            self.stdin.take();
            let result = if let Some(child) = &mut self.child {
                // The unreaped child reserves this PID; its initial PGID is its PID.
                let rc = unsafe { libc::kill(-(child.id() as libc::pid_t), libc::SIGKILL) };
                let group_signaled =
                    rc == 0 || io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH);
                if child.kill().is_ok() && child.wait().is_ok() {
                    self.child = None;
                    if group_signaled {
                        Ok(())
                    } else {
                        Err(LaunchError::Cleanup)
                    }
                } else {
                    Err(LaunchError::Cleanup)
                }
            } else {
                Ok(())
            };
            let mut reader_failed = false;
            for reader in self.readers.drain(..) {
                reader_failed |= reader.join().is_err();
            }
            if reader_failed {
                return Err(LaunchError::Cleanup);
            }
            result
        }
    }

    impl Drop for RunningWorker {
        fn drop(&mut self) {
            let _ = self.kill_and_reap();
        }
    }

    // Poll gives cleanup a bounded cancellation point even if a descendant holds the pipe.
    struct Pipe<T>(T, Arc<AtomicBool>);
    impl<T: Read + AsRawFd> Read for Pipe<T> {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            let mut fd = libc::pollfd {
                fd: self.0.as_raw_fd(),
                events: libc::POLLIN,
                revents: 0,
            };
            while !self.1.load(Ordering::Acquire) {
                // SAFETY: one initialized pollfd, referencing the pipe owned by this reader.
                match unsafe { libc::poll(&mut fd, 1, POLL_MS) } {
                    0 => {}
                    -1 => {
                        let err = io::Error::last_os_error();
                        if err.kind() != io::ErrorKind::Interrupted {
                            return Err(err);
                        }
                    }
                    _ => return self.0.read(buf),
                }
            }
            Ok(0)
        }
    }

    fn read_events(
        mut source: impl Read,
        mut gate: Gate,
        id: &str,
        tx: &mpsc::SyncSender<ModToHost>,
    ) -> LaunchError {
        loop {
            let payload = match read_frame(&mut source) {
                Ok(Some(payload)) => payload,
                Ok(None) => return LaunchError::Closed,
                Err(_) => return LaunchError::Wire(ErrorCode::Protocol),
            };
            match gate.receive(ModToHost::decode(&payload)) {
                Decision::Accept(message) => {
                    if matches!(&message, ModToHost::Ready { mod_id, .. } if mod_id != id) {
                        return LaunchError::Wire(ErrorCode::Protocol);
                    }
                    match tx.try_send(message) {
                        Ok(()) => {}
                        Err(mpsc::TrySendError::Full(_)) => return LaunchError::Backpressure,
                        Err(mpsc::TrySendError::Disconnected(_)) => return LaunchError::Closed,
                    }
                }
                Decision::Discard(_) => {}
                Decision::Fatal(code) => return LaunchError::Wire(code),
            }
        }
    }

    #[derive(Default)]
    struct StderrTail {
        lines: VecDeque<String>,
        bytes: usize,
    }

    impl StderrTail {
        fn push(&mut self, line: String) {
            self.bytes += line.len();
            self.lines.push_back(line);
            while self.bytes > STDERR_RING_LIMIT {
                if let Some(line) = self.lines.pop_front() {
                    self.bytes -= line.len();
                }
            }
        }
    }

    fn drain_stderr(source: impl Read, id: &str, tail: Arc<Mutex<StderrTail>>) {
        let mut source = BufReader::new(source);
        let prefix = format!("[{id}] ");
        let max = STDERR_LINE_LIMIT - prefix.len() - 1;
        let mut line = Vec::with_capacity(max);
        let mut window = Instant::now();
        let mut retained = 0;
        let mut record = |bytes: &[u8]| {
            if window.elapsed() >= Duration::from_secs(1) {
                window = Instant::now();
                retained = 0;
            }
            if retained >= STDERR_LINES_PER_SECOND {
                return;
            }
            retained += 1;
            let text = String::from_utf8_lossy(bytes);
            let mut end = max.min(text.len());
            while !text.is_char_boundary(end) {
                end -= 1;
            }
            tail.lock()
                .unwrap()
                .push(format!("{prefix}{}\n", &text[..end]));
        };
        while let Ok(buffer) = source.fill_buf() {
            if buffer.is_empty() {
                break;
            }
            let len = buffer.len();
            for &byte in buffer {
                if byte == b'\n' {
                    record(&line);
                    line.clear();
                } else if line.len() < max {
                    line.push(byte);
                }
            }
            source.consume(len);
        }
        if !line.is_empty() {
            record(&line);
        }
    }
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;
    use crate::mod_host::process::{framing::*, protocol::*};
    use sha2::{Digest, Sha256};
    use std::{
        fs::{self, File},
        io::Write,
        os::{
            fd::FromRawFd,
            unix::{
                fs::{symlink, PermissionsExt},
                process::CommandExt,
            },
        },
        path::PathBuf,
        process::Command,
        time::Duration,
    };

    const MODE: &str = "UTSUWA_I3A_TEST_WORKER";
    const MOD_ID: &str = "fixture.worker";
    const WORKER_TEST: &str = "mod_host::process::launcher::tests::worker_child";
    const WORKER_ARGS: [&str; 3] = ["--exact", WORKER_TEST, "--nocapture"];

    #[test]
    fn worker_child() {
        let Ok(mode) = std::env::var(MODE) else {
            return;
        };
        // pre_exec preserves the real protocol stdout on fd 3; fd 1 is libtest chatter.
        let mut out = unsafe { File::from_raw_fd(3) };
        let mut input = std::io::stdin().lock();
        let hello = read_frame(&mut input).unwrap().unwrap();
        let Decode::Known(HostToMod::Hello {
            session_token,
            generation,
            ..
        }) = HostToMod::decode(&hello)
        else {
            panic!("not hello")
        };
        let pid = std::process::id();
        let pgid = unsafe { libc::getpgrp() };
        fs::write("report.json", serde_json::to_vec(&serde_json::json!({
            "pid": pid, "pgid": pgid, "cwd": std::env::current_dir().unwrap(),
            "args": std::env::args().collect::<Vec<_>>(),
            "env": std::env::vars().collect::<std::collections::BTreeMap<_,_>>(),
            "token_leaked": std::env::args().chain(std::env::vars().flat_map(|(k,v)| [k,v])).any(|v| v.contains(&session_token)),
            "token_is_hex": session_token.len() == 32 && session_token.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)),
        })).unwrap()).unwrap();
        match mode.as_str() {
            "never-ready" => {
                let _ = read_frame(&mut input);
                return;
            }
            "exit" => return,
            "garbage" => {
                out.write_all(b"oops").unwrap();
                return;
            }
            "oversized" => {
                out.write_all(&65_537u32.to_be_bytes()).unwrap();
                return;
            }
            "no-term" => {
                unsafe { libc::signal(libc::SIGTERM, libc::SIG_IGN) };
            }
            "stderr" => {
                let mut err = std::io::stderr().lock();
                let mut line = vec![b'x'; 1024];
                line.push(b'\n');
                for _ in 0..1024 {
                    err.write_all(&line).unwrap();
                }
            }
            _ => {}
        }
        let ready = ModToHost::Ready {
            protocol: 1,
            generation: if mode == "generation" {
                generation + 1
            } else {
                generation
            },
            mod_id: if mode == "id" { "other.worker" } else { MOD_ID }.into(),
            session_token: if mode == "token" {
                "0".repeat(32)
            } else {
                session_token
            },
            capabilities: if mode == "superset" {
                vec![Capability::StatusPublish]
            } else {
                vec![Capability::AudioFrames]
            },
        };
        write_frame(&mut out, &ready.encode().unwrap()).unwrap();
        if let Some(ping) = read_frame(&mut input).unwrap() {
            let Decode::Known(HostToMod::Ping { nonce }) = HostToMod::decode(&ping) else {
                panic!("not ping")
            };
            write_frame(&mut out, &ModToHost::Pong { nonce }.encode().unwrap()).unwrap();
        }
        let _ = read_frame(&mut input);
    }

    struct Fixture {
        _temp: tempfile::TempDir,
        package: PathBuf,
        data: PathBuf,
        manifest: ProcessManifest,
    }

    impl Fixture {
        fn new() -> Self {
            let temp = tempfile::tempdir().unwrap();
            let package = temp.path().join("package");
            fs::create_dir(&package).unwrap();
            fs::set_permissions(&package, fs::Permissions::from_mode(0o700)).unwrap();
            let path = package.join("worker");
            // Reuse the test ELF without modifying its permissions or copying it per test.
            fs::hard_link(std::env::current_exe().unwrap(), &path).unwrap();
            let digest = format!("{:x}", Sha256::digest(fs::read(&path).unwrap()));
            let raw = serde_json::json!({"schemaVersion":2,"kind":"process","id":MOD_ID,"version":"1.0.0",
                "hostApi":{"min":"1.0.0","max":"1.0.0"},"entry":"worker",
                "platforms":[{"os":"linux","arch":std::env::consts::ARCH,"digest":digest}],
                "capabilities":["audio.frames"],"settings":{}});
            let manifest = ProcessManifest::parse(&serde_json::to_vec(&raw).unwrap()).unwrap();
            let data = temp.path().join("data");
            Self {
                _temp: temp,
                package,
                data,
                manifest,
            }
        }

        fn start(&self, mode: &'static str) -> Result<RunningWorker, LaunchError> {
            launch_with(
                &self.manifest,
                &self.package,
                &self.data,
                7,
                Duration::from_secs(3),
                |cmd: &mut Command| {
                    cmd.args(WORKER_ARGS).env(MODE, mode);
                    unsafe {
                        cmd.pre_exec(|| {
                            if libc::dup2(1, 3) == -1 || libc::dup2(2, 1) == -1 {
                                return Err(std::io::Error::last_os_error());
                            }
                            Ok(())
                        })
                    };
                },
            )
        }

        fn report(&self) -> serde_json::Value {
            serde_json::from_slice(&fs::read(self.data.join("report.json")).unwrap()).unwrap()
        }

        fn assert_reaped(&self) {
            let report = self.report();
            assert_eq!(report["pid"], report["pgid"]);
            let pid = report["pid"].as_u64().unwrap() as libc::pid_t;
            assert!(
                !Path::new(&format!("/proc/{pid}")).exists(),
                "worker remains, including zombie state"
            );
            assert_eq!(
                unsafe { libc::waitpid(pid, std::ptr::null_mut(), libc::WNOHANG) },
                -1
            );
            assert_eq!(
                std::io::Error::last_os_error().raw_os_error(),
                Some(libc::ECHILD)
            );
        }
    }

    #[test]
    fn launch_uses_private_cwd_fixed_test_arguments_and_no_inherited_environment() {
        let f = Fixture::new();
        let mut worker = f.start("good").unwrap();
        let report = f.report();
        let entry = f.package.join("worker");
        let mut args = vec![entry.to_str().unwrap()];
        args.extend(WORKER_ARGS);
        assert_eq!(report["args"], serde_json::json!(args));
        assert_eq!(report["cwd"], serde_json::json!(f.data));
        assert_eq!(report["env"], serde_json::json!({(MODE): "good"}));
        assert_eq!(report["token_leaked"], false);
        assert_eq!(report["token_is_hex"], true);
        assert_eq!(
            fs::metadata(&f.data).unwrap().permissions().mode() & 0o777,
            0o700
        );
        worker.send(HostToMod::Ping { nonce: 42 }).unwrap();
        assert_eq!(
            worker.recv_timeout(Duration::from_secs(1)).unwrap(),
            ModToHost::Pong { nonce: 42 }
        );
        worker.kill_and_reap().unwrap();
        f.assert_reaped();
    }

    #[test]
    fn invalid_handshakes_kill_and_reap_the_worker() {
        for (mode, expected) in [
            ("token", LaunchError::Wire(ErrorCode::Protocol)),
            ("generation", LaunchError::Wire(ErrorCode::Protocol)),
            ("id", LaunchError::Wire(ErrorCode::Protocol)),
            ("superset", LaunchError::Wire(ErrorCode::Capability)),
            ("never-ready", LaunchError::Timeout),
            ("exit", LaunchError::Closed),
            ("garbage", LaunchError::Wire(ErrorCode::Protocol)),
            ("oversized", LaunchError::Wire(ErrorCode::Protocol)),
        ] {
            let f = Fixture::new();
            assert_eq!(f.start(mode).err(), Some(expected), "{mode}");
            f.assert_reaped();
        }
    }

    #[test]
    fn rejected_entries_are_not_spawned() {
        let mut f = Fixture::new();
        let platform = f.manifest.platforms.pop().unwrap();
        assert_eq!(f.start("good").err(), Some(LaunchError::Platform));
        f.manifest.platforms.push(platform);
        f.manifest.platforms[0].digest = "0".repeat(64);
        assert_eq!(f.start("good").err(), Some(LaunchError::Digest));
        f.manifest.entry = "not-executable".into();
        fs::write(f.package.join("not-executable"), b"not executable").unwrap();
        assert_eq!(f.start("good").err(), Some(LaunchError::Entry));
        symlink("worker", f.package.join("link")).unwrap();
        f.manifest.entry = "link".into();
        assert_eq!(f.start("good").err(), Some(LaunchError::Entry));
        symlink(&f.package, f.package.join("linked-dir")).unwrap();
        f.manifest.entry = "linked-dir/worker".into();
        assert_eq!(f.start("good").err(), Some(LaunchError::Entry));
        assert!(!f.data.join("report.json").exists());
    }

    #[test]
    fn symlink_and_non_private_data_directories_are_rejected() {
        let f = Fixture::new();
        symlink(&f.package, &f.data).unwrap();
        assert_eq!(f.start("good").err(), Some(LaunchError::Data));
        fs::remove_file(&f.data).unwrap();
        fs::create_dir(&f.data).unwrap();
        fs::set_permissions(&f.data, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(f.start("good").err(), Some(LaunchError::Data));
        assert!(!f.data.join("report.json").exists());
    }

    #[test]
    fn stderr_has_tagged_bounded_lines_and_tail() {
        let f = Fixture::new();
        let mut worker = f.start("stderr").unwrap();
        worker.kill_and_reap().unwrap();
        f.assert_reaped();
        let tail = worker.stderr_tail();
        assert!(!tail.is_empty() && tail.len() <= 65_536);
        assert!(tail
            .lines()
            .any(|line| line.starts_with("[fixture.worker] xxx")));
        assert!(tail
            .lines()
            .all(|line| line.starts_with("[fixture.worker] ") && line.len() <= 512));
    }

    #[test]
    fn drop_kills_and_reaps_a_worker_that_ignores_sigterm() {
        let f = Fixture::new();
        drop(f.start("no-term").unwrap());
        f.assert_reaped();
    }
}
