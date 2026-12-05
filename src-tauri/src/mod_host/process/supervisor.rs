use super::{
    super::manifest::ProcessManifest,
    broker::{LeaseGate, Port},
    launcher::{launch_with_timeout, LaunchError, RunningWorker, StartupError},
    protocol::{HostToMod, ModToHost, Status},
};
use std::{
    path::Path,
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
    Box<dyn FnMut(u64, Duration) -> Result<RunningWorker, StartupError> + 'a>;

// One owner drives tick after start. No fleet lock is needed or held across I/O.
pub(super) struct Supervisor<'a> {
    manifest: &'a ProcessManifest,
    package: &'a Path,
    data: &'a Path,
    timing: Timing,
    safe_mode: bool,
    state: State,
    pub(super) generation: u64,
    failures: u32,
    backoff: Backoff,
    worker: Option<RunningWorker>,
    reaped_generation: Option<u64>,
    health: Option<Health>,
    pub(super) last_failure: Option<LaunchError>,
    pub(super) startup_error: Option<StartupError>,
    sink: Option<Box<dyn FnMut(State) + 'a>>,
    #[cfg(test)]
    pub(super) launcher: Option<TestLauncher<'a>>,
}

impl<'a> Supervisor<'a> {
    pub(super) fn new(
        manifest: &'a ProcessManifest,
        package: &'a Path,
        data: &'a Path,
        safe_mode: bool,
        timing: Timing,
    ) -> Self {
        Self {
            manifest,
            package,
            data,
            timing,
            safe_mode,
            state: State::Installed,
            generation: 0,
            failures: 0,
            backoff: Backoff::default(),
            worker: None,
            reaped_generation: None,
            health: None,
            last_failure: None,
            startup_error: None,
            sink: None,
            #[cfg(test)]
            launcher: None,
        }
    }

    pub(super) fn broker_id(&self) -> &'a str {
        &self.manifest.id
    }

    pub(super) fn state(&self) -> State {
        self.state
    }

    pub(super) fn on_state(&mut self, sink: impl FnMut(State) + 'a) {
        self.sink = Some(Box::new(sink));
    }

    fn transition(&mut self, state: State) {
        if self.state != state {
            self.state = state;
            if let Some(sink) = &mut self.sink {
                sink(state);
            }
        }
    }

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

    fn spawn(&mut self) -> Result<RunningWorker, StartupError> {
        #[cfg(test)]
        if let Some(launch) = &mut self.launcher {
            return launch(self.generation, self.timing.handshake);
        }
        launch_with_timeout(
            self.manifest,
            self.package,
            self.data,
            self.generation,
            self.timing.handshake,
        )
    }

    fn launch_next(&mut self) -> Result<(), SupervisorError> {
        self.backoff.retry_at = None;
        self.generation = self
            .generation
            .checked_add(1)
            .ok_or(SupervisorError::Disabled)?;
        self.transition(State::Starting);
        match self.spawn() {
            Ok(worker) => {
                self.worker = Some(worker);
                self.startup_error = None;
                self.health = Some(Health::new(Instant::now(), &self.timing));
                self.transition(State::Ready);
                Ok(())
            }
            Err(failure) => {
                let cause = failure.cause;
                let cleanup_failed = failure.cleanup.is_some();
                self.startup_error = Some(failure);
                self.record_failure(cause, Instant::now(), cleanup_failed);
                Err(SupervisorError::Launch(cause))
            }
        }
    }

    fn reset_streak_if_healthy(&mut self, now: Instant) {
        if self.health.as_ref().is_some_and(|health| {
            now.saturating_duration_since(health.ready_since) >= self.timing.reset
        }) {
            self.failures = 0;
        }
    }

    fn record_failure(&mut self, cause: LaunchError, now: Instant, cleanup_failed: bool) {
        // No additional Pong is needed when an exit is observed between checks.
        self.reset_streak_if_healthy(now);
        self.last_failure = Some(cause);
        self.health = None;
        self.transition(State::Crashed);
        self.failures = self.failures.saturating_add(1);
        if cleanup_failed || self.failures >= self.timing.limit {
            self.backoff.retry_at = None;
            self.transition(State::Disabled);
        } else {
            self.backoff.schedule(now, &self.timing, self.failures);
        }
    }

    fn fail_running(&mut self, cause: LaunchError, now: Instant) -> Result<(), SupervisorError> {
        let mut worker = self.worker.take().expect("live state owns its worker");
        let reap = worker.kill_and_reap();
        if reap.is_ok() {
            self.reaped_generation = Some(self.generation);
        }
        self.record_failure(cause, now, reap.is_err());
        reap.map_err(SupervisorError::Launch)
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
                Ok(msg) => tap(msg),
                Err(LaunchError::Timeout) => break, // No received event yet.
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
                return self.fail_running(cause, now);
            }
            health.pending = Some((nonce, Instant::now().max(now) + self.timing.health));
        }
        Ok(())
    }

    pub(super) fn stop(&mut self) -> Result<Option<StopVia>, SupervisorError> {
        self.backoff.retry_at = None;
        let Some(mut worker) = self.worker.take() else {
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
        let reap = worker.kill_and_reap();
        if reap.is_ok() {
            self.reaped_generation = Some(self.generation);
        }
        self.transition(if reap.is_ok() {
            State::Stopped
        } else {
            State::Crashed
        });
        reap.and(phase).map(Some).map_err(SupervisorError::Launch)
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
    fn reaped(&self, generation: u64) -> bool { self.reaped_generation == Some(generation) }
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
        mode: impl Fn(u64) -> &'static str + 'a,
    ) -> Supervisor<'a> {
        let mut s = Supervisor::new(&f.manifest, &f.package, &f.data, safe, timing());
        s.launcher = Some(Box::new(move |generation, timeout| {
            f.start_generation(mode(generation), generation, timeout)
        }));
        s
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
}
