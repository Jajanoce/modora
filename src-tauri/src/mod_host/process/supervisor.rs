use super::{
    super::manifest::ProcessManifest,
    broker::{LeaseGate, Port},
    launcher::{launch_with_timeout, LaunchError, RunningWorker, StartupError, WorkerExit},
    protocol::{ErrorCode, HostToMod, ModToHost, Status},
};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, Instant},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum State {
    Installed,
    Starting,
    Ready,
    Active,
    Stopping,
    Stopped,
    Crashed,
    Disabled,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum StopVia {
    Quit,
    Term,
    Kill,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum SupervisorError {
    SafeMode,
    Disabled,
    Busy,
    Launch(LaunchError),
}

impl SupervisorError {
    pub(super) fn worker_cause(self) -> LaunchError {
        match self {
            Self::Launch(cause) => cause,
            _ => LaunchError::Closed,
        }
    }

    pub(super) fn code(self) -> &'static str {
        match self {
            Self::SafeMode => "E_SAFE_MODE",
            Self::Disabled => "E_DISABLED",
            Self::Busy => "E_BUSY",
            Self::Launch(cause) => cause.code(),
        }
    }
}

pub(super) struct Timing {
    pub(super) handshake: Duration,
    pub(super) ping: Duration,
    pub(super) health: Duration,
    pub(super) quit: Duration,
    pub(super) term: Duration,
    pub(super) retry: Duration,
    pub(super) retry_cap: Duration,
    pub(super) limit: u32,
    pub(super) reset: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            handshake: Duration::from_secs(5),
            ping: Duration::from_secs(5),
            health: Duration::from_secs(15),
            quit: Duration::from_secs(2),
            term: Duration::from_secs(2),
            retry: Duration::from_secs(1),
            retry_cap: Duration::from_secs(30),
            limit: 5,
            reset: Duration::from_secs(60),
        }
    }
}

#[derive(Default)]
struct Backoff {
    delay: Duration,
    retry_at: Option<Instant>,
}

impl Backoff {
    fn schedule(&mut self, now: Instant, timing: &Timing, failures: u32) {
        self.delay = timing.retry.min(timing.retry_cap);
        for _ in 1..failures {
            if self.delay.is_zero() || self.delay >= timing.retry_cap {
                break;
            }
            self.delay = self.delay.saturating_mul(2).min(timing.retry_cap);
        }
        self.retry_at = now.checked_add(self.delay);
    }
}

struct Health {
    ready_since: Instant,
    next_ping: Instant,
    pending: Option<(u64, Instant)>,
    nonce: u64,
}

/// How one natural worker termination maps onto state, lastError and retry.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ExitOutcome {
    /// Requested or unrequested clean exit: no failure and no automatic retry.
    Stopped,
    /// Failure that counts against the existing failure streak.
    Streak(&'static str),
    /// Setup refusal: straight to Disabled, no streak and no automatic retry.
    Setup(&'static str),
}

/// The single policy table for a worker's natural exit status. Every other
/// exit code and every signal is `E_WORKER_EXIT` under the same streak.
const EXIT_POLICY: [(i32, ExitOutcome); 5] = [
    (0, ExitOutcome::Stopped),
    (1, ExitOutcome::Streak("E_WORKER_CRASH")),
    (2, ExitOutcome::Streak("E_WORKER_PROTOCOL")),
    (3, ExitOutcome::Setup("E_WORKER_HANDSHAKE")),
    (4, ExitOutcome::Setup("E_WORKER_CONFIG")),
];

fn exit_outcome(exit: WorkerExit) -> ExitOutcome {
    let WorkerExit::Code(code) = exit else {
        return ExitOutcome::Streak("E_WORKER_EXIT");
    };
    EXIT_POLICY
        .iter()
        .find_map(|&(status, outcome)| (status == code).then_some(outcome))
        .unwrap_or(ExitOutcome::Streak("E_WORKER_EXIT"))
}

/// Closed wire codes whose worker fault is only recorded, never a transition.
fn wire_error(code: ErrorCode) -> Option<&'static str> {
    match code {
        ErrorCode::AudioDevice => Some("E_AUDIO_DEVICE"),
        ErrorCode::Model => Some("E_MODEL"),
        _ => None,
    }
}

impl Health {
    fn new(now: Instant, timing: &Timing) -> Self {
        Self {
            ready_since: now,
            next_ping: now + timing.ping,
            pending: None,
            nonce: 0,
        }
    }
}

#[cfg(test)]
pub(super) type TestLauncher<'a> =
    Box<dyn FnMut(u64, Duration) -> Result<RunningWorker, StartupError> + Send + 'a>;

#[cfg(test)]
pub(super) type InjectedLauncher =
    Arc<dyn Fn(u64, Duration) -> Result<RunningWorker, StartupError> + Send + Sync>;

/// Launch identity borrowed by tests and owned by the runtime owner, so a
/// supervisor can live inside the host slot without a self-reference.
enum Launch<'a> {
    Borrowed {
        manifest: &'a ProcessManifest,
        package: &'a Path,
        data: &'a Path,
    },
    Owned {
        manifest: Arc<ProcessManifest>,
        package: PathBuf,
        data: PathBuf,
    },
}

/// The owned inputs of one reserved launch: it leaves the slot lock so the
/// spawn and the handshake run with no host access, and its generation is the
/// fence a later adoption is checked against.
pub(in crate::mod_host) struct LaunchTicket {
    manifest: Arc<ProcessManifest>,
    package: PathBuf,
    data: PathBuf,
    generation: u64,
    timeout: Duration,
    #[cfg(test)]
    injected: Option<InjectedLauncher>,
}

impl LaunchTicket {
    /// The generation this reservation owns, read before the spawn so a ticket
    /// that waited can be revalidated against its own supervisor.
    pub(in crate::mod_host) fn generation(&self) -> u64 {
        self.generation
    }

    /// Spawns with no slot lock held, handing back the reserved generation with
    /// the child it produced or the failure that closed it.
    pub(super) fn launch(self) -> (u64, Result<RunningWorker, StartupError>) {
        let generation = self.generation;
        #[cfg(test)]
        if let Some(launch) = &self.injected {
            return (generation, launch(generation, self.timeout));
        }
        let launched = launch_with_timeout(
            &self.manifest,
            &self.package,
            &self.data,
            generation,
            self.timeout,
        );
        (generation, launched)
    }
}

/// `broker_id` borrows from the owned launch data for the supervisor's lifetime.
// One owner drives tick after start. No fleet lock is needed or held across I/O.
pub(super) struct Supervisor<'a> {
    launch: Launch<'a>,
    /// The exact installed digest the host verified when it prepared this
    /// launch. Every restart takes a fresh gate; a factory never replaces it.
    digest: Option<String>,
    timing: Timing,
    safe_mode: bool,
    state: State,
    pub(super) generation: u64,
    failures: u32,
    backoff: Backoff,
    worker: Option<RunningWorker>,
    reaped_generation: Option<u64>,
    /// The highest generation a previous owner of this id may have run. A reap
    /// observed here never proves it or an earlier generation.
    inherited: u64,
    /// An unconfirmed reap is terminal: stop, start or a registry action must
    /// never turn it into a success or reuse its id.
    pub(super) cleanup_failed: bool,
    /// The generation of a launch that left the slot lock and has not returned.
    in_flight: Option<u64>,
    /// A stop cancelled that launch: its child is discarded and reaped first.
    cancelled: bool,
    health: Option<Health>,
    /// Set when stdout reached EOF before the worker exit was visible.
    eof_since: Option<Instant>,
    /// Closed lastError code for the process view.
    last_error: Option<&'static str>,
    pub(super) last_failure: Option<LaunchError>,
    pub(super) startup_error: Option<StartupError>,
    observations: Vec<Observation>,
    sink: Option<Box<dyn FnMut(State) + Send + 'a>>,
    #[cfg(test)]
    pub(super) launcher: Option<TestLauncher<'a>>,
    #[cfg(test)]
    pub(super) injected: Option<InjectedLauncher>,
}

/// One owner-visible change. The runtime owner drains these in order after a
/// call, so every phase reaches the event feed without a re-entrant lock.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Observation {
    pub(super) state: State,
    pub(super) generation: u64,
    pub(super) failures: u32,
    pub(super) last_error: Option<&'static str>,
}

impl<'a> Supervisor<'a> {
    pub(super) fn new(
        manifest: &'a ProcessManifest,
        package: &'a Path,
        data: &'a Path,
        safe_mode: bool,
        timing: Timing,
    ) -> Self {
        Self::with_launch(
            Launch::Borrowed {
                manifest,
                package,
                data,
            },
            safe_mode,
            timing,
        )
    }

    pub(super) fn owned(
        manifest: ProcessManifest,
        package: PathBuf,
        data: PathBuf,
        digest: String,
        safe_mode: bool,
        timing: Timing,
    ) -> Self {
        let mut supervisor = Self::with_launch(
            Launch::Owned {
                manifest: Arc::new(manifest),
                package,
                data,
            },
            safe_mode,
            timing,
        );
        supervisor.digest = Some(digest);
        supervisor
    }

    fn with_launch(launch: Launch<'a>, safe_mode: bool, timing: Timing) -> Self {
        Self {
            launch,
            digest: None,
            timing,
            safe_mode,
            state: State::Installed,
            generation: 0,
            failures: 0,
            backoff: Backoff::default(),
            worker: None,
            reaped_generation: None,
            inherited: 0,
            cleanup_failed: false,
            in_flight: None,
            cancelled: false,
            health: None,
            eof_since: None,
            last_error: None,
            last_failure: None,
            startup_error: None,
            observations: Vec::new(),
            sink: None,
            #[cfg(test)]
            launcher: None,
            #[cfg(test)]
            injected: None,
        }
    }

    /// Refreshes the owned launch data from the host gate right before a
    /// restart. The supervisor id never changes for one runtime entry, and the
    /// digest is the one the fresh gate verified for this attempt.
    pub(super) fn set_launch(
        &mut self,
        manifest: ProcessManifest,
        package: PathBuf,
        data: PathBuf,
        digest: String,
    ) {
        self.launch = Launch::Owned {
            manifest: Arc::new(manifest),
            package,
            data,
        };
        self.digest = Some(digest);
    }

    /// Generation numbers continue after the previous owner of the same id, so a
    /// stale lease or reap can never match a reinstalled worker.
    pub(super) fn seed(&mut self, generation: u64) {
        self.generation = generation;
        self.inherited = generation;
    }

    /// A prelaunch delivery failure is a failed launch, not a spawn.
    pub(super) fn fail_launch(&mut self, cause: LaunchError, now: Instant) {
        self.startup_error = Some(cause.into());
        self.record_failure(cause, now, false);
    }

    /// Defensive terminal state for a gate that no longer authorizes the entry.
    /// An unconfirmed reap stays failed: it is never rewritten as stopped.
    pub(super) fn abandon(&mut self, code: &'static str) {
        if self.cleanup_failed {
            self.last_error = Some(LaunchError::Cleanup.code());
            self.observe();
            return;
        }
        self.backoff.retry_at = None;
        self.eof_since = None;
        self.health = None;
        self.last_error = Some(code);
        self.transition(State::Stopped);
        self.observe();
    }

    pub(super) fn restart_due(&self, now: Instant) -> bool {
        self.state == State::Crashed && self.backoff.retry_at.is_some_and(|at| now >= at)
    }

    pub(super) fn failures(&self) -> u32 {
        self.failures
    }

    pub(super) fn broker_id(&self) -> &str {
        self.launch_manifest().id.as_str()
    }

    /// The immutable launch identity this supervisor runs, so the owner can
    /// fail closed when the registry no longer matches it.
    pub(super) fn launch_manifest(&self) -> &ProcessManifest {
        match &self.launch {
            Launch::Borrowed { manifest, .. } => manifest,
            Launch::Owned { manifest, .. } => manifest.as_ref(),
        }
    }

    /// The exact installed digest this launch was prepared and verified with.
    /// It stays bound to the owned supervisor for the whole generation.
    pub(super) fn launch_digest(&self) -> Option<&str> {
        self.digest.as_deref()
    }

    pub(super) fn state(&self) -> State {
        self.state
    }

    /// Lease readiness of this worker: live, Ready or Active, with
    /// `audio.frames` negotiated. Authorization stays the host gate's decision.
    pub(super) fn lease_ready(&self) -> bool {
        matches!(self.state, State::Ready | State::Active)
            && self
                .worker
                .as_ref()
                .is_some_and(|worker| worker.negotiated_audio())
    }

    pub(super) fn last_error_code(&self) -> Option<&'static str> {
        self.last_error
    }

    /// A running write failure is a closed lastError, not a launch failure.
    pub(super) fn record_transport(&mut self, cause: LaunchError) {
        if self.cleanup_failed {
            return;
        }
        self.last_error = Some(cause.code());
        self.observe();
    }

    pub(super) fn on_state(&mut self, sink: impl FnMut(State) + Send + 'a) {
        self.sink = Some(Box::new(sink));
    }

    fn transition(&mut self, state: State) {
        if self.state != state {
            self.state = state;
            if let Some(sink) = &mut self.sink {
                sink(state);
            }
            self.observe();
        }
    }

    fn observe(&mut self) {
        self.observations.push(Observation {
            state: self.state,
            generation: self.generation,
            failures: self.failures,
            last_error: self.last_error,
        });
    }

    pub(super) fn take_observations(&mut self) -> Vec<Observation> {
        std::mem::take(&mut self.observations)
    }

    #[cfg(test)]
    pub(super) fn start(&mut self) -> Result<(), SupervisorError> {
        if self.safe_mode {
            return Err(SupervisorError::SafeMode);
        }
        match self.state {
            State::Installed | State::Stopped => self.launch_next(),
            State::Disabled => Err(SupervisorError::Disabled),
            _ => Err(SupervisorError::Busy),
        }
    }

    /// Explicit user start of a disabled process: clears the failure streak
    /// before one launch attempt. `E_DISABLED` only if it stays disabled.
    /// The slot-owning caller of the runtime owner uses `start_reserved`.
    #[cfg(test)]
    pub(super) fn start_explicit(&mut self) -> Result<(), SupervisorError> {
        if self.safe_mode {
            return Err(SupervisorError::SafeMode);
        }
        if self.state == State::Disabled {
            self.failures = 0;
            return self.launch_next();
        }
        self.start()
    }

    /// Phase one of an explicit start: the same validation as `start`, a fresh
    /// generation and the `starting` phase, all under the caller's slot lock.
    /// The explicit user action clears the failure streak first.
    pub(super) fn start_reserved(&mut self) -> Result<LaunchTicket, SupervisorError> {
        if self.safe_mode {
            return Err(SupervisorError::SafeMode);
        }
        match self.state {
            State::Disabled => self.failures = 0,
            State::Installed | State::Stopped => {}
            _ => return Err(SupervisorError::Busy),
        }
        self.reserve()
    }

    /// The owned reservation both starts share: a fresh generation, the
    /// `starting` phase and the ticket that leaves the caller's slot lock. Only
    /// the explicit start clears the failure streak; a restart keeps counting.
    pub(super) fn reserve(&mut self) -> Result<LaunchTicket, SupervisorError> {
        let Launch::Owned {
            manifest,
            package,
            data,
        } = &self.launch
        else {
            // The runtime owner always prepares an owned launch; a borrowed test
            // supervisor owns its whole slot and never reserves one.
            return Err(SupervisorError::Launch(LaunchError::Spawn));
        };
        let (manifest, package, data) = (Arc::clone(manifest), package.clone(), data.clone());
        let generation = self.begin_launch()?;
        self.in_flight = Some(generation);
        Ok(LaunchTicket {
            manifest,
            package,
            data,
            generation,
            timeout: self.timing.handshake,
            #[cfg(test)]
            injected: self.injected.clone(),
        })
    }

    pub(super) fn in_flight(&self) -> Option<u64> {
        self.in_flight
    }

    /// Current only while nothing cancelled it and the phase still belongs to it.
    pub(super) fn reserved(&self, generation: u64) -> bool {
        !self.cancelled
            && self.in_flight == Some(generation)
            && self.generation == generation
            && self.state == State::Starting
    }

    /// Phase three: adopt only a current reservation, else hand the child back.
    pub(super) fn adopt(
        &mut self,
        generation: u64,
        worker: RunningWorker,
    ) -> Option<RunningWorker> {
        if !self.reserved(generation) {
            return Some(worker);
        }
        self.in_flight = None;
        let _ = self.settle(worker);
        None
    }

    /// Phase three of a failed launch: the failure of a live reservation takes
    /// the same accounting as a synchronous one, so it never strands `starting`;
    /// a cancelled reservation has no child left to adopt.
    pub(super) fn failed(&mut self, generation: u64, failure: StartupError) {
        if self.reserved(generation) {
            self.in_flight = None;
            let _ = self.launch_failed(failure);
        } else if self.in_flight == Some(generation) {
            self.discarded(failure.cleanup.is_none());
        }
    }

    /// Terminal phase of a cancelled launch: only a confirmed reap stops it.
    pub(super) fn discarded(&mut self, reaped: bool) {
        self.in_flight = None;
        self.cancelled = false;
        self.eof_since = None;
        self.health = None;
        if !reaped || self.cleanup_failed {
            self.cleanup_failed = true;
            self.record_failure(LaunchError::Cleanup, Instant::now(), true);
            return;
        }
        self.backoff.retry_at = None;
        // A confirmed reap proves this generation, as after a stop.
        self.reaped_generation = Some(self.generation);
        self.transition(State::Stopped);
    }

    fn spawn(&mut self) -> Result<RunningWorker, StartupError> {
        #[cfg(test)]
        if let Some(launch) = &self.injected {
            return launch(self.generation, self.timing.handshake);
        }
        #[cfg(test)]
        if let Some(launch) = &mut self.launcher {
            return launch(self.generation, self.timing.handshake);
        }
        let (manifest, package, data) = match &self.launch {
            Launch::Borrowed {
                manifest,
                package,
                data,
            } => (*manifest, *package, *data),
            Launch::Owned {
                manifest,
                package,
                data,
            } => (manifest.as_ref(), package.as_path(), data.as_path()),
        };
        launch_with_timeout(
            manifest,
            package,
            data,
            self.generation,
            self.timing.handshake,
        )
    }

    fn begin_launch(&mut self) -> Result<u64, SupervisorError> {
        if self.cleanup_failed {
            return Err(SupervisorError::Launch(LaunchError::Cleanup));
        }
        self.backoff.retry_at = None;
        self.eof_since = None;
        self.generation = self
            .generation
            .checked_add(1)
            .ok_or(SupervisorError::Disabled)?;
        self.transition(State::Starting);
        Ok(self.generation)
    }

    /// The single-lock launch used by the tick and by the wrappers above.
    fn launch_next(&mut self) -> Result<(), SupervisorError> {
        self.begin_launch()?;
        match self.spawn() {
            Ok(worker) => self.settle(worker),
            Err(failure) => self.launch_failed(failure),
        }
    }

    /// The closed outcome of one failed launch attempt.
    fn launch_failed(&mut self, failure: StartupError) -> Result<(), SupervisorError> {
        let cause = failure.cause;
        let cleanup = failure.cleanup;
        let exit = failure.exit.filter(|_| cause == LaunchError::Closed);
        self.startup_error = Some(failure);
        // No exit status is authoritative until cleanup confirms the reap.
        if let Some(cleanup) = cleanup {
            self.cleanup_failed = true;
            self.record_failure(cleanup, Instant::now(), true);
            return Err(SupervisorError::Launch(cleanup));
        }
        match exit.map(exit_outcome) {
            Some(ExitOutcome::Setup(code)) => {
                self.retain_exit(exit.expect("known natural exit"), code);
                self.health = None;
                self.backoff.retry_at = None;
                self.transition(State::Disabled);
                Err(SupervisorError::Disabled)
            }
            Some(ExitOutcome::Streak(code)) => {
                let exit = exit.expect("known natural exit");
                self.record_failure_with(LaunchError::Exit(exit), code, Instant::now(), false);
                Err(SupervisorError::Launch(LaunchError::Exit(exit)))
            }
            Some(ExitOutcome::Stopped) => {
                // Exit 0 before Ready is not a clean shutdown: the handshake
                // failed, so the host launch-failure pathway keeps its cause,
                // its streak and its retry.
                self.record_failure(cause, Instant::now(), false);
                Err(SupervisorError::Launch(cause))
            }
            None => {
                self.record_failure(cause, Instant::now(), false);
                Err(SupervisorError::Launch(cause))
            }
        }
    }

    /// The ready phase of a child that its reservation still owns.
    fn settle(&mut self, worker: RunningWorker) -> Result<(), SupervisorError> {
        self.worker = Some(worker);
        self.startup_error = None;
        self.health = Some(Health::new(Instant::now(), &self.timing));
        self.transition(State::Ready);
        Ok(())
    }

    fn reset_streak_if_healthy(&mut self, now: Instant) {
        if self.health.as_ref().is_some_and(|health| {
            now.saturating_duration_since(health.ready_since) >= self.timing.reset
        }) {
            self.failures = 0;
        }
    }

    fn record_failure(&mut self, cause: LaunchError, now: Instant, cleanup_failed: bool) {
        self.record_failure_with(cause, cause.code(), now, cleanup_failed);
    }

    fn record_failure_with(
        &mut self,
        cause: LaunchError,
        code: &'static str,
        now: Instant,
        cleanup_failed: bool,
    ) {
        // No additional Pong is needed when an exit is observed between checks.
        self.reset_streak_if_healthy(now);
        self.last_failure = Some(cause);
        self.last_error = Some(code);
        self.health = None;
        self.failures = self.failures.saturating_add(1);
        self.transition(State::Crashed);
        if cleanup_failed || self.failures >= self.timing.limit {
            self.backoff.retry_at = None;
            self.transition(State::Disabled);
        } else {
            self.backoff.schedule(now, &self.timing, self.failures);
        }
        // Covers a repeated failure that leaves the state unchanged.
        self.observe();
    }

    /// Record a natural exit status with its closed code. The status stays
    /// available to the caller through `last_failure` after the worker is gone.
    fn retain_exit(&mut self, exit: WorkerExit, code: &'static str) {
        self.last_failure = Some(LaunchError::Exit(exit));
        self.last_error = Some(code);
    }

    fn fail_running(&mut self, cause: LaunchError, now: Instant) -> Result<(), SupervisorError> {
        let mut worker = self.worker.take().expect("live state owns its worker");
        let reap = worker.kill_and_reap();
        if reap.is_ok() {
            self.reaped_generation = Some(self.generation);
        } else {
            self.cleanup_failed = true;
        }
        // The closed cleanup cause wins: no cause is authoritative without a reap.
        let cause = if reap.is_err() { LaunchError::Cleanup } else { cause };
        self.record_failure(cause, now, reap.is_err());
        reap.map_err(SupervisorError::Launch)
    }

    /// Classify an observed natural exit. The worker is reaped only after the
    /// group is signalled, so its PID/PGID identity stays valid until then.
    fn classify_exit(&mut self, exit: WorkerExit, now: Instant) -> Result<(), SupervisorError> {
        let mut worker = self.worker.take().expect("live state owns its worker");
        let reap = worker.kill_and_reap();
        if reap.is_ok() {
            self.reaped_generation = Some(self.generation);
        }
        self.eof_since = None;
        if reap.is_err() {
            self.cleanup_failed = true;
            self.record_failure(LaunchError::Cleanup, now, true);
            return Err(SupervisorError::Launch(LaunchError::Cleanup));
        }
        match exit_outcome(exit) {
            ExitOutcome::Stopped => {
                self.last_error = None;
                self.health = None;
                self.backoff.retry_at = None;
                self.transition(State::Stopped);
                Ok(())
            }
            ExitOutcome::Streak(code) => {
                self.record_failure_with(LaunchError::Exit(exit), code, now, false);
                Ok(())
            }
            ExitOutcome::Setup(code) => {
                self.retain_exit(exit, code);
                self.health = None;
                self.backoff.retry_at = None;
                self.transition(State::Disabled);
                Ok(())
            }
        }
    }

    /// Handle a closed transport. Pipe EOF can arrive just before the exit is
    /// visible, so keep the worker and recheck instead of guessing a cause.
    fn observe_eof(&mut self, now: Instant) -> Result<(), SupervisorError> {
        if let Some(exit) = self
            .worker
            .as_ref()
            .and_then(|worker| worker.exit_status())
        {
            return self.classify_exit(exit, now);
        }
        let eof = *self.eof_since.get_or_insert(now);
        if now.saturating_duration_since(eof) < self.timing.quit {
            return Ok(());
        }
        // A worker that closed its transport but never exits is not a clean stop.
        self.fail_running(LaunchError::Closed, now)
    }

    fn fail_send(&mut self, cause: LaunchError, now: Instant) -> Result<(), SupervisorError> {
        if cause == LaunchError::Closed {
            return self.observe_eof(now);
        }
        self.fail_running(cause, now)
    }

    pub(super) fn tick(&mut self, now: Instant) -> Result<(), SupervisorError> {
        self.tick_with(now, |_| {})
    }

    pub(super) fn tick_with(
        &mut self,
        now: Instant,
        mut tap: impl FnMut(ModToHost),
    ) -> Result<(), SupervisorError> {
        if self.state == State::Crashed && self.backoff.retry_at.is_some_and(|at| now >= at) {
            // The runtime owner reserves this restart under the slot lock and runs
            // its handshake outside it; a borrowed test supervisor owns its whole
            // slot and keeps the synchronous launch.
            if matches!(&self.launch, Launch::Owned { .. }) {
                return Ok(());
            }
            return self.launch_next();
        }
        if !matches!(self.state, State::Ready | State::Active) {
            return Ok(());
        }
        // Bound each tick even if a worker continuously publishes valid status.
        for _ in 0..32 {
            let event = self
                .worker
                .as_ref()
                .expect("live worker")
                .recv_timeout(Duration::ZERO);
            match event {
                Ok(msg @ ModToHost::Status { state }) => {
                    self.transition(match state {
                        Status::Listening | Status::Capturing => State::Active,
                        Status::Paused | Status::Stopped => State::Ready,
                    });
                    tap(msg);
                }
                Ok(ModToHost::Pong { nonce }) => {
                    let health = self.health.as_mut().expect("live health");
                    if health
                        .pending
                        .is_some_and(|(expected, _)| nonce == expected)
                    {
                        health.pending = None;
                        health.next_ping = now + self.timing.ping;
                        self.reset_streak_if_healthy(now);
                    }
                }
                Ok(msg @ ModToHost::Error { code }) => {
                    if let Some(error) = wire_error(code) {
                        // A reported runtime fault keeps the process state.
                        self.last_error = Some(error);
                        self.observe();
                    }
                    tap(msg);
                }
                Ok(msg) => tap(msg),
                Err(LaunchError::Timeout) => break, // No received event yet.
                Err(LaunchError::Closed) => return self.observe_eof(now),
                Err(cause) => return self.fail_running(cause, now),
            }
        }
        let health = self.health.as_mut().expect("live health");
        if health.pending.is_some_and(|(_, deadline)| now >= deadline) {
            return self.fail_running(LaunchError::Timeout, now);
        }
        if health.pending.is_none() && now >= health.next_ping {
            health.nonce = health.nonce.wrapping_add(1);
            let nonce = health.nonce;
            if let Err(cause) = self
                .worker
                .as_mut()
                .expect("live worker")
                .send(HostToMod::Ping { nonce })
            {
                return self.fail_send(cause, now);
            }
            health.pending = Some((nonce, Instant::now().max(now) + self.timing.health));
        }
        Ok(())
    }

    pub(super) fn stop(&mut self) -> Result<Option<StopVia>, SupervisorError> {
        // Persist the failure: no later call may report a worker we could not reap.
        if self.cleanup_failed {
            return Err(SupervisorError::Launch(LaunchError::Cleanup));
        }
        self.backoff.retry_at = None;
        self.eof_since = None;
        let Some(mut worker) = self.worker.take() else {
            if self.in_flight.is_some() {
                // A launch that left the slot lock owns its child: keep the fence.
                self.cancelled = true;
                self.health = None;
                self.transition(State::Stopping);
                return Ok(None);
            }
            if self.state != State::Disabled {
                self.transition(State::Stopped);
            }
            return Ok(None);
        };
        self.health = None;
        self.transition(State::Stopping);
        let phase = (|| {
            let _ = worker.send(HostToMod::Quit {});
            if worker.wait_exited(self.timing.quit)? {
                return Ok(StopVia::Quit);
            }
            worker.terminate_group()?;
            if worker.wait_exited(self.timing.term)? {
                return Ok(StopVia::Term);
            }
            Ok(StopVia::Kill)
        })();
        // Sample a natural quit before reaping; our own TERM/KILL is not a failure.
        let exit = if matches!(phase, Ok(StopVia::Quit)) {
            worker.exit_status()
        } else {
            None
        };
        let reap = worker.kill_and_reap();
        let outcome = reap.and(phase);
        let mut state = State::Crashed;
        if reap.is_ok() {
            self.reaped_generation = Some(self.generation);
            state = State::Stopped;
        } else {
            self.cleanup_failed = true;
        }
        if let Err(cause) = outcome {
            self.last_failure = Some(cause);
            self.last_error = Some(cause.code());
        } else {
            match exit.map(exit_outcome) {
                Some(ExitOutcome::Streak(code)) => {
                    self.retain_exit(exit.expect("known natural exit"), code);
                    self.failures = self.failures.saturating_add(1);
                    if self.failures >= self.timing.limit {
                        state = State::Disabled;
                    }
                }
                Some(ExitOutcome::Setup(code)) => {
                    self.retain_exit(exit.expect("known natural exit"), code);
                    state = State::Disabled;
                }
                Some(ExitOutcome::Stopped) => {
                    self.last_failure = None;
                    self.last_error = None;
                }
                None => {} // No natural exit observed; preserve the prior diagnostic.
            }
        }
        // A requested stop never schedules a restart, even after a nonzero exit.
        self.transition(state);
        outcome.map(Some).map_err(SupervisorError::Launch)
    }

    pub(super) fn stop_all(mods: &mut [Self]) -> Result<(), SupervisorError> {
        let mut first = None;
        for supervisor in mods {
            if let Err(error) = supervisor.stop() {
                first.get_or_insert(error);
            }
        }
        first.map_or(Ok(()), Err)
    }
}

#[rustfmt::skip] // Simple port accessors share one line with their method.
impl Port for Supervisor<'_> {
    fn matches_id(&self, id: &str) -> bool { self.broker_id() == id }
    fn generation(&self) -> u64 { self.generation }
    fn available(&self) -> bool { matches!(self.state, State::Ready | State::Active) }
    fn audio(&self) -> bool { self.worker.as_ref().is_some_and(|worker| worker.negotiated_audio()) }
    fn set_filter(&mut self, filter: LeaseGate) {
        if let Some(worker) = &mut self.worker {
            worker.lease_filter(filter);
        }
    }
    fn send(&mut self, message: HostToMod) -> Result<(), LaunchError> {
        self.worker
            .as_mut()
            .ok_or(LaunchError::Closed)?
            .send(message)
    }
    fn kill(&mut self, now: Instant) -> Result<(), LaunchError> {
        if self.worker.is_none() {
            return Err(LaunchError::Cleanup);
        }
        self.fail_running(LaunchError::Timeout, now)
            .map_err(SupervisorError::worker_cause)
    }
    fn revoke_written_at(&self) -> Option<Instant> { self.worker.as_ref()?.revoke_written_at() }
    fn observed_ack(&self, epoch: u64) -> Option<Instant> {
        self.worker.as_ref()?.observed_ack(epoch)
    }
    // A later confirmed reap also proves an earlier generation: k+1 is only
    // admitted after k's process was reaped, an unconfirmed reap never advances
    // the generation, and proof stops at the generation inherited from a
    // previous owner of this id. Without that, a second reap strands a suspended
    // lease whose exact generation is no longer the newest one.
    fn reaped(&self, generation: u64) -> bool {
        generation > self.inherited
            && self
                .reaped_generation
                .is_some_and(|confirmed| confirmed >= generation)
    }
}

#[cfg(test)]
mod tests {
    use super::super::launcher::tests::Fixture;
    use super::*;

    fn timing() -> Timing {
        Timing {
            handshake: Duration::from_secs(3),
            ping: Duration::from_millis(20),
            health: Duration::from_millis(50),
            quit: Duration::from_millis(100),
            term: Duration::from_millis(100),
            retry: Duration::from_millis(40),
            retry_cap: Duration::from_millis(150),
            limit: 3,
            reset: Duration::from_millis(60),
        }
    }

    fn fixture() -> Fixture {
        let mut f = Fixture::new();
        f.manifest.capabilities.push("status.publish".into());
        f
    }

    fn supervisor<'a>(
        f: &'a Fixture,
        safe: bool,
        mode: impl Fn(u64) -> &'static str + Send + 'a,
    ) -> Supervisor<'a> {
        let mut s = Supervisor::new(&f.manifest, &f.package, &f.data, safe, timing());
        s.launcher = Some(Box::new(move |generation, timeout| {
            f.start_generation(mode(generation), generation, timeout)
        }));
        s
    }

    /// A valid owned manifest: the injected launcher owns the real spawn.
    fn owned_manifest() -> ProcessManifest {
        let raw = format!(
            r#"{{"schemaVersion":2,"kind":"process","id":"fixture.worker","version":"1.0.0","hostApi":{{"min":"1.0.0","max":"1.0.0"}},"entry":"worker","platforms":[{{"os":"linux","arch":"{}","digest":"{}"}}],"capabilities":["audio.frames"],"settings":{{}}}}"#,
            std::env::consts::ARCH,
            "0".repeat(64)
        );
        ProcessManifest::parse(raw.as_bytes()).unwrap()
    }

    /// An owned supervisor as the runtime owner prepares it, with the fixture
    /// wired through the injected launcher the ticket carries.
    fn owned(f: &Arc<Fixture>, mode: &'static str) -> Supervisor<'static> {
        let fixture = Arc::clone(f);
        let mut s = Supervisor::owned(
            owned_manifest(),
            f.package.clone(),
            f.data.clone(),
            "digest".into(),
            false,
            timing(),
        );
        s.injected = Some(Arc::new(move |generation, timeout| {
            fixture.start_generation(mode, generation, timeout)
        }));
        s
    }

    fn spawned(launch: Result<RunningWorker, StartupError>) -> RunningWorker {
        launch.expect("the fixture launch produces a worker")
    }

    fn drive(s: &mut Supervisor<'_>, target: State) {
        let until = Instant::now() + Duration::from_secs(5);
        while s.state != target {
            assert!(
                Instant::now() < until,
                "expected {target:?}, got {:?}",
                s.state
            );
            s.tick(Instant::now()).unwrap();
            std::thread::yield_now();
        }
    }

    fn wait_for_exit(s: &mut Supervisor<'_>) {
        let until = Instant::now() + Duration::from_secs(5);
        while matches!(s.state, State::Ready | State::Active) {
            assert!(
                Instant::now() < until,
                "worker exit was not observed: {:?}",
                s.state
            );
            s.tick(Instant::now()).unwrap();
            std::thread::yield_now();
        }
    }

    #[test]
    fn safe_mode_does_not_spawn_or_increment_generation() {
        let f = fixture();
        let mut s = supervisor(&f, true, |_| "supervisor-clean");
        assert_eq!(s.start(), Err(SupervisorError::SafeMode));
        assert_eq!(SupervisorError::SafeMode.code(), "E_SAFE_MODE");
        assert_eq!((s.state, s.generation), (State::Installed, 0));
        assert!(!f.data.join("report.json").exists());
    }

    #[test]
    fn reports_starting_ready_active_ready_stopping_and_stopped() {
        let f = fixture();
        let mut states = Vec::new();
        let mut s = supervisor(&f, false, |_| "supervisor-status");
        s.on_state(|state| states.push(state));
        s.start().unwrap();
        assert_eq!(s.state, State::Ready);
        drive(&mut s, State::Active);
        drive(&mut s, State::Ready);
        assert_eq!(s.stop(), Ok(Some(StopVia::Quit)));
        drop(s);
        assert_eq!(
            states,
            [
                State::Starting,
                State::Ready,
                State::Active,
                State::Ready,
                State::Stopping,
                State::Stopped
            ]
        );
        f.assert_reaped();
    }

    #[test]
    fn graceful_stop_escalates_only_until_the_worker_exits() {
        for (mode, via) in [
            ("supervisor-clean", StopVia::Quit),
            ("supervisor-term", StopVia::Term),
            ("supervisor-kill", StopVia::Kill),
        ] {
            let f = fixture();
            let mut s = supervisor(&f, false, |_| mode);
            s.start().unwrap();
            assert_eq!(s.stop(), Ok(Some(via)));
            assert!(f.data.join("quit-received").exists());
            f.assert_reaped();
        }
    }

    #[test]
    fn missed_pong_crashes_only_its_mod_and_stop_all_reaps_the_other() {
        let healthy = fixture();
        let mute = fixture();
        let mut fleet = [
            supervisor(&healthy, false, |_| "supervisor-clean"),
            supervisor(&mute, false, |_| "supervisor-mute"),
        ];
        for s in &mut fleet {
            s.start().unwrap();
        }
        drive(&mut fleet[1], State::Crashed);
        assert_eq!(fleet[1].last_failure, Some(LaunchError::Timeout));
        mute.assert_reaped();
        assert_eq!(fleet[0].state, State::Ready);
        assert!(Path::new(&format!("/proc/{}", healthy.report()["pid"])).exists());
        Supervisor::stop_all(&mut fleet).unwrap();
        healthy.assert_reaped();
        assert!(fleet.iter().all(|s| s.state == State::Stopped));
    }

    #[test]
    fn crashes_back_off_increment_generation_and_disable_only_after_the_limit() {
        let f = fixture();
        let mut states = Vec::new();
        let mut s = supervisor(&f, false, |_| "supervisor-crash");
        s.on_state(|state| states.push(state));
        s.start().unwrap();
        for (generation, delay) in [(1, 40), (2, 80)] {
            drive(&mut s, State::Crashed);
            assert_eq!(s.generation, generation);
            assert_eq!(f.report()["generation"], generation);
            f.assert_reaped();
            assert_eq!(s.backoff.delay, Duration::from_millis(delay));
            let retry_at = s.backoff.retry_at.unwrap();
            s.tick(retry_at - Duration::from_millis(1)).unwrap();
            assert_eq!(s.generation, generation);
            s.tick(retry_at).unwrap();
        }
        drive(&mut s, State::Disabled);
        assert_eq!(s.generation, 3);
        assert_eq!(f.report()["generation"], 3);
        f.assert_reaped();
        assert_eq!(s.start(), Err(SupervisorError::Disabled));
        drop(s);
        assert_eq!(
            states
                .iter()
                .filter(|&&state| state == State::Disabled)
                .count(),
            1
        );
    }

    #[test]
    fn stop_cancels_retry_even_after_its_deadline() {
        let f = fixture();
        let mut s = supervisor(&f, false, |_| "supervisor-crash");
        s.start().unwrap();
        drive(&mut s, State::Crashed);
        let retry_at = s.backoff.retry_at.unwrap();
        assert_eq!(s.stop(), Ok(None));
        s.tick(retry_at + Duration::from_secs(1)).unwrap();
        assert_eq!((s.state, s.generation), (State::Stopped, 1));
        f.assert_reaped();
    }

    #[test]
    fn exponential_backoff_saturates_at_the_configured_cap() {
        let now = Instant::now();
        let timing = timing();
        let mut backoff = Backoff::default();
        for (failures, delay) in [(1, 40), (2, 80), (3, 150), (65, 150)] {
            backoff.schedule(now, &timing, failures);
            assert_eq!(backoff.retry_at, Some(now + Duration::from_millis(delay)));
        }
    }

    #[test]
    fn exit_between_pings_resets_the_streak_only_at_or_after_the_threshold() {
        for (elapsed, expected, failures) in [
            (Duration::from_millis(59_999), State::Disabled, 5),
            (Duration::from_secs(60), State::Crashed, 1),
            (Duration::from_secs(61), State::Crashed, 1),
        ] {
            let f = fixture();
            let mut s = supervisor(&f, false, |_| "supervisor-clean");
            s.timing.limit = 5;
            s.timing.reset = Duration::from_secs(60);
            s.timing.ping = Duration::from_secs(5);
            s.failures = 4;
            s.start().unwrap();
            let ready = s.health.as_ref().unwrap().ready_since;
            let before_reset = ready + Duration::from_secs(59);
            s.tick(before_reset).unwrap();
            assert!(s.health.as_ref().unwrap().pending.is_some());
            let deadline = Instant::now() + Duration::from_secs(3);
            while s.health.as_ref().unwrap().pending.is_some() {
                assert!(Instant::now() < deadline, "worker did not answer Ping");
                s.tick(before_reset).unwrap();
                std::thread::yield_now();
            }
            assert_eq!(s.failures, 4);
            let exit_time = ready + elapsed;
            assert!(exit_time < s.health.as_ref().unwrap().next_ping);
            let pid = f.report()["pid"].as_i64().unwrap() as libc::pid_t;
            assert_eq!(unsafe { libc::kill(-pid, libc::SIGKILL) }, 0);
            assert!(s
                .worker
                .as_ref()
                .unwrap()
                .wait_exited(Duration::from_secs(3))
                .unwrap());
            let deadline = Instant::now() + Duration::from_secs(3);
            while s.state() == State::Ready {
                assert!(Instant::now() < deadline, "worker exit was not observed");
                // The old reset was inside the Pong arm, so EOF skipped it.
                s.tick(exit_time).unwrap();
                std::thread::yield_now();
            }
            f.assert_reaped();
            assert_eq!(s.state(), expected, "healthy for {elapsed:?}");
            assert_eq!(s.failures, failures);
            assert_eq!(
                s.backoff.retry_at,
                (expected == State::Crashed).then(|| exit_time + s.timing.retry)
            );
        }
    }

    #[test]
    fn a_healthy_run_resets_failures_and_restarts_from_initial_delay() {
        let f = fixture();
        let mut s = supervisor(&f, false, |generation| {
            if generation == 1 {
                "supervisor-crash"
            } else {
                "supervisor-clean"
            }
        });
        s.start().unwrap();
        drive(&mut s, State::Crashed);
        s.tick(s.backoff.retry_at.unwrap()).unwrap();
        assert_eq!(s.failures, 1);
        let until = Instant::now() + Duration::from_secs(5);
        while s.failures != 0 {
            assert!(
                Instant::now() < until,
                "matching health replies did not reset failure count"
            );
            s.tick(Instant::now()).unwrap();
            std::thread::yield_now();
        }
        let pid = f.report()["pid"].as_i64().unwrap() as libc::pid_t;
        assert_eq!(unsafe { libc::kill(-pid, libc::SIGKILL) }, 0);
        drive(&mut s, State::Crashed);
        assert_eq!(s.failures, 1);
        assert_eq!(s.backoff.delay, timing().retry);
        f.assert_reaped();
    }

    #[test]
    fn a_clean_worker_exit_stops_without_a_failure_code_or_retry() {
        let f = fixture();
        let mut s = supervisor(&f, false, |_| "supervisor-clean");
        s.start().unwrap();
        assert_eq!(s.stop(), Ok(Some(StopVia::Quit)));
        assert_eq!(
            (s.state, s.failures, s.last_error_code()),
            (State::Stopped, 0, None)
        );
        assert_eq!((s.backoff.retry_at, s.reaped_generation), (None, Some(1)));
        f.assert_reaped();

        let f = fixture();
        let mut s = supervisor(&f, false, |_| "supervisor-eof");
        s.start().unwrap();
        wait_for_exit(&mut s);
        assert_eq!(
            (s.state, s.failures, s.last_error_code()),
            (State::Stopped, 0, None)
        );
        assert_eq!((s.backoff.retry_at, s.reaped_generation), (None, Some(1)));
        f.assert_reaped();
        let generation = s.generation;
        s.tick(Instant::now() + Duration::from_secs(3600)).unwrap();
        assert_eq!((s.state, s.generation), (State::Stopped, generation));
    }

    #[test]
    fn worker_exit_codes_use_the_closed_codes_and_the_failure_streak() {
        for (mode, code) in [
            ("exit-after-ready-1", "E_WORKER_CRASH"),
            ("exit-after-ready-2", "E_WORKER_PROTOCOL"),
            ("exit-after-ready-7", "E_WORKER_EXIT"),
            ("signal-after-ready", "E_WORKER_EXIT"),
        ] {
            let f = fixture();
            let mut s = supervisor(&f, false, |_| mode);
            s.start().unwrap();
            wait_for_exit(&mut s);
            assert_eq!(s.state, State::Crashed, "{mode}");
            assert_eq!(s.failures, 1, "{mode}");
            assert_eq!(s.last_error_code(), Some(code), "{mode}");
            assert_eq!(s.backoff.delay, timing().retry, "{mode}");
            assert!(s.backoff.retry_at.is_some(), "{mode}");
            assert_eq!(s.reaped_generation, Some(1), "{mode}");
            f.assert_reaped();
        }
    }

    #[test]
    fn worker_setup_exit_codes_disable_without_a_streak_or_retry() {
        for (mode, code) in [
            ("exit-before-ready-3", "E_WORKER_HANDSHAKE"),
            ("exit-before-ready-4", "E_WORKER_CONFIG"),
        ] {
            let f = fixture();
            let mut s = supervisor(&f, false, |_| mode);
            let observed = (
                s.start().err(),
                s.state,
                s.failures,
                s.last_error_code(),
                s.backoff.retry_at,
            );
            assert_eq!(
                observed,
                (
                    Some(SupervisorError::Disabled),
                    State::Disabled,
                    0,
                    Some(code),
                    None
                ),
                "{mode}"
            );
            let generation = s.generation;
            s.tick(Instant::now() + Duration::from_secs(3600)).unwrap();
            assert_eq!(
                (s.state, s.generation, s.failures),
                (State::Disabled, generation, 0),
                "{mode}"
            );
            f.assert_reaped();
        }
    }

    #[test]
    fn a_zero_exit_before_ready_is_a_launch_failure_and_recovers() {
        let f = fixture();
        let mut s = supervisor(&f, false, |generation| {
            if generation == 1 {
                "exit-before-ready-0"
            } else {
                "supervisor-clean"
            }
        });
        let observed = (
            s.start().err(),
            s.state,
            s.failures,
            s.last_error_code(),
            s.backoff.retry_at.is_some(),
            s.last_failure,
        );
        assert_eq!(
            observed,
            (
                Some(SupervisorError::Launch(LaunchError::Closed)),
                State::Crashed,
                1,
                Some("E_WORKER_CLOSED"),
                true,
                Some(LaunchError::Closed),
            )
        );
        f.assert_reaped();
        // The existing failure policy still provides recovery, not a silent stop.
        s.tick(s.backoff.retry_at.unwrap()).unwrap();
        assert_eq!((s.state, s.generation, s.failures), (State::Ready, 2, 1));
        assert_eq!(s.stop(), Ok(Some(StopVia::Quit)));
        f.assert_reaped();
    }

    #[test]
    fn repeated_zero_exits_before_ready_disable_through_the_failure_streak() {
        let f = fixture();
        let mut s = supervisor(&f, false, |_| "exit-before-ready-0");
        assert_eq!(s.start(), Err(SupervisorError::Launch(LaunchError::Closed)));
        s.tick(s.backoff.retry_at.unwrap()).unwrap_err();
        assert_eq!((s.state, s.failures, s.generation), (State::Crashed, 2, 2));
        s.tick(s.backoff.retry_at.unwrap()).unwrap_err();
        assert_eq!((s.state, s.failures, s.generation), (State::Disabled, 3, 3));
        assert_eq!(
            (s.last_error_code(), s.backoff.retry_at),
            (Some("E_WORKER_CLOSED"), None)
        );
        f.assert_reaped();
        assert_eq!(s.start(), Err(SupervisorError::Disabled));
        s.tick(Instant::now() + Duration::from_secs(3600)).unwrap();
        assert_eq!((s.state, s.generation), (State::Disabled, 3));
    }

    #[test]
    fn a_zero_exit_after_ready_stays_a_normal_stop() {
        let f = fixture();
        let mut s = supervisor(&f, false, |_| "exit-after-ready-0");
        s.start().unwrap();
        wait_for_exit(&mut s);
        assert_eq!(
            (s.state, s.failures, s.last_error_code(), s.backoff.retry_at),
            (State::Stopped, 0, None, None)
        );
        assert_eq!(s.reaped_generation, Some(1));
        let generation = s.generation;
        s.tick(Instant::now() + Duration::from_secs(3600)).unwrap();
        assert_eq!((s.state, s.generation), (State::Stopped, generation));
        f.assert_reaped();
    }

    #[test]
    fn host_launch_errors_keep_their_code_and_the_failure_streak() {
        for (cause, code) in [
            (LaunchError::Entry, "E_ENTRY"),
            (LaunchError::Timeout, "E_TIMEOUT"),
        ] {
            let f = fixture();
            let mut s = Supervisor::new(&f.manifest, &f.package, &f.data, false, timing());
            s.launcher = Some(Box::new(move |_, _| Err(cause.into())));
            let observed = (
                s.start().err(),
                s.state,
                s.failures,
                s.last_error_code(),
                s.backoff.retry_at.is_some(),
            );
            assert_eq!(
                observed,
                (
                    Some(SupervisorError::Launch(cause)),
                    State::Crashed,
                    1,
                    Some(code),
                    true
                ),
                "{code}"
            );
            assert!(!f.data.join("report.json").exists(), "{code}");
        }
    }

    #[test]
    fn a_host_detected_failure_keeps_its_code_after_the_host_kills_the_worker() {
        let f = fixture();
        let mut s = supervisor(&f, false, |_| "invalid-after-ready");
        s.start().unwrap();
        wait_for_exit(&mut s);
        assert_eq!(s.state, State::Crashed);
        assert_eq!(s.failures, 1);
        assert_eq!(s.last_error_code(), Some("E_PROTOCOL"));
        assert_eq!(s.reaped_generation, Some(1));
        f.assert_reaped();
    }

    #[test]
    fn an_explicit_start_from_disabled_clears_the_streak_and_launches() {
        let f = fixture();
        let mut s = supervisor(&f, false, |generation| {
            if generation <= 3 {
                "exit-after-ready-1"
            } else {
                "supervisor-clean"
            }
        });
        s.start().unwrap();
        for generation in 1..=3 {
            wait_for_exit(&mut s);
            assert_eq!(s.failures, generation);
            if generation < 3 {
                s.tick(s.backoff.retry_at.unwrap()).unwrap();
            }
        }
        assert_eq!((s.state, s.failures), (State::Disabled, 3));
        assert_eq!(s.start_explicit(), Ok(()));
        assert_eq!((s.state, s.failures, s.generation), (State::Ready, 0, 4));
        assert_eq!(s.stop(), Ok(Some(StopVia::Quit)));
        f.assert_reaped();
    }

    #[test]
    fn a_wire_runtime_error_is_the_last_error_without_a_transition() {
        let f = fixture();
        let mut s = supervisor(&f, false, |_| "supervisor-wire-error");
        s.start().unwrap();
        let until = Instant::now() + Duration::from_secs(5);
        while s.last_error_code().is_none() {
            assert!(Instant::now() < until, "wire error was not recorded");
            s.tick(Instant::now()).unwrap();
            std::thread::yield_now();
        }
        assert_eq!(
            (s.last_error_code(), s.state, s.failures),
            (Some("E_AUDIO_DEVICE"), State::Ready, 0)
        );
        assert_eq!(s.stop(), Ok(Some(StopVia::Quit)));
        assert_eq!((s.state, s.last_error_code()), (State::Stopped, None));
        assert_eq!(s.reaped_generation, Some(1));
        assert!(s.backoff.retry_at.is_none());
        f.assert_reaped();
    }

    #[test]
    fn startup_cleanup_failure_prevails_over_natural_exit() {
        let f = fixture();
        for code in [0, 1, 3, 4] {
            let mut s = supervisor(&f, false, |_| unreachable!());
            s.launcher = Some(Box::new(move |_, _| Err(StartupError {
                cause: LaunchError::Closed,
                stderr_tail: String::new(),
                cleanup: Some(LaunchError::Cleanup),
                exit: Some(WorkerExit::Code(code)),
            })));
            assert_eq!(s.start().err().map(|e| e.code()), Some("E_WORKER_CLEANUP"));
            assert_eq!(s.last_error_code(), Some("E_WORKER_CLEANUP"));
            assert_eq!((s.state, s.reaped_generation, s.backoff.retry_at),
                (State::Disabled, None, None));
            assert!(s.cleanup_failed, "startup exit {code} was not reaped");
            assert_eq!(s.stop(), Err(SupervisorError::Launch(LaunchError::Cleanup)));
            assert!(s.start_explicit().is_err());
            assert_eq!((s.state, s.generation), (State::Disabled, 1));
        }
    }

    #[test]
    fn explicit_quit_classifies_natural_failures_without_retrying() {
        for (mode, code, before, failures, state) in [
            ("supervisor-quit-exit-1", "E_WORKER_CRASH", 0, 1, State::Stopped),
            ("supervisor-quit-exit-2", "E_WORKER_PROTOCOL", 2, 3, State::Disabled),
            ("supervisor-quit-exit-3", "E_WORKER_HANDSHAKE", 0, 0, State::Disabled),
            ("supervisor-quit-exit-4", "E_WORKER_CONFIG", 0, 0, State::Disabled),
            ("supervisor-quit-exit-9", "E_WORKER_EXIT", 0, 1, State::Stopped),
        ] {
            let f = fixture();
            let mut s = supervisor(&f, false, |_| mode);
            s.start().unwrap();
            s.failures = before;
            assert_eq!(s.stop(), Ok(Some(StopVia::Quit)), "{mode}");
            assert_eq!((s.state, s.last_error_code(), s.failures),
                (state, Some(code), failures), "{mode}");
            assert!(s.backoff.retry_at.is_none());
            s.tick(Instant::now() + Duration::from_secs(1)).unwrap();
            assert_eq!((s.generation, s.reaped_generation), (1, Some(1)));
            f.assert_reaped();
        }
    }

    #[test]
    fn explicit_stop_escalation_preserves_the_prior_failure() {
        for (mode, via) in [("supervisor-term", StopVia::Term), ("supervisor-kill", StopVia::Kill)] {
            let f = fixture();
            let mut s = supervisor(&f, false, |_| mode);
            s.start().unwrap();
            s.last_failure = Some(LaunchError::Exit(WorkerExit::Code(1)));
            s.last_error = Some("E_MODEL");
            s.failures = 1;
            assert_eq!(s.stop(), Ok(Some(via)));
            assert_eq!((s.state, s.last_error_code(), s.failures),
                (State::Stopped, Some("E_MODEL"), 1));
            assert_eq!(s.last_failure, Some(LaunchError::Exit(WorkerExit::Code(1))));
            assert!(s.backoff.retry_at.is_none());
            assert_eq!(s.reaped_generation, Some(1));
            f.assert_reaped();
        }
    }

    #[test]
    fn failed_stop_reap_surfaces_the_closed_cleanup_cause() {
        let f = fixture();
        let mut s = supervisor(&f, false, |_| "exit-after-ready-0");
        s.start().unwrap();
        let pid = f.report()["pid"].as_i64().unwrap() as libc::pid_t;
        assert_eq!(unsafe { libc::waitpid(pid, std::ptr::null_mut(), 0) }, pid);
        assert_eq!(s.stop().err().map(|error| error.code()), Some("E_WORKER_CLEANUP"));
        // Repeating the same stop cannot turn the unconfirmed reap into success.
        assert_eq!(s.stop().err().map(|error| error.code()), Some("E_WORKER_CLEANUP"));
        assert!(s.cleanup_failed);
        assert_eq!((s.state, s.reaped_generation), (State::Crashed, None));
        assert_eq!(s.last_error_code(), Some("E_WORKER_CLEANUP"));
        assert!(s.backoff.retry_at.is_none());
    }

    #[test]
    fn a_seeded_generation_never_reuses_the_previous_owner_reap() {
        let f = fixture();
        let mut s = supervisor(&f, false, |_| "supervisor-clean");
        s.seed(4);
        s.start().unwrap();
        assert_eq!(s.generation, 5);
        assert!(!Port::reaped(&s, 4));
        s.stop().unwrap();
        assert!(Port::reaped(&s, 5));
        assert!(!Port::reaped(&s, 4));
    }

    #[test]
    fn s4_u1a_a_reservation_holds_the_generation_and_fences_a_second_start() {
        let f = Arc::new(fixture());
        let mut s = owned(&f, "supervisor-clean");
        let _ticket = s.start_reserved().unwrap();
        assert_eq!(s.state(), State::Starting);
        assert_eq!(s.generation, 1);
        assert!(s.reserved(1));
        let observed = s.take_observations();
        assert_eq!(observed.len(), 1);
        assert_eq!(
            (observed[0].state, observed[0].generation),
            (State::Starting, 1)
        );
        assert_eq!((observed[0].failures, observed[0].last_error), (0, None));
        // Neither entry point may take a second reservation or a generation.
        assert_eq!(s.start_reserved().err(), Some(SupervisorError::Busy));
        assert_eq!(s.start(), Err(SupervisorError::Busy));
        assert!(!s.reserved(2));
        assert_eq!((s.state(), s.generation), (State::Starting, 1));
        assert!(s.take_observations().is_empty());
    }

    #[test]
    fn s4_u1a_stop_during_an_in_flight_launch_waits_for_the_reap() {
        let f = Arc::new(fixture());
        let mut s = owned(&f, "supervisor-clean");
        let (generation, launch) = s.start_reserved().unwrap().launch();
        let worker = spawned(launch);
        assert!(f.data.join("report.json").exists(), "no child to fence");
        assert_eq!(s.stop(), Ok(None));
        assert_eq!(s.state(), State::Stopping);
        assert_eq!(s.generation, 1);
        assert!(!s.reserved(generation));
        // No terminal phase is claimed while the child is still alive.
        assert_eq!(s.start_reserved().err(), Some(SupervisorError::Busy));
        // A late adoption is refused, so `ready` is never published for it.
        let mut worker = s.adopt(generation, worker).expect("never adopts");
        assert_eq!((s.state(), s.generation), (State::Stopping, 1));
        s.discarded(worker.kill_and_reap().is_ok());
        assert_eq!((s.state(), s.reaped_generation), (State::Stopped, Some(1)));
        let observed: Vec<State> = s.take_observations().iter().map(|o| o.state).collect();
        assert_eq!(observed, [State::Starting, State::Stopping, State::Stopped]);
        f.assert_reaped();
        // The generation is claimed again only after the confirmed reap.
        let _ticket = s.start_reserved().unwrap();
        assert_eq!((s.state(), s.generation), (State::Starting, 2));
    }

    #[test]
    fn lease_readiness_requires_a_live_audio_worker() {
        let f = fixture();
        let mut s = supervisor(&f, false, |_| "supervisor-clean");
        assert!(!s.lease_ready());
        s.start().unwrap();
        assert!(s.lease_ready());
        assert_eq!(s.stop(), Ok(Some(StopVia::Quit)));
        assert!(!s.lease_ready());
        f.assert_reaped();

        let f = fixture();
        let mut s = supervisor(&f, false, |_| "superset");
        s.start().unwrap();
        assert!(!s.lease_ready(), "audio.frames was not negotiated");
        s.stop().unwrap();
        f.assert_reaped();
    }

    #[test]
    fn s4_u1a_adoption_settles_ready_and_a_failed_reservation_keeps_the_policy() {
        let f = Arc::new(fixture());
        let mut s = owned(&f, "supervisor-clean");
        let (generation, launch) = s.start_reserved().unwrap().launch();
        assert!(s.adopt(generation, spawned(launch)).is_none());
        assert_eq!(
            (s.state(), s.generation, s.lease_ready()),
            (State::Ready, 1, true)
        );
        assert_eq!(s.stop(), Ok(Some(StopVia::Quit)));
        assert_eq!((s.state(), s.reaped_generation), (State::Stopped, Some(1)));
        f.assert_reaped();
        // A setup refusal settles exactly as the single-lock launch did.
        let f = Arc::new(fixture());
        let mut s = owned(&f, "exit-before-ready-3");
        let (generation, launch) = s.start_reserved().unwrap().launch();
        let Err(failure) = launch else {
            panic!("a setup refusal cannot spawn")
        };
        s.failed(generation, failure);
        assert_eq!(
            (s.state(), s.failures, s.last_error_code()),
            (State::Disabled, 0, Some("E_WORKER_HANDSHAKE"))
        );
        assert!(s.backoff.retry_at.is_none());
        assert!(!s.reserved(generation));
        f.assert_reaped();
        // A host failure keeps its code and the streak, including the tick
        // restart that still launches through the same policy.
        let f = fixture();
        let mut s = Supervisor::new(&f.manifest, &f.package, &f.data, false, timing());
        s.launcher = Some(Box::new(|_, _| Err(LaunchError::Entry.into())));
        assert_eq!(
            s.start_explicit().err(),
            Some(SupervisorError::Launch(LaunchError::Entry))
        );
        assert_eq!(
            (s.state(), s.failures, s.last_error_code()),
            (State::Crashed, 1, Some("E_ENTRY"))
        );
        s.tick(s.backoff.retry_at.unwrap()).unwrap_err();
        assert_eq!(s.failures, 2);
        assert_eq!(s.state(), State::Crashed);
        s.tick(s.backoff.retry_at.unwrap()).unwrap_err();
        assert_eq!(s.failures, 3);
        assert_eq!((s.state(), s.generation), (State::Disabled, 3));
        assert_eq!(s.last_error_code(), Some("E_ENTRY"));
        assert_eq!(s.backoff.retry_at, None);
    }

    #[test]
    fn s4_u1a_a_discarded_launch_with_a_failed_reap_latches_cleanup() {
        let f = Arc::new(fixture());
        let mut s = owned(&f, "supervisor-clean");
        drop(s.start_reserved().unwrap());
        assert_eq!(s.stop(), Ok(None));
        s.discarded(false);
        assert!(s.cleanup_failed);
        assert_eq!(
            (s.state(), s.generation, s.last_error_code()),
            (State::Disabled, 1, Some("E_WORKER_CLEANUP"))
        );
        assert!(s.backoff.retry_at.is_none());
        let observed: Vec<State> = s.take_observations().iter().map(|o| o.state).collect();
        assert_eq!(
            observed,
            [
                State::Starting,
                State::Stopping,
                State::Crashed,
                State::Disabled,
                State::Disabled
            ]
        );
        // The existing stop failure path is exactly what an unconfirmed reap has.
        assert_eq!(
            s.stop().err().map(|error| error.code()),
            Some("E_WORKER_CLEANUP")
        );
        assert_eq!(s.start(), Err(SupervisorError::Disabled));
    }
}
