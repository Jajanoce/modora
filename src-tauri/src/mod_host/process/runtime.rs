//! Serialized runtime owner for installed process mods.
//!
//! The owner lives beside the host so one slot mutex serializes the registry
//! gate, `launch-settings.json` delivery, the spawn and the registry commit that
//! stops a process. It only owns supervisors, the idle microphone broker and the
//! per-mod view sequence; callers drain ordered events outside the lock.

use serde::Serialize;

/// The frozen process projection of Addendum C. Fields never carry free text.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProcessView {
    pub(crate) state: &'static str,
    pub(crate) mic: &'static str,
    pub(crate) generation: u64,
    pub(crate) sequence: u64,
    pub(crate) failures: u32,
    pub(crate) last_error: Option<&'static str>,
}

#[cfg(target_os = "linux")]
pub(in crate::mod_host) use imp::ProcessRuntime;
#[cfg(all(test, target_os = "linux"))]
pub(crate) use imp::TestWorker;

#[cfg(target_os = "linux")]
mod imp {
    use super::super::{
        broker::{Broker, RELEASE_TIMEOUT},
        launcher::{LaunchError, RunningWorker, StartupError},
        supervisor::{Observation, State, Supervisor, SupervisorError, Timing},
    };
    use super::ProcessView;
    use crate::mod_host::{host::Host, manifest::ModKind};
    use std::{
        collections::BTreeMap,
        time::{Duration, Instant},
    };

    #[cfg(test)]
    use std::sync::Arc;

    #[derive(Clone, PartialEq, Eq)]
    struct Base {
        state: &'static str,
        mic: &'static str,
        generation: u64,
        failures: u32,
        last_error: Option<&'static str>,
    }

    fn base(
        state: State,
        generation: u64,
        failures: u32,
        last_error: Option<&'static str>,
    ) -> Base {
        let state = match state {
            State::Installed | State::Stopped => "stopped",
            State::Starting => "starting",
            State::Ready | State::Active => "running",
            State::Stopping => "stopping",
            State::Crashed => "crashed",
            State::Disabled => "disabled",
        };
        Base {
            state,
            // I6b-2 owns the shared broker drive; until then a running process
            // reports the broker's default idle state.
            mic: if state == "running" { "idle" } else { "stopped" },
            generation,
            failures,
            last_error,
        }
    }

    impl Base {
        fn view(&self, sequence: u64) -> ProcessView {
            ProcessView {
                state: self.state,
                mic: self.mic,
                generation: self.generation,
                sequence,
                failures: self.failures,
                last_error: self.last_error,
            }
        }
    }

    pub(in crate::mod_host) struct ProcessRuntime {
        workers: BTreeMap<String, Supervisor<'static>>,
        last: BTreeMap<String, Base>,
        sequence: BTreeMap<String, u64>,
        pending: Vec<(String, ProcessView)>,
        safe_mode: bool,
        /// The one shared microphone owner; I6b-2 drives it.
        #[allow(dead_code)]
        broker: Broker<'static>,
        #[cfg(test)]
        factory: Option<Factory>,
    }

    #[cfg(test)]
    pub(crate) type Factory = Arc<
        dyn Fn(&str, u64, Duration) -> Result<RunningWorker, StartupError> + Send + Sync,
    >;

    impl ProcessRuntime {
        pub(in crate::mod_host) fn new(safe_mode: bool) -> Self {
            Self {
                workers: BTreeMap::new(),
                last: BTreeMap::new(),
                sequence: BTreeMap::new(),
                pending: Vec::new(),
                safe_mode,
                broker: Broker::new(safe_mode, RELEASE_TIMEOUT),
                #[cfg(test)]
                factory: None,
            }
        }

        fn base(&self, id: &str) -> Base {
            self.workers.get(id).map_or_else(
                || base(State::Stopped, 0, 0, None),
                |worker| {
                    base(
                        worker.state(),
                        worker.generation,
                        worker.failures(),
                        worker.last_error_code(),
                    )
                },
            )
        }

        pub(in crate::mod_host) fn view(&self, id: &str) -> ProcessView {
            self.base(id)
                .view(self.sequence.get(id).copied().unwrap_or_default())
        }

        /// Queues one event, and only when the projection actually changed.
        fn emit(&mut self, id: &str, base: Base) {
            if self.last.get(id) == Some(&base) {
                return;
            }
            let sequence = {
                let next = self.sequence.entry(id.to_owned()).or_insert(0);
                *next = next.saturating_add(1);
                *next
            };
            self.last.insert(id.to_owned(), base.clone());
            self.pending.push((id.to_owned(), base.view(sequence)));
        }

        /// Drains every phase the supervisor recorded, in occurrence order. No
        /// caller re-enters the slot lock while these views are built.
        fn observe(&mut self, id: &str) {
            let observations: Vec<Observation> = match self.workers.get_mut(id) {
                Some(worker) => worker.take_observations(),
                None => return,
            };
            for observation in observations {
                let base = base(
                    observation.state,
                    observation.generation,
                    observation.failures,
                    observation.last_error,
                );
                self.emit(id, base);
            }
        }

        pub(in crate::mod_host) fn start(
            &mut self,
            host: &Host,
            id: &str,
        ) -> Result<ProcessView, &'static str> {
            if let Some(worker) = self.workers.get(id) {
                if worker.cleanup_failed {
                    return Err("E_WORKER_CLEANUP");
                }
                match worker.state() {
                    State::Starting | State::Ready | State::Active | State::Crashed => {
                        return Ok(self.view(id));
                    }
                    State::Stopping => return Err("E_BUSY"),
                    State::Installed | State::Stopped | State::Disabled => {}
                }
            }
            // The host gate and the prelaunch settings write happen inside the
            // same locked transaction, immediately before the spawn.
            let input = host.prepare_launch(id)?;
            match self.workers.get_mut(id) {
                Some(worker) => {
                    worker.set_launch(input.manifest, input.package_dir, input.data_dir)
                }
                None => {
                    let mut worker = Supervisor::owned(
                        input.manifest,
                        input.package_dir,
                        input.data_dir,
                        self.safe_mode,
                        Timing::default(),
                    );
                    // The previous owner's last view knows its generation.
                    let seed = self.last.get(id).map_or(0, |base| base.generation);
                    worker.seed(seed);
                    #[cfg(test)]
                    if let Some(factory) = self.factory.clone() {
                        let id = id.to_owned();
                        worker.injected = Some(std::sync::Arc::new(move |generation, timeout| {
                            factory(&id, generation, timeout)
                        }));
                    }
                    self.workers.insert(id.to_owned(), worker);
                }
            }
            let result = self
                .workers
                .get_mut(id)
                .expect("worker was just created")
                .start_explicit();
            self.observe(id);
            match result {
                Ok(()) => Ok(self.view(id)),
                Err(SupervisorError::SafeMode) => Err("E_SAFE_MODE"),
                Err(SupervisorError::Disabled) => Err("E_DISABLED"),
                Err(SupervisorError::Busy) => Err("E_BUSY"),
                Err(SupervisorError::Launch(cause)) if cause == LaunchError::Cleanup => {
                    Err("E_WORKER_CLEANUP")
                }
                Err(SupervisorError::Launch(_)) => {
                    if self
                        .workers
                        .get(id)
                        .is_some_and(|worker| worker.state() == State::Disabled)
                    {
                        Err("E_DISABLED")
                    } else {
                        Ok(self.view(id))
                    }
                }
            }
        }

        pub(in crate::mod_host) fn stop(
            &mut self,
            host: &Host,
            id: &str,
        ) -> Result<ProcessView, &'static str> {
            if host.installed_kind(id)? != ModKind::Process {
                return Err("E_NOT_PROCESS");
            }
            self.stop_worker(id)?;
            Ok(self.view(id))
        }

        fn stop_worker(&mut self, id: &str) -> Result<(), &'static str> {
            let result = match self.workers.get_mut(id) {
                Some(worker) => worker.stop().map(|_| ()).map_err(|error| error.code()),
                None => Ok(()),
            };
            self.observe(id);
            result
        }

        pub(in crate::mod_host) fn stop_for_registry(
            &mut self,
            id: &str,
        ) -> Result<(), &'static str> {
            self.stop_worker(id)
        }

        /// One bounded tick over the owned workers. A restart needs a fresh gate
        /// and a current `launch-settings.json` write before its spawn.
        pub(in crate::mod_host) fn tick(
            &mut self,
            host: &Host,
            now: Instant,
        ) -> Vec<(String, ProcessView)> {
            let ids: Vec<String> = self.workers.keys().cloned().collect();
            for id in ids {
                if self.workers.get(&id).is_some_and(|worker| worker.restart_due(now)) {
                    match host.prepare_launch(&id) {
                        Ok(input) => {
                            if let Some(worker) = self.workers.get_mut(&id) {
                                worker.set_launch(input.manifest, input.package_dir, input.data_dir);
                            }
                        }
                        Err(code) => {
                            if let Some(worker) = self.workers.get_mut(&id) {
                                if code == "E_STORAGE" {
                                    worker.fail_launch(LaunchError::Data, now);
                                } else {
                                    let _ = worker.stop();
                                    worker.abandon(code);
                                }
                            }
                        }
                    }
                }
                if let Some(worker) = self.workers.get_mut(&id) {
                    let _ = worker.tick(now);
                }
                self.observe(&id);
            }
            self.take_pending()
        }

        /// A reinstall must not accept a queued event or generation from the old
        /// owner: the sequence advances and its retained view seeds the next one.
        pub(in crate::mod_host) fn remove(&mut self, id: &str) {
            if self
                .workers
                .get(id)
                .is_some_and(|worker| worker.cleanup_failed)
            {
                return;
            }
            self.workers.remove(id);
            let next = self.sequence.entry(id.to_owned()).or_insert(0);
            *next = next.saturating_add(1);
        }

        pub(in crate::mod_host) fn shutdown(&mut self) {
            let mut workers: Vec<_> = std::mem::take(&mut self.workers).into_values().collect();
            let _ = Supervisor::stop_all(&mut workers);
        }

        pub(in crate::mod_host) fn take_pending(&mut self) -> Vec<(String, ProcessView)> {
            std::mem::take(&mut self.pending)
        }

        #[cfg(test)]
        pub(in crate::mod_host) fn inject_fixture(
            &mut self,
            mode: impl Fn(u64) -> &'static str + Send + Sync + 'static,
        ) -> std::sync::Arc<TestWorker> {
            let fixture = std::sync::Arc::new(super::super::launcher::tests::Fixture::new());
            let starts = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let launch = std::sync::Arc::clone(&fixture);
            let counter = std::sync::Arc::clone(&starts);
            let mode = std::sync::Arc::new(mode);
            self.factory = Some(std::sync::Arc::new(move |_, generation, timeout| {
                use std::sync::atomic::Ordering;
                counter.fetch_add(1, Ordering::SeqCst);
                launch.start_generation(mode(generation), generation, timeout)
            }));
            std::sync::Arc::new(TestWorker { fixture, starts })
        }
    }

    #[cfg(test)]
    pub(crate) struct TestWorker {
        fixture: std::sync::Arc<super::super::launcher::tests::Fixture>,
        starts: std::sync::Arc<std::sync::atomic::AtomicUsize>,
    }

    #[cfg(test)]
    impl TestWorker {
        pub(crate) fn data(&self) -> &std::path::Path {
            &self.fixture.data
        }

        pub(crate) fn starts(&self) -> usize {
            use std::sync::atomic::Ordering;
            self.starts.load(Ordering::SeqCst)
        }

        pub(crate) fn assert_reaped(&self) {
            self.fixture.assert_reaped();
        }
    }
}

#[cfg(not(target_os = "linux"))]
mod imp {
    use super::ProcessView;
    use crate::mod_host::host::Host;
    use std::time::Instant;

    pub(in crate::mod_host) struct ProcessRuntime;

    #[rustfmt::skip] // The unsupported platform refuses every operation.
    impl ProcessRuntime {
        pub(in crate::mod_host) fn new(_: bool) -> Self { Self }
        pub(in crate::mod_host) fn view(&self, _: &str) -> ProcessView { ProcessView { state: "stopped", mic: "stopped", generation: 0, sequence: 0, failures: 0, last_error: Some("E_UNSUPPORTED") } }
        pub(in crate::mod_host) fn start(&mut self, _: &Host, _: &str) -> Result<ProcessView, &'static str> { Err("E_UNSUPPORTED") }
        pub(in crate::mod_host) fn stop(&mut self, _: &Host, _: &str) -> Result<ProcessView, &'static str> { Err("E_UNSUPPORTED") }
        pub(in crate::mod_host) fn stop_for_registry(&mut self, _: &str) -> Result<(), &'static str> { Ok(()) }
        pub(in crate::mod_host) fn tick(&mut self, _: &Host, _: Instant) -> Vec<(String, ProcessView)> { Vec::new() }
        pub(in crate::mod_host) fn remove(&mut self, _: &str) {}
        pub(in crate::mod_host) fn shutdown(&mut self) {}
        pub(in crate::mod_host) fn take_pending(&mut self) -> Vec<(String, ProcessView)> { Vec::new() }
    }
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::{ProcessRuntime, ProcessView, TestWorker};
    use crate::mod_host::{host::Host, import::sha256};
    use serde_json::json;
    use std::{
        fs,
        os::unix::fs::PermissionsExt,
        path::Path,
        time::{Duration, Instant},
    };

    fn host(directory: &Path) -> Host {
        let source = directory.join("process");
        fs::create_dir_all(source.join("bin")).unwrap();
        let entry = source.join("bin/worker");
        fs::write(&entry, b"fixture worker").unwrap();
        fs::set_permissions(&entry, fs::Permissions::from_mode(0o700)).unwrap();
        let path = source.join("mod.json");
        let bytes = serde_json::to_vec(&json!({
            "schemaVersion": 2, "kind": "process", "id": "fixture.worker",
            "version": "1.0.0", "hostApi": {"min": "1.0.0", "max": "1.0.0"},
            "entry": "bin/worker",
            "platforms": [{"os": "linux", "arch": std::env::consts::ARCH,
                "digest": sha256(b"fixture worker")}],
            "capabilities": ["audio.frames"], "settings": {},
        }))
        .unwrap();
        fs::write(&path, bytes).unwrap();
        let mut host = Host::open(&directory.join("host"), Vec::new()).unwrap();
        let approved = host.approve_import(&path, 1, 0).unwrap();
        let installed = host.install(&path, 2, approved.revision).unwrap();
        host.activate("fixture.worker", installed.revision).unwrap();
        host
    }

    fn phases(events: Vec<(String, ProcessView)>) -> Vec<(&'static str, u64)> {
        events
            .into_iter()
            .map(|(_, view)| (view.state, view.sequence))
            .collect()
    }

    fn wait_for_pid(worker: &TestWorker) -> libc::pid_t {
        let until = Instant::now() + Duration::from_secs(5);
        loop {
            if let Ok(report) = fs::read(worker.data().join("report.json")) {
                let report: serde_json::Value = serde_json::from_slice(&report).unwrap();
                return report["pid"].as_i64().unwrap() as libc::pid_t;
            }
            assert!(Instant::now() < until, "worker did not report");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    fn reap_externally(worker: &TestWorker) {
        let pid = wait_for_pid(worker);
        assert_eq!(unsafe { libc::waitpid(pid, std::ptr::null_mut(), 0) }, pid);
    }

    fn setup() -> (tempfile::TempDir, Host, ProcessRuntime) {
        let temp = tempfile::tempdir().unwrap();
        let host = host(temp.path());
        (temp, host, ProcessRuntime::new(false))
    }

    #[test]
    fn start_and_stop_keep_every_phase_in_the_ordered_drain() {
        let (_temp, host, mut runtime) = setup();
        let worker = runtime.inject_fixture(|_| "supervisor-clean");
        let running = runtime.start(&host, "fixture.worker").unwrap();
        assert_eq!((running.state, running.generation, running.sequence), ("running", 1, 2));
        assert_eq!(phases(runtime.take_pending()), [("starting", 1), ("running", 2)]);
        let stopped = runtime.stop(&host, "fixture.worker").unwrap();
        assert_eq!((stopped.state, stopped.sequence), ("stopped", 4));
        assert_eq!(phases(runtime.take_pending()), [("stopping", 3), ("stopped", 4)]);
        assert_eq!(worker.starts(), 1);
        worker.assert_reaped();
    }

    #[test]
    fn an_unconfirmed_reap_stays_failed_and_blocks_start_stop_registry_and_remove() {
        let (_temp, host, mut runtime) = setup();
        let worker = runtime.inject_fixture(|_| "exit-after-ready-0");
        runtime.start(&host, "fixture.worker").unwrap();
        reap_externally(&worker);
        runtime.take_pending();
        let refused = Some("E_WORKER_CLEANUP");
        assert_eq!(runtime.stop_for_registry("fixture.worker").err(), refused);
        assert_eq!(phases(runtime.take_pending()), [("stopping", 3), ("crashed", 4)]);
        for _ in 0..2 {
            assert_eq!(runtime.stop_for_registry("fixture.worker").err(), refused);
            assert_eq!(runtime.stop(&host, "fixture.worker").err(), refused);
        }
        let view = runtime.view("fixture.worker");
        assert_eq!((view.state, view.last_error), ("crashed", Some("E_WORKER_CLEANUP")));
        assert_eq!(runtime.start(&host, "fixture.worker").err(), Some("E_WORKER_CLEANUP"));
        assert!(runtime.take_pending().is_empty());
        runtime.remove("fixture.worker");
        assert_eq!(runtime.view("fixture.worker"), view);
        assert_eq!(worker.starts(), 1);
    }

    #[test]
    fn a_tick_reap_failure_uses_the_closed_cleanup_cause_and_never_restarts() {
        let (_temp, host, mut runtime) = setup();
        let worker = runtime.inject_fixture(|_| "exit-after-ready-0");
        runtime.start(&host, "fixture.worker").unwrap();
        reap_externally(&worker);
        runtime.take_pending();
        let mut now = Instant::now();
        for _ in 0..64 {
            if runtime.view("fixture.worker").state == "disabled" {
                break;
            }
            runtime.tick(&host, now);
            now += Duration::from_millis(100);
            std::thread::sleep(Duration::from_millis(10));
        }
        let view = runtime.view("fixture.worker");
        assert_eq!((view.state, view.last_error, view.failures), ("disabled", Some("E_WORKER_CLEANUP"), 1));
        runtime.tick(&host, now + Duration::from_secs(30));
        assert_eq!(runtime.start(&host, "fixture.worker").err(), Some("E_WORKER_CLEANUP"));
        assert_eq!(worker.starts(), 1);
        assert_eq!(runtime.view("fixture.worker").state, "disabled");
    }

    #[test]
    fn a_reinstall_advances_the_generation_and_sequence_past_the_old_owner() {
        let (_temp, host, mut runtime) = setup();
        let worker = runtime.inject_fixture(|_| "supervisor-clean");
        let first = runtime.start(&host, "fixture.worker").unwrap();
        let stopped = runtime.stop(&host, "fixture.worker").unwrap();
        runtime.take_pending();
        runtime.remove("fixture.worker");
        let second = runtime.start(&host, "fixture.worker").unwrap();
        assert_eq!(second.generation, first.generation + 1);
        assert!(second.sequence > stopped.sequence);
        assert_eq!(worker.starts(), 2);
    }
}
