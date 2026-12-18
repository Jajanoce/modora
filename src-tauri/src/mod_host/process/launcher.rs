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
    Exit(WorkerExit),
}

/// Natural termination of the owned worker, observed without reaping it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum WorkerExit {
    Code(i32),
    Signal(i32),
}

#[derive(Debug)]
pub(super) struct StartupError {
    pub(super) cause: LaunchError,
    pub(super) stderr_tail: String,
    pub(super) cleanup: Option<LaunchError>,
    /// Natural exit status when the worker was already gone before ready.
    pub(super) exit: Option<WorkerExit>,
}

impl From<LaunchError> for StartupError {
    fn from(cause: LaunchError) -> Self {
        Self {
            cause,
            stderr_tail: String::new(),
            cleanup: None,
            exit: None,
        }
    }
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
            Self::Exit(_) => "E_WORKER_EXIT",
        }
    }
}

#[cfg(all(test, target_os = "linux"))]
use linux::launch_fixture;
#[cfg(target_os = "linux")]
pub(super) type RunningWorker = linux::RunningWorker;

#[cfg(target_os = "linux")]
pub(super) fn launch(
    manifest: &ProcessManifest,
    package: &Path,
    data: &Path,
    generation: u64,
) -> Result<RunningWorker, StartupError> {
    const HANDSHAKE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);
    launch_with_timeout(manifest, package, data, generation, HANDSHAKE_TIMEOUT)
}

#[cfg(target_os = "linux")]
pub(super) fn launch_with_timeout(
    manifest: &ProcessManifest,
    package: &Path,
    data: &Path,
    generation: u64,
    timeout: std::time::Duration,
) -> Result<RunningWorker, StartupError> {
    linux::launch_with(manifest, package, data, generation, timeout)
}

#[cfg(not(target_os = "linux"))]
pub(super) enum RunningWorker {}

#[cfg(not(target_os = "linux"))]
pub(super) fn launch(
    _: &ProcessManifest,
    _: &Path,
    _: &Path,
    _: u64,
) -> Result<RunningWorker, StartupError> {
    Err(LaunchError::Unsupported.into())
}

#[cfg(target_os = "linux")]
mod linux {
    use super::{
        super::{
            broker::{filter_inbound, observe_inbound, LeaseGate},
            framing::*,
            protocol::*,
        },
        *,
    };
    use sha2::{Digest, Sha256};
    use std::{
        cell::Cell,
        collections::VecDeque,
        fs::{self, DirBuilder, OpenOptions},
        io::{self, BufRead, BufReader, Read, Write},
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
    const SEND_TIMEOUT: Duration = Duration::from_millis(500);

    #[cfg(test)]
    pub(super) fn launch_fixture(
        manifest: &ProcessManifest,
        package: &Path,
        data: &Path,
        generation: u64,
        timeout: Duration,
        configure: impl FnOnce(&mut Command),
    ) -> Result<RunningWorker, StartupError> {
        let (entry, token, approved) = prepare(manifest, package, data)?;
        let mut cmd = worker_command(&entry, data);
        configure(&mut cmd);
        start_command(
            cmd,
            manifest.id.clone(),
            generation,
            token,
            approved,
            timeout,
        )
    }

    pub(super) fn launch_with(
        manifest: &ProcessManifest,
        package: &Path,
        data: &Path,
        generation: u64,
        timeout: Duration,
    ) -> Result<RunningWorker, StartupError> {
        let (entry, token, approved) = prepare(manifest, package, data)?;
        let cmd = worker_command(&entry, data);
        start_command(
            cmd,
            manifest.id.clone(),
            generation,
            token,
            approved,
            timeout,
        )
    }

    fn prepare(
        manifest: &ProcessManifest,
        package: &Path,
        data: &Path,
    ) -> Result<Prepared, LaunchError> {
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
        Ok((entry, token, approved))
    }

    type Prepared = (PathBuf, String, Vec<Capability>);

    fn worker_command(entry: &Path, data: &Path) -> Command {
        let mut cmd = Command::new(entry);
        cmd.env_clear()
            .current_dir(data)
            .process_group(0)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        cmd
    }

    fn start_command(
        mut cmd: Command,
        id: String,
        generation: u64,
        token: String,
        approved: Vec<Capability>,
        timeout: Duration,
    ) -> Result<RunningWorker, StartupError> {
        let child = cmd.spawn().map_err(|_| LaunchError::Spawn)?;
        let mut worker = RunningWorker::new(child);
        if let Err(cause) = worker.handshake(id, generation, token, approved, timeout) {
            // EOF can arrive just before the exit is visible: wait, bounded by
            // the handshake timeout, for the status the worker already committed.
            if matches!(cause, LaunchError::Closed) {
                let _ = worker.wait_exited(timeout);
            }
            let exit = worker.exit_status();
            let cleanup = worker.kill_and_reap().err();
            return Err(StartupError {
                cause,
                stderr_tail: worker.stderr_tail(),
                cleanup,
                exit,
            });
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
        terminal: Arc<Mutex<Option<LaunchError>>>,
        send_error: Option<LaunchError>,
        stderr: Arc<Mutex<StderrTail>>,
        cancel: Arc<AtomicBool>,
        readers: Vec<JoinHandle<()>>,
        capabilities: Vec<Capability>,
        lease_filter: Arc<Mutex<LeaseGate>>,
        revoke_written_at: Option<Instant>,
    }

    impl RunningWorker {
        fn new(mut child: Child) -> Self {
            Self {
                stdin: child.stdin.take(),
                child: Some(child),
                events: None,
                terminal: Arc::default(),
                send_error: None,
                stderr: Arc::default(),
                cancel: Arc::default(),
                readers: Vec::new(),
                capabilities: Vec::new(),
                lease_filter: Arc::default(),
                revoke_written_at: None,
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
            let stdin = self.stdin.as_ref().ok_or(LaunchError::Spawn)?;
            // SAFETY: the worker owns this pipe FD; only the host end becomes nonblocking.
            if unsafe { libc::fcntl(stdin.as_raw_fd(), libc::F_SETFL, libc::O_NONBLOCK) } == -1 {
                return Err(LaunchError::Spawn);
            }
            let child = self.child.as_mut().ok_or(LaunchError::Closed)?;
            let stdout = child.stdout.take().ok_or(LaunchError::Spawn)?;
            // SAFETY: stdout is the owned host pipe endpoint and must never block
            // while the read snapshot is ordered against the write barrier.
            if unsafe { libc::fcntl(stdout.as_raw_fd(), libc::F_SETFL, libc::O_NONBLOCK) } == -1 {
                return Err(LaunchError::Spawn);
            }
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
                    .spawn(move || {
                        drain_stderr(Pipe(stderr, stop, STDERR_RING_LIMIT, None), &label, log)
                    })
                    .map_err(|_| LaunchError::Spawn)?,
            );
            let filter = Arc::clone(&self.lease_filter);
            let (terminal, stop, echo) = (
                Arc::clone(&self.terminal),
                Arc::clone(&self.cancel),
                token.clone(),
            );
            self.readers.push(
                thread::Builder::new()
                    .spawn(move || {
                        let last_read = Cell::new(ReadStamp::default());
                        let result = read_events(
                            Pipe(stdout, stop, 0, Some((&filter, &last_read))),
                            Gate::new(generation, echo, approved),
                            &id,
                            &tx,
                            &filter,
                            &last_read,
                        );
                        // `tx` is owned by this closure and outlives cause publication.
                        terminal.lock().unwrap().get_or_insert(result);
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

        pub(crate) fn lease_filter(&mut self, filter: LeaseGate) {
            *self.lease_filter.lock().unwrap() = filter;
        }

        pub(crate) fn observed_ack(&self, epoch: u64) -> Option<Instant> {
            self.lease_filter.lock().unwrap().ack_time(epoch)
        }

        pub(crate) fn revoke_written_at(&self) -> Option<Instant> {
            self.revoke_written_at
        }

        pub(crate) fn negotiated_audio(&self) -> bool {
            self.capabilities.contains(&Capability::AudioFrames)
        }

        pub(crate) fn send(&mut self, message: HostToMod) -> Result<(), LaunchError> {
            if let Some(cause) = self.terminal.lock().unwrap().or(self.send_error) {
                return Err(cause);
            }
            if message
                .required_capability()
                .is_some_and(|cap| !self.capabilities.contains(&cap))
            {
                return Err(LaunchError::Wire(ErrorCode::Capability));
            }
            let payload = message.encode().map_err(LaunchError::Wire)?;
            let mut frame = Vec::new();
            write_frame(&mut frame, &payload)
                .map_err(|_| LaunchError::Wire(ErrorCode::Protocol))?;
            let stdin = self.stdin.as_mut().ok_or(LaunchError::Closed)?;
            if matches!(message, HostToMod::LeaseRevoked { .. }) {
                *self.lease_filter.lock().unwrap() = LeaseGate::None;
                self.revoke_written_at = None;
            }
            if let Err(cause) = send_frame(stdin, &frame, &self.terminal, &self.cancel) {
                self.stdin.take(); // A partial frame cannot be retried.
                                   // Close only the write side: stdout still owns queued replies and its terminal cause.
                self.send_error = Some(cause);
                return Err(cause);
            }
            if let HostToMod::LeaseRevoked { lease, .. } = message {
                // Fail closed: an immediate ack observed before write completion is
                // stale and can cost a restart. This orders observations, not emissions.
                let mut filter = self.lease_filter.lock().unwrap();
                *filter = LeaseGate::Pending(lease);
                self.revoke_written_at = Some(Instant::now());
            }
            Ok(())
        }

        pub(crate) fn recv_timeout(&self, timeout: Duration) -> Result<ModToHost, LaunchError> {
            self.events
                .as_ref()
                .ok_or(LaunchError::Closed)?
                .recv_timeout(timeout)
                .map_err(|error| match error {
                    mpsc::RecvTimeoutError::Timeout => LaunchError::Timeout,
                    mpsc::RecvTimeoutError::Disconnected => {
                        self.terminal.lock().unwrap().unwrap_or(LaunchError::Closed)
                    }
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

        /// Natural exit status, sampled without reaping so the owned PID/PGID
        /// stays valid until the group has been cleaned up.
        pub(crate) fn exit_status(&self) -> Option<WorkerExit> {
            let child = self.child.as_ref()?;
            let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
            let flags = libc::WEXITED | libc::WNOHANG | libc::WNOWAIT;
            let rc = unsafe { libc::waitid(libc::P_PID, child.id(), &mut info, flags) };
            if rc != 0 || unsafe { info.si_pid() } == 0 {
                return None;
            }
            match info.si_code {
                libc::CLD_EXITED => Some(WorkerExit::Code(unsafe { info.si_status() })),
                libc::CLD_KILLED | libc::CLD_DUMPED => {
                    Some(WorkerExit::Signal(unsafe { info.si_status() }))
                }
                _ => None,
            }
        }

        pub(crate) fn wait_exited(&self, timeout: Duration) -> Result<bool, LaunchError> {
            let child = self.child.as_ref().ok_or(LaunchError::Closed)?;
            let start = Instant::now();
            loop {
                // WNOWAIT preserves the owned PID/PGID until group cleanup.
                let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
                let flags = libc::WEXITED | libc::WNOHANG | libc::WNOWAIT;
                let rc = unsafe { libc::waitid(libc::P_PID, child.id(), &mut info, flags) };
                if rc == 0 && unsafe { info.si_pid() } != 0 {
                    return Ok(true);
                }
                if rc < 0 && io::Error::last_os_error().kind() != io::ErrorKind::Interrupted {
                    return Err(LaunchError::Cleanup);
                }
                let remaining = timeout.saturating_sub(start.elapsed());
                if remaining.is_zero() {
                    return Ok(false);
                }
                thread::sleep(remaining.min(Duration::from_millis(10)));
            }
        }

        pub(crate) fn terminate_group(&self) -> Result<(), LaunchError> {
            let child = self.child.as_ref().ok_or(LaunchError::Closed)?;
            signal_group(child, libc::SIGTERM)
        }

        pub(crate) fn kill_and_reap(&mut self) -> Result<(), LaunchError> {
            self.events.take(); // Unblock a reader waiting on the bounded FIFO.
            self.stdin.take();
            let result = if let Some(child) = &mut self.child {
                let group_signaled = signal_group(child, libc::SIGKILL).is_ok();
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
            self.cancel.store(true, Ordering::Release);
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

    fn signal_group(child: &Child, signal: libc::c_int) -> Result<(), LaunchError> {
        // The unreaped child reserves this PID; its initial PGID is its PID.
        let rc = unsafe { libc::kill(-(child.id() as libc::pid_t), signal) };
        if rc == 0 || io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH) {
            Ok(())
        } else {
            Err(LaunchError::Cleanup)
        }
    }

    impl Drop for RunningWorker {
        fn drop(&mut self) {
            let _ = self.kill_and_reap();
        }
    }

    fn send_frame(
        stdin: &mut ChildStdin,
        mut bytes: &[u8],
        terminal: &Mutex<Option<LaunchError>>,
        cancelled: &AtomicBool,
    ) -> Result<(), LaunchError> {
        let deadline = Instant::now() + SEND_TIMEOUT;
        let mut fd = libc::pollfd {
            fd: stdin.as_raw_fd(),
            events: libc::POLLOUT,
            revents: 0,
        };
        while !bytes.is_empty() {
            if let Some(cause) = *terminal.lock().unwrap() {
                return Err(cause);
            }
            if cancelled.load(Ordering::Acquire) {
                return Err(LaunchError::Closed);
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(LaunchError::Timeout);
            }
            match stdin.write(bytes) {
                Ok(0) => return Err(LaunchError::Closed),
                Ok(n) => bytes = &bytes[n..],
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                    let ms = remaining.as_millis().clamp(1, POLL_MS as u128) as i32;
                    // SAFETY: one initialized pollfd for the owned pipe FD.
                    if unsafe { libc::poll(&mut fd, 1, ms) } < 0
                        && io::Error::last_os_error().kind() != io::ErrorKind::Interrupted
                    {
                        return Err(LaunchError::Closed);
                    }
                }
                Err(_) => return Err(LaunchError::Closed),
            }
        }
        Ok(())
    }

    // Poll gives cleanup a bounded cancellation point even if a descendant holds the pipe.
    #[derive(Clone, Copy, Debug)]
    struct ReadMark {
        filter: LeaseGate,
        at: Instant,
    }

    /// One frame is assembled from several reads: the origin is the first read
    /// that returned bytes and `changed` records a later fragment read under a
    /// different filter. The stamp is reset before every frame, so the final
    /// fragment can never stand in for the origin of a frame that started
    /// before a revoke fence.
    #[derive(Clone, Copy, Default)]
    struct ReadStamp {
        origin: Option<ReadMark>,
        last: Option<ReadMark>,
        changed: bool,
    }

    impl ReadStamp {
        fn record(&mut self, filter: LeaseGate, at: Instant) {
            match self.origin {
                None => self.origin = Some(ReadMark { filter, at }),
                Some(origin) if !same_filter(origin.filter, filter) => self.changed = true,
                Some(_) => {}
            }
            self.last = Some(ReadMark { filter, at });
        }

        /// Admission sees the origin filter and the completion time only while
        /// every fragment shared one filter; otherwise the frame reports
        /// `LeaseGate::None`, which fails closed for an acknowledgement.
        fn admitted(self) -> (LeaseGate, Instant) {
            let (Some(origin), Some(last)) = (self.origin, self.last) else {
                return (LeaseGate::None, Instant::now());
            };
            if self.changed || !same_filter(origin.filter, last.filter) {
                return (LeaseGate::None, last.at);
            }
            (origin.filter, last.at)
        }
    }

    // `LeaseGate` belongs to the broker and has no `PartialEq`: variant and
    // epoch are what admission can distinguish; the ack instant it carries is
    // not part of the filter state.
    fn same_filter(a: LeaseGate, b: LeaseGate) -> bool {
        match (a, b) {
            (LeaseGate::None, LeaseGate::None) => true,
            (LeaseGate::Active(x), LeaseGate::Active(y))
            | (LeaseGate::Pending(x), LeaseGate::Pending(y))
            | (LeaseGate::Resuming(x), LeaseGate::Resuming(y))
            | (LeaseGate::Acked(x, _), LeaseGate::Acked(y, _)) => x == y,
            _ => false,
        }
    }

    type ReadObserver<'a> = (&'a Mutex<LeaseGate>, &'a Cell<ReadStamp>);
    struct Pipe<'a, T>(T, Arc<AtomicBool>, usize, Option<ReadObserver<'a>>);
    impl<T: Read + AsRawFd> Read for Pipe<'_, T> {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            let mut fd = libc::pollfd {
                fd: self.0.as_raw_fd(),
                events: libc::POLLIN,
                revents: 0,
            };
            loop {
                let cancelled = self.1.load(Ordering::Acquire);
                if cancelled && self.2 == 0 {
                    return Ok(0);
                }
                let timeout = if cancelled { 0 } else { POLL_MS };
                // SAFETY: one initialized pollfd, referencing the pipe owned by this reader.
                match unsafe { libc::poll(&mut fd, 1, timeout) } {
                    0 if cancelled => return Ok(0),
                    0 => {}
                    -1 => {
                        let err = io::Error::last_os_error();
                        if err.kind() != io::ErrorKind::Interrupted {
                            return Err(err);
                        }
                    }
                    _ if cancelled => {
                        // Salvage already buffered stderr without waiting for an escaped writer.
                        let limit = buf.len().min(self.2);
                        let n = self.0.read(&mut buf[..limit])?;
                        self.2 -= n;
                        return Ok(n);
                    }
                    _ => {
                        let Some((filter, stamp)) = self.3 else {
                            return self.0.read(buf);
                        };
                        let filter = filter.lock().unwrap();
                        // Only the nonblocking read and its snapshot are serialized;
                        // poll, frame reassembly, decode and queue delivery are not.
                        match self.0.read(buf) {
                            Ok(n) => {
                                if n != 0 {
                                    let mut frame = stamp.get();
                                    frame.record(*filter, Instant::now());
                                    stamp.set(frame);
                                }
                                return Ok(n);
                            }
                            Err(err) if err.kind() == io::ErrorKind::WouldBlock => continue,
                            other => return other,
                        }
                    }
                }
            }
        }
    }

    fn admit_frame(
        gate: &mut Gate,
        filter: &mut LeaseGate,
        msg: Decode<ModToHost>,
        read: (LeaseGate, Instant),
    ) -> Decision {
        if let Decode::Known(ModToHost::LeaseReleased { lease }) = &msg {
            if !matches!(read.0, LeaseGate::Pending(epoch) if epoch == *lease) {
                // Do not overwrite the newer filter when counting a stale receipt.
                return filter_inbound(gate, LeaseGate::None, msg);
            }
        }
        observe_inbound(gate, filter, msg, read.1)
    }

    fn read_events(
        mut source: impl Read,
        mut gate: Gate,
        id: &str,
        tx: &mpsc::SyncSender<ModToHost>,
        filter: &Mutex<LeaseGate>,
        last_read: &Cell<ReadStamp>,
    ) -> LaunchError {
        loop {
            last_read.set(ReadStamp::default());
            let payload = match read_frame(&mut source) {
                Ok(Some(payload)) => payload,
                Ok(None) => return LaunchError::Closed,
                Err(_) => return LaunchError::Wire(ErrorCode::Protocol),
            };
            let decision = {
                let mut filter = filter.lock().unwrap();
                admit_frame(
                    &mut gate,
                    &mut filter,
                    ModToHost::decode(&payload),
                    last_read.get().admitted(),
                )
            };
            match decision {
                Decision::Accept(message) => {
                    if matches!(&message, ModToHost::Ready { mod_id, .. } if mod_id != id) {
                        return LaunchError::Wire(ErrorCode::Protocol);
                    }
                    if tx.send(message).is_err() {
                        return LaunchError::Closed;
                    }
                }
                Decision::Discard(_) => {}
                Decision::Fatal(code) => return LaunchError::Wire(code),
            }
        }
    }

    #[test]
    fn a_release_read_before_the_barrier_stays_stale_if_admission_is_delayed() {
        let token = "0".repeat(32);
        let mut gate = Gate::new(7, token.clone(), vec![Capability::AudioFrames]);
        let ready = ModToHost::Ready {
            protocol: 1,
            mod_id: "fixture.worker".into(),
            generation: 7,
            session_token: token,
            capabilities: vec![Capability::AudioFrames],
        };
        assert!(matches!(
            gate.receive(Decode::Known(ready)),
            Decision::Accept(_)
        ));
        let at = Instant::now();
        let mut post_write = LeaseGate::Pending(1);
        let release = || Decode::Known(ModToHost::LeaseReleased { lease: 1 });
        // The frame was read, then the reader lost its turn before admission.
        assert!(matches!(
            admit_frame(&mut gate, &mut post_write, release(), (LeaseGate::None, at)),
            Decision::Discard(_)
        ));
        assert!(post_write.ack_time(1).is_none());
        assert!(matches!(
            admit_frame(
                &mut gate,
                &mut post_write,
                release(),
                (LeaseGate::Pending(1), at)
            ),
            Decision::Accept(_)
        ));
        assert_eq!(post_write.ack_time(1), Some(at));
    }

    #[test]
    fn an_ack_split_across_the_revoke_fence_cannot_borrow_the_final_fragment() {
        use std::os::unix::net::UnixStream;

        // The script advances only after the reader consumed the previous chunk.
        fn consumed(fd: std::os::fd::RawFd) {
            let mut poll = libc::pollfd {
                fd,
                events: libc::POLLIN,
                revents: 0,
            };
            let deadline = Instant::now() + Duration::from_secs(5);
            loop {
                // SAFETY: one initialized pollfd for this test's own socket.
                match unsafe { libc::poll(&mut poll, 1, 0) } {
                    0 => return,
                    ready if ready > 0 => assert!(
                        Instant::now() < deadline,
                        "the reader did not consume the scripted chunk"
                    ),
                    _ => panic!("poll failed"),
                }
                thread::sleep(Duration::from_millis(1));
            }
        }

        fn wire(message: &ModToHost) -> Vec<u8> {
            let mut bytes = Vec::new();
            write_frame(&mut bytes, &message.encode().unwrap()).unwrap();
            bytes
        }

        let (mut script, source) = UnixStream::pair().unwrap();
        source.set_nonblocking(true).unwrap();
        let fd = source.as_raw_fd();
        let filter = Arc::new(Mutex::new(LeaseGate::Active(1)));
        let (tx, events) = mpsc::sync_channel(4);
        let reader = {
            let filter = Arc::clone(&filter);
            thread::spawn(move || {
                let stamp = Cell::new(ReadStamp::default());
                read_events(
                    Pipe(source, Arc::default(), 0, Some((&filter, &stamp))),
                    Gate::new(7, "0".repeat(32), vec![Capability::AudioFrames]),
                    "fixture.worker",
                    &tx,
                    &filter,
                    &stamp,
                )
            })
        };

        let ready = ModToHost::Ready {
            protocol: 1,
            mod_id: "fixture.worker".into(),
            generation: 7,
            session_token: "0".repeat(32),
            capabilities: vec![Capability::AudioFrames],
        };
        script.write_all(&wire(&ready)).unwrap();
        consumed(fd);

        // The ack starts before the revoke fence: only its first byte is read
        // while the filter still describes the previous lease state.
        let stale = wire(&ModToHost::LeaseReleased { lease: 1 });
        script.write_all(&stale[..1]).unwrap();
        consumed(fd);
        *filter.lock().unwrap() = LeaseGate::Pending(1);
        let fence = Instant::now();
        script.write_all(&stale[1..]).unwrap();

        // A wrong epoch is stale too, and unrelated inbound still flows.
        script
            .write_all(&wire(&ModToHost::LeaseReleased { lease: 2 }))
            .unwrap();
        script
            .write_all(&wire(&ModToHost::Pong { nonce: 9 }))
            .unwrap();
        // A fully post-fence acknowledgement of the pending epoch is fresh.
        script
            .write_all(&wire(&ModToHost::LeaseReleased { lease: 1 }))
            .unwrap();
        drop(script);

        assert_eq!(reader.join().unwrap(), LaunchError::Closed);
        assert_eq!(
            events.into_iter().collect::<Vec<_>>(),
            vec![
                ready,
                ModToHost::Pong { nonce: 9 },
                ModToHost::LeaseReleased { lease: 1 },
            ]
        );
        let ack = filter
            .lock()
            .unwrap()
            .ack_time(1)
            .expect("a fully post-fence acknowledgement must be confirmed");
        assert!(ack >= fence);
    }

    #[test]
    fn a_full_queue_preserves_the_ready_then_event_order() {
        let (tx, rx) = mpsc::sync_channel(1);
        let ready = ModToHost::Ready {
            protocol: 1,
            mod_id: "fixture.worker".into(),
            generation: 7,
            session_token: "0".repeat(32),
            capabilities: vec![],
        };
        let pong = ModToHost::Pong { nonce: 9 };
        let mut bytes = Vec::new();
        for message in [&ready, &pong] {
            write_frame(&mut bytes, &message.encode().unwrap()).unwrap();
        }
        let (at_backlog, wait_backlog) = mpsc::sync_channel(0);
        let (finished, wait_finished) = mpsc::channel();
        let reader = thread::spawn(move || {
            let mut input = bytes.as_slice();
            let offset = input.len() - pong.encode().unwrap().len() - 4;
            let (first, rest) = input.split_at(offset);
            input = rest;
            let source = first.chain(NotifyOnRead(input, Some(at_backlog)));
            let cause = read_events(
                source,
                Gate::new(7, "0".repeat(32), vec![]),
                "fixture.worker",
                &tx,
                &Mutex::default(),
                &Cell::new(ReadStamp::default()),
            );
            finished.send(cause).unwrap();
        });
        wait_backlog.recv_timeout(Duration::from_secs(1)).unwrap();
        assert_eq!(
            wait_finished.recv_timeout(Duration::from_millis(100)),
            Err(mpsc::RecvTimeoutError::Timeout)
        );
        assert_eq!(rx.recv_timeout(Duration::from_secs(1)), Ok(ready));
        assert_eq!(
            rx.recv_timeout(Duration::from_secs(1)),
            Ok(ModToHost::Pong { nonce: 9 })
        );
        assert_eq!(
            wait_finished.recv_timeout(Duration::from_secs(1)),
            Ok(LaunchError::Closed)
        );
        reader.join().unwrap();
    }

    #[cfg(test)]
    struct NotifyOnRead<'a>(&'a [u8], Option<mpsc::SyncSender<()>>);

    #[cfg(test)]
    impl Read for NotifyOnRead<'_> {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            if let Some(signal) = self.1.take() {
                let _ = signal.send(());
            }
            self.0.read(buf)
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
        let max = STDERR_LINE_LIMIT.saturating_sub(prefix.len() + 1);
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
pub(in crate::mod_host::process) mod tests {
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
    const MOD_ID_ENV: &str = "UTSUWA_I3A_TEST_MOD_ID";
    const WORKER_TEST: &str = "mod_host::process::launcher::tests::worker_child";
    const WORKER_ARGS: [&str; 3] = ["--exact", WORKER_TEST, "--nocapture"];

    fn wake_detected(lease: u64, engine: &str, ts_ms: u64) -> ModToHost {
        ModToHost::WakeDetected {
            lease,
            engine: engine.into(),
            score: 0.5,
            ts_ms,
        }
    }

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
            "pid": pid, "pgid": pgid, "generation": generation, "cwd": std::env::current_dir().unwrap(),
            "args": std::env::args().collect::<Vec<_>>(),
            "env": std::env::vars().collect::<std::collections::BTreeMap<_,_>>(),
            "token_leaked": std::env::args().chain(std::env::vars().flat_map(|(k,v)| [k,v])).any(|v| v.contains(&session_token)),
            "token_is_hex": session_token.len() == 32 && session_token.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)),
        })).unwrap()).unwrap();
        if let Some(code) = mode.strip_prefix("exit-before-ready-") {
            std::process::exit(code.parse().unwrap());
        }
        match mode.as_str() {
            "startup-diagnostic" => {
                std::io::stderr()
                    .write_all(b"worker configuration missing\n")
                    .unwrap();
                return;
            }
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
            "no-term" | "supervisor-kill" => {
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
            mod_id: if mode == "id" {
                "other.worker".into()
            } else {
                std::env::var(MOD_ID_ENV).unwrap_or_else(|_| MOD_ID.into())
            },
            session_token: if mode == "token" {
                "0".repeat(32)
            } else {
                session_token
            },
            capabilities: if (mode.starts_with("conversation") && mode != "conversation-denied")
                || (mode.starts_with("wake") && mode != "wake-no-intent")
            {
                vec![
                    Capability::AudioFrames,
                    Capability::StatusPublish,
                    Capability::ConversationIntent,
                ]
            } else if matches!(mode.as_str(), "conversation-denied" | "wake-no-intent") {
                vec![Capability::AudioFrames, Capability::StatusPublish]
            } else if matches!(mode.as_str(), "superset" | "supervisor-status") {
                vec![Capability::StatusPublish]
            } else {
                vec![Capability::AudioFrames]
            },
        };
        write_frame(&mut out, &ready.encode().unwrap()).unwrap();
        if mode == "supervisor-eof" {
            return;
        }
        if let Some(code) = mode.strip_prefix("exit-after-ready-") {
            std::process::exit(code.parse().unwrap());
        }
        if mode == "signal-after-ready" {
            unsafe { libc::raise(libc::SIGTERM) };
            unreachable!("default SIGTERM disposition terminates the fixture");
        }
        if matches!(mode.as_str(), "eof-after-ready" | "invalid-after-ready") {
            if mode == "invalid-after-ready" {
                out.write_all(b"oops").unwrap();
            }
            drop(out);
            let _ = read_frame(&mut input);
            return;
        }
        if mode == "stalled-input" {
            loop {
                unsafe { libc::pause() };
            }
        }
        if mode.starts_with("supervisor-") {
            if mode == "supervisor-crash" {
                // A crashing worker exits non-zero; exit 0 is a clean stop now.
                std::process::exit(1);
            }
            while let Some(payload) = read_frame(&mut input).unwrap() {
                match HostToMod::decode(&payload) {
                    Decode::Known(HostToMod::Quit {}) => {
                        fs::write("quit-received", b"quit").unwrap();
                        if let Some(code) = mode.strip_prefix("supervisor-quit-exit-") {
                            std::process::exit(code.parse().unwrap());
                        }
                        if !matches!(mode.as_str(), "supervisor-term" | "supervisor-kill") {
                            return;
                        }
                    }
                    Decode::Known(HostToMod::Ping { nonce }) if mode != "supervisor-mute" => {
                        if mode == "supervisor-wire-error" {
                            write_frame(
                                &mut out,
                                &ModToHost::Error {
                                    code: ErrorCode::AudioDevice,
                                }
                                .encode()
                                .unwrap(),
                            )
                            .unwrap();
                        }
                        if mode == "supervisor-status" {
                            let state = match nonce {
                                1 => Status::Listening,
                                2 => Status::Paused,
                                _ => Status::Stopped,
                            };
                            write_frame(&mut out, &ModToHost::Status { state }.encode().unwrap())
                                .unwrap();
                        }
                        write_frame(&mut out, &ModToHost::Pong { nonce }.encode().unwrap())
                            .unwrap();
                    }
                    _ => {}
                }
            }
            return;
        }
        if mode == "microphone" || mode == "microphone-closed" {
            // Only `audio.frames` is negotiated here, so the grant is recorded on
            // disk instead of publishing a status this worker may not send.
            if mode == "microphone-closed" {
                while let Some(payload) = read_frame(&mut input).unwrap() {
                    if matches!(
                        HostToMod::decode(&payload),
                        Decode::Known(HostToMod::LeaseGranted { .. })
                    ) {
                        fs::write("granted", b"granted").unwrap();
                        break;
                    }
                }
                // Close only the read end; stdout stays open for the diagnostic.
                // SAFETY: fd 0 is this fixture's own protocol stdin; it is not reused.
                unsafe { libc::close(0) };
                fs::write("input-closed", b"closed").unwrap();
                std::thread::sleep(std::time::Duration::from_millis(300));
                return;
            }
            let mut emit =
                |message: ModToHost| write_frame(&mut out, &message.encode().unwrap()).unwrap();
            while let Some(payload) = read_frame(&mut input).unwrap() {
                let Decode::Known(command) = HostToMod::decode(&payload) else {
                    panic!("fixture command")
                };
                match command {
                    HostToMod::LeaseGranted { .. } => fs::write("granted", b"granted").unwrap(),
                    HostToMod::LeaseRevoked { lease, .. } => {
                        emit(ModToHost::LeaseReleased { lease })
                    }
                    HostToMod::Ping { nonce } => emit(ModToHost::Pong { nonce }),
                    HostToMod::Quit {} => return,
                    _ => {}
                }
            }
            return;
        }
        if mode.starts_with("wake") {
            let mut epoch = 0;
            let handoff_fixture = mode.starts_with("wake-handoff");
            let mut wake_emitted = 0u32;
            let mut capture_count = 0u32;
            while let Some(payload) = read_frame(&mut input).unwrap() {
                let Decode::Known(command) = HostToMod::decode(&payload) else {
                    panic!("fixture command")
                };
                let mut emit =
                    |message: ModToHost| write_frame(&mut out, &message.encode().unwrap()).unwrap();
                match command {
                    HostToMod::LeaseGranted { lease, .. } => {
                        epoch = lease;
                        fs::write("wake-granted", lease.to_string()).unwrap();
                        emit(ModToHost::Status {
                            state: Status::Listening,
                        });
                        // Handoff fixtures emit their single wake detection on
                        // the first (wake-only) grant and never simulate a
                        // second wake at a fresh normal grant.
                        if !handoff_fixture || wake_emitted == 0 {
                            emit(wake_detected(lease, "fixture", lease));
                            wake_emitted += 1;
                            if handoff_fixture {
                                fs::write("wake-emitted", wake_emitted.to_string()).unwrap();
                            }
                            if mode == "wake-duplicate" || mode == "wake-handoff-duplicate" {
                                emit(wake_detected(lease, "fixture", lease + 100));
                                if handoff_fixture {
                                    wake_emitted += 1;
                                    fs::write("wake-emitted", wake_emitted.to_string()).unwrap();
                                }
                            }
                        }
                    }
                    HostToMod::Capture {} => {
                        fs::write("capture-received", epoch.to_string()).unwrap();
                        if handoff_fixture {
                            capture_count += 1;
                            fs::write("capture-count", capture_count.to_string()).unwrap();
                        }
                        emit(ModToHost::ProposeTranscript {
                            lease: epoch,
                            text: "  wake capture  ".into(),
                            confidence: 0.75,
                        });
                    }
                    HostToMod::LeaseRevoked { lease, .. } => {
                        fs::write("lease-revoked", lease.to_string()).unwrap();
                        emit(wake_detected(lease, "stale", lease + 500));
                        emit(ModToHost::ProposeTranscript {
                            lease,
                            text: "stale wake transcript".into(),
                            confidence: 0.1,
                        });
                        emit(ModToHost::RequestTurn { lease });
                        emit(ModToHost::LeaseReleased { lease });
                    }
                    HostToMod::Ping { nonce } => emit(ModToHost::Pong { nonce }),
                    HostToMod::Quit {} => return,
                    _ => {}
                }
            }
            return;
        }
        if mode.starts_with("conversation") {
            let mut epoch = 0;
            let mut released = None;
            let mut cancelled = false;
            let invalidation =
                matches!(mode.as_str(), "conversation-cancel" | "conversation-guard");
            while let Some(payload) = read_frame(&mut input).unwrap() {
                let Decode::Known(command) = HostToMod::decode(&payload) else {
                    panic!("fixture command")
                };
                let mut emit =
                    |message: ModToHost| write_frame(&mut out, &message.encode().unwrap()).unwrap();
                match command {
                    HostToMod::LeaseGranted { lease, .. } => {
                        epoch = lease;
                        emit(ModToHost::Status {
                            state: Status::Listening,
                        });
                        emit(ModToHost::WakeDetected {
                            lease,
                            engine: "fixture".into(),
                            score: 0.5,
                            ts_ms: lease,
                        });
                    }
                    HostToMod::Capture {} if invalidation && !cancelled => {
                        cancelled = true;
                        emit(ModToHost::Status {
                            state: Status::Capturing,
                        });
                        if mode == "conversation-cancel" {
                            // The user cancels while the capture is still in flight.
                            emit(ModToHost::CancelOwnRequest { lease: epoch });
                        }
                    }
                    HostToMod::Capture {} => {
                        for _ in 0..2 {
                            emit(ModToHost::ProposeTranscript {
                                lease: epoch,
                                text: "  synthetic transcript  ".into(),
                                confidence: 0.75,
                            });
                        }
                    }
                    HostToMod::Pause {} => emit(ModToHost::Status {
                        state: Status::Paused,
                    }),
                    HostToMod::Resume {} => emit(ModToHost::Status {
                        state: Status::Listening,
                    }),
                    HostToMod::LeaseRevoked { lease, reason } => {
                        fs::write("lease-revoked", lease.to_string()).unwrap();
                        if mode == "conversation" {
                            assert_eq!(reason, RevokeReason::Tts);
                            released = Some(lease);
                            emit(ModToHost::RequestTurn { lease }); // Revoked work is stale.
                            // A late transcript of the revoked epoch is fenced too.
                            emit(ModToHost::ProposeTranscript {
                                lease,
                                text: "stale tts transcript".into(),
                                confidence: 0.1,
                            });
                        } else {
                            // Invalidation rotates the epoch with STT. This late
                            // transcript is written after the host's revoke barrier.
                            assert_eq!(reason, RevokeReason::Stt);
                            emit(ModToHost::ProposeTranscript {
                                lease,
                                text: "stale transcript".into(),
                                confidence: 0.1,
                            });
                            if mode == "conversation-guard" {
                                released = Some(lease); // Ack on the next Ping.
                            } else {
                                emit(ModToHost::LeaseReleased { lease });
                            }
                        }
                    }
                    HostToMod::Ping { nonce } => {
                        if let Some(lease) = released.take() {
                            fs::write("lease-ack", lease.to_string()).unwrap();
                            emit(ModToHost::LeaseReleased { lease });
                        }
                        emit(ModToHost::Pong { nonce });
                    }
                    HostToMod::Quit {} => return,
                    _ => {}
                }
            }
            return;
        }
        if mode.starts_with("lease-ack-") {
            while let Some(msg) = read_frame(&mut input).unwrap() {
                let Decode::Known(msg) = HostToMod::decode(&msg) else {
                    panic!("fixture input")
                };
                match msg {
                    HostToMod::LeaseGranted { lease, .. } if mode == "lease-ack-early" => {
                        write_frame(
                            &mut out,
                            &ModToHost::LeaseReleased { lease }.encode().unwrap(),
                        )
                        .unwrap();
                    }
                    HostToMod::Ping { nonce } => {
                        // Pong fences stdout after the preceding frame, without a sleep.
                        if mode == "lease-ack-after" && nonce == 2 {
                            write_frame(
                                &mut out,
                                &ModToHost::LeaseReleased { lease: 1 }.encode().unwrap(),
                            )
                            .unwrap();
                        }
                        write_frame(&mut out, &ModToHost::Pong { nonce }.encode().unwrap())
                            .unwrap();
                    }
                    _ => {}
                }
            }
            return;
        }
        if mode == "reply-then-exit" {
            let ping = read_frame(&mut input).unwrap().unwrap();
            assert!(matches!(
                HostToMod::decode(&ping),
                Decode::Known(HostToMod::Ping { .. })
            ));
            // More replies than the host FIFO can hold: some must still be on stdout.
            for nonce in 0..20 {
                write_frame(&mut out, &ModToHost::Pong { nonce }.encode().unwrap()).unwrap();
            }
            return;
        }
        if let Some(ping) = read_frame(&mut input).unwrap() {
            let Decode::Known(HostToMod::Ping { nonce }) = HostToMod::decode(&ping) else {
                panic!("not ping")
            };
            write_frame(&mut out, &ModToHost::Pong { nonce }.encode().unwrap()).unwrap();
        }
        let _ = read_frame(&mut input);
    }

    pub(in crate::mod_host::process) struct Fixture {
        _temp: tempfile::TempDir,
        pub(in crate::mod_host::process) package: PathBuf,
        pub(in crate::mod_host::process) data: PathBuf,
        pub(in crate::mod_host::process) manifest: ProcessManifest,
        id: String,
    }

    impl Fixture {
        pub(in crate::mod_host::process) fn new() -> Self {
            Self::new_for(MOD_ID)
        }

        pub(in crate::mod_host::process) fn new_for(id: &str) -> Self {
            let temp = tempfile::tempdir().unwrap();
            let package = temp.path().join("package");
            fs::create_dir(&package).unwrap();
            fs::set_permissions(&package, fs::Permissions::from_mode(0o700)).unwrap();
            let path = package.join("worker");
            // Reuse the test ELF without modifying its permissions or copying it per test.
            fs::hard_link(std::env::current_exe().unwrap(), &path).unwrap();
            let digest = format!("{:x}", Sha256::digest(fs::read(&path).unwrap()));
            let raw = serde_json::json!({"schemaVersion":2,"kind":"process","id":id,"version":"1.0.0",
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
                id: id.to_owned(),
            }
        }

        fn start(&self, mode: &'static str) -> Result<RunningWorker, LaunchError> {
            self.start_detailed(mode).map_err(|failure| failure.cause)
        }

        fn start_detailed(&self, mode: &'static str) -> Result<RunningWorker, StartupError> {
            self.start_generation(mode, 7, Duration::from_secs(3))
        }

        pub(in crate::mod_host::process) fn start_generation(
            &self,
            mode: &'static str,
            generation: u64,
            timeout: Duration,
        ) -> Result<RunningWorker, StartupError> {
            let id = self.id.clone();
            launch_fixture(
                &self.manifest,
                &self.package,
                &self.data,
                generation,
                timeout,
                |cmd: &mut Command| {
                    cmd.args(WORKER_ARGS).env(MODE, mode);
                    if id != MOD_ID {
                        cmd.env(MOD_ID_ENV, &id);
                    }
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

        pub(in crate::mod_host::process) fn report(&self) -> serde_json::Value {
            serde_json::from_slice(&fs::read(self.data.join("report.json")).unwrap()).unwrap()
        }

        pub(in crate::mod_host::process) fn assert_reaped(&self) {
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
    fn send_is_bounded_and_preserves_its_terminal_cause() {
        let f = Fixture::new();
        let mut worker = f.start("stalled-input").unwrap();
        let pid = f.report()["pid"].as_i64().unwrap() as libc::pid_t;
        let (tx, rx) = std::sync::mpsc::channel();
        let writer = std::thread::spawn(move || {
            let blocked =
                (0..32_768).find_map(|nonce| worker.send(HostToMod::Ping { nonce }).err());
            let next = worker.send(HostToMod::Ping { nonce: 0 });
            worker.kill_and_reap().unwrap();
            tx.send((blocked, next)).unwrap();
        });
        let result = rx.recv_timeout(Duration::from_secs(3));
        if result.is_err() {
            // The RED test must also clean up the old blocking implementation.
            unsafe { libc::kill(-pid, libc::SIGKILL) };
        }
        writer.join().unwrap();
        f.assert_reaped();
        assert_eq!(
            result.unwrap(),
            (Some(LaunchError::Timeout), Err(LaunchError::Timeout))
        );
    }

    #[test]
    fn stdout_failure_is_delivered_as_the_same_typed_cause_on_send() {
        for (mode, cause) in [
            ("eof-after-ready", LaunchError::Closed),
            (
                "invalid-after-ready",
                LaunchError::Wire(ErrorCode::Protocol),
            ),
        ] {
            let f = Fixture::new();
            let mut worker = f.start(mode).unwrap();
            assert_eq!(worker.recv_timeout(Duration::from_secs(1)), Err(cause));
            assert_eq!(worker.send(HostToMod::Ping { nonce: 1 }), Err(cause));
            worker.kill_and_reap().unwrap();
            f.assert_reaped();
        }
    }

    #[test]
    fn the_pipe_reader_uses_the_revoke_barrier() {
        use crate::mod_host::process::broker::LeaseGate;
        for (mode, confirmed) in [("lease-ack-early", false), ("lease-ack-after", true)] {
            let f = Fixture::new();
            let mut worker = f.start(mode).unwrap();
            let timeout = Duration::from_secs(2);
            worker.lease_filter(LeaseGate::Active(1));
            worker
                .send(HostToMod::LeaseGranted {
                    lease: 1,
                    device: "fixture".into(),
                    sample_rate: 16_000,
                })
                .unwrap();
            worker.send(HostToMod::Ping { nonce: 1 }).unwrap();
            assert_eq!(
                worker.recv_timeout(timeout),
                Ok(ModToHost::Pong { nonce: 1 })
            );
            worker
                .send(HostToMod::LeaseRevoked {
                    lease: 1,
                    reason: RevokeReason::User,
                })
                .unwrap();
            worker.send(HostToMod::Ping { nonce: 2 }).unwrap();
            if confirmed {
                assert_eq!(
                    worker.recv_timeout(timeout),
                    Ok(ModToHost::LeaseReleased { lease: 1 })
                );
            }
            assert_eq!(
                worker.recv_timeout(timeout),
                Ok(ModToHost::Pong { nonce: 2 })
            );
            assert_eq!(worker.observed_ack(1).is_some(), confirmed);
            worker.kill_and_reap().unwrap();
            f.assert_reaped();
        }
    }

    #[test]
    fn a_broken_send_does_not_discard_replies_before_eof() {
        let f = Fixture::new();
        let mut worker = f.start("reply-then-exit").unwrap();
        worker.send(HostToMod::Ping { nonce: 0 }).unwrap();
        let pid = f.report()["pid"].as_u64().unwrap() as libc::id_t;
        let deadline = std::time::Instant::now() + Duration::from_secs(3);
        // Observe exit without consuming the child's identity before group cleanup.
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        loop {
            let flags = libc::WEXITED | libc::WNOHANG | libc::WNOWAIT;
            assert_eq!(
                unsafe { libc::waitid(libc::P_PID, pid, &mut info, flags) },
                0
            );
            if unsafe { info.si_pid() } != 0 {
                break;
            }
            assert!(std::time::Instant::now() < deadline, "worker did not exit");
            std::thread::yield_now();
        }
        // send used to cancel Pipe here, dropping replies not yet read from stdout.
        assert_eq!(
            worker.send(HostToMod::Ping { nonce: 1 }),
            Err(LaunchError::Closed)
        );
        for nonce in 0..20 {
            assert_eq!(
                worker.recv_timeout(Duration::from_secs(1)),
                Ok(ModToHost::Pong { nonce })
            );
        }
        assert_eq!(
            worker.recv_timeout(Duration::from_secs(1)),
            Err(LaunchError::Closed)
        );
        worker.kill_and_reap().unwrap();
        f.assert_reaped();
    }

    #[test]
    fn failed_start_retains_tagged_stderr_and_original_cause() {
        let f = Fixture::new();
        let failure = f.start_detailed("startup-diagnostic").err().unwrap();
        assert_eq!(failure.cause, LaunchError::Closed);
        assert!(failure
            .stderr_tail
            .contains("[fixture.worker] worker configuration missing\n"));
        f.assert_reaped();
    }

    #[test]
    fn drop_kills_and_reaps_a_worker_that_ignores_sigterm() {
        let f = Fixture::new();
        drop(f.start("no-term").unwrap());
        f.assert_reaped();
    }
}
