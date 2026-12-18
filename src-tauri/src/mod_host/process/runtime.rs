//! Serialized runtime owner for installed process mods.
//!
//! The owner lives beside the host so one slot mutex serializes the registry
//! gate, `launch-settings.json` delivery, the reservation and the registry
//! commit that stops a process; spawn, handshake and reap run outside the lock,
//! so the reservation and its generation are the fence instead.

use serde::Serialize;

/// Main-window event carrying one ordered `{id, process}` view change.
pub(crate) const PROCESS_EVENT: &str = "mod-host-process";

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

/// `mod_host_process_status` result: every installed process mod, stopped included.
#[derive(Serialize)]
pub(crate) struct ProcessStatus {
    pub(crate) processes: Vec<ProcessStatusEntry>,
}

#[derive(Serialize)]
pub(crate) struct ProcessStatusEntry {
    pub(crate) id: String,
    #[serde(flatten)]
    pub(crate) process: ProcessView,
}

use super::launcher::{RunningWorker, StartupError};
use super::supervisor::LaunchTicket;

/// Phase-one outcome of an explicit start: the reservation leaves the lock.
pub(in crate::mod_host) enum Reserved {
    Current(ProcessView),
    Launch(LaunchTicket),
}

/// The spawn outcome of one reservation, opaque outside the process module.
pub(in crate::mod_host) struct Launched(Result<RunningWorker, StartupError>);

/// Runs a reserved launch with no slot lock held, keeping its child private.
pub(in crate::mod_host) fn launch_ticket(ticket: LaunchTicket) -> (u64, Launched) {
    let (generation, launched) = ticket.launch();
    (generation, Launched(launched))
}

/// Phase-three outcome of an explicit start.
pub(in crate::mod_host) enum Settled {
    /// The reservation was current: the launch outcome is already recorded.
    Done(Result<ProcessView, &'static str>),
    /// Cancelled: kill and reap the child outside the lock, then `discarded`.
    Discard(Option<Box<dyn FnOnce() -> bool + Send>>),
}

#[cfg(target_os = "linux")]
pub(in crate::mod_host) use imp::ProcessRuntime;
#[cfg(all(test, target_os = "linux"))]
pub(crate) use imp::TestWorker;

#[cfg(target_os = "linux")]
mod imp {
    use super::super::{
        broker::{AudioState, Broker, Candidate, Error as BrokerError, RELEASE_TIMEOUT},
        facade::{
            ConversationFlags, Facade, Intent, IntentBuffer, WakeBargeInNotice,
            WAKE_BARGE_IN_MOD_ID,
        },
        launcher::{LaunchError, RunningWorker, StartupError},
        supervisor::{LaunchTicket, State, Supervisor, SupervisorError, Timing},
    };
    use super::{Launched, ProcessStatus, ProcessStatusEntry, ProcessView, Reserved, Settled};
    use crate::mod_host::{
        host::{Host, Snapshot},
        manifest::ModKind,
    };
    use std::{
        collections::BTreeMap,
        time::{Duration, Instant},
    };

    /// The command refusal for a pause or resume on a process that is not running.
    const NOT_RUNNING: &str = "E_NOT_RUNNING";

    #[cfg(test)]
    use std::sync::{Arc, Mutex};

    /// Test-owned record of the host-verified launch selection, captured before
    /// the synthetic factory replaces the installed executable.
    #[cfg(test)]
    #[derive(Clone, Debug, PartialEq, Eq)]
    pub(crate) struct LaunchSelection {
        pub(crate) version: String,
        pub(crate) package_dir: std::path::PathBuf,
        pub(crate) digest: String,
    }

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
        mic: &'static str,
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
            mic,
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
        /// The private activation gate: a production construction is dormant
        /// until the registered runtime attaches its conversation mailbox.
        enabled: bool,
        /// Experimental wake barge-in admission. Default off; no public command,
        /// persisted preference, UI or mod protocol change enables it. Future
        /// T3 host wiring owns the opt-in through `set_wake_barge_in`.
        wake_barge_in: bool,
        /// The single queued typed notice; only delivered while it still
        /// matches the current wake-only owner/epoch and playback state.
        wake_barge_in_notice: Option<WakeBargeInNotice>,
        /// Latches an unconfirmed shutdown reap so no later call can claim a
        /// clean run after the owned workers map is already empty.
        shutdown_unconfirmed: bool,
        /// Launches that left the slot lock and have not recorded their outcome
        /// yet: shutdown waits for these to settle before it sweeps.
        in_flight: usize,
        /// Automatic restarts this tick reserved and the caller still has to run
        /// with no slot lock held.
        restarts: Vec<(String, LaunchTicket)>,
        /// One drive and at most one automatic grant per tick.
        broker: Broker<'static>,
        /// The one conversation facade: intents are buffered and published by the outbox.
        facade: Facade<IntentBuffer>,
        #[cfg(test)]
        factory: Option<Factory>,
        #[cfg(test)]
        selections: Option<Arc<Mutex<Vec<LaunchSelection>>>>,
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
                enabled: false,
                wake_barge_in: false,
                wake_barge_in_notice: None,
                shutdown_unconfirmed: false,
                in_flight: 0,
                restarts: Vec::new(),
                broker: Broker::new(safe_mode, RELEASE_TIMEOUT),
                facade: Facade::new(IntentBuffer::default()),
                #[cfg(test)]
                factory: None,
                #[cfg(test)]
                selections: None,
            }
        }

        /// Enables the one broker and facade owner after the registered runtime
        /// attached its seeded conversation mailbox. A dormant owner keeps only
        /// supervision and restart, so no grant can precede the attachment.
        pub(in crate::mod_host) fn enable(&mut self) {
            self.enabled = true;
        }

        /// T3 integration seam: enables the experimental wake-only admission.
        /// It stays off unless trusted host wiring calls this explicitly; T1
        /// exposes no command, preference or UI for it. Disabling it revokes any
        /// active wake-only epoch on the next drive through the TTS barrier.
        pub(in crate::mod_host) fn set_wake_barge_in(&mut self, enabled: bool) {
            self.wake_barge_in = enabled;
            self.broker.set_wake_barge_in(enabled);
            if !enabled {
                self.prune_wake_notice();
            }
        }

        /// T3 integration seam: drains the single typed one-shot notice, if any,
        /// after releasing the slot lock like `take_intents`. It is never an
        /// ordinary transcript intent and never authorizes capture by itself.
        pub(in crate::mod_host) fn take_wake_barge_in(&mut self) -> Option<WakeBargeInNotice> {
            if self.wake_barge_in_notice.is_none() {
                self.collect_wake_notice();
            }
            let notice = self.wake_barge_in_notice.take()?;
            if self.wake_notice_is_current(&notice) {
                Some(notice)
            } else {
                self.discard_wake_slot();
                None
            }
        }

        #[cfg(test)]
        pub(in crate::mod_host) fn pending_wake_barge_in(&self) -> Option<&WakeBargeInNotice> {
            self.wake_barge_in_notice.as_ref()
        }

        /// The exact live, authorized wake worker generation that currently owns
        /// `notice`. Missing, stale, disabled, unconfirmed, revoked or
        /// registry-invalidated state yields none.
        pub(in crate::mod_host) fn wake_stop_worker_generation(
            &self,
            host: Option<&Host>,
            notice: &WakeBargeInNotice,
        ) -> Option<u64> {
            let host = host?;
            if !self.wake_barge_in || notice.mod_id != WAKE_BARGE_IN_MOD_ID {
                return None;
            }
            let flags = self.facade.flags();
            if !flags.speaking || flags.confirmation_pending {
                return None;
            }
            if !self.wake_barge_in_eligible(host, WAKE_BARGE_IN_MOD_ID) {
                return None;
            }
            let worker = self.workers.get(WAKE_BARGE_IN_MOD_ID)?;
            if worker.cleanup_failed || !worker.lease_ready() {
                return None;
            }
            if !self.broker.wake_stop_notice_current(
                WAKE_BARGE_IN_MOD_ID,
                worker,
                notice.lease,
                notice.ts_ms,
            ) {
                return None;
            }
            Some(worker.generation)
        }

        /// Whether the approved wake worker still passes the live registry gate.
        pub(in crate::mod_host) fn wake_barge_in_authorized(&self, host: Option<&Host>) -> bool {
            host.is_some_and(|host| {
                self.wake_barge_in && self.wake_barge_in_eligible(host, WAKE_BARGE_IN_MOD_ID)
            })
        }

        pub(in crate::mod_host) fn wake_handoff_pending(&self) -> bool {
            self.broker.wake_handoff_pending(WAKE_BARGE_IN_MOD_ID)
        }

        pub(in crate::mod_host) fn cancel_wake_handoff(&mut self) {
            self.broker.cancel_wake_handoff(WAKE_BARGE_IN_MOD_ID);
        }

        /// Invalidates pending host state and the broker cycle when a new
        /// playback starts, including true -> true identity changes. The old
        /// wake-only epoch crosses the TTS barrier so the new playback can get
        /// a fresh one-shot; a revoke already in flight is not duplicated.
        pub(in crate::mod_host) fn invalidate_wake_playback(&mut self, now: Instant) {
            self.wake_barge_in_notice = None;
            if !self.wake_barge_in {
                self.broker.cancel_wake_handoff(WAKE_BARGE_IN_MOD_ID);
                return;
            }
            self.discard_wake_slot();
            self.broker.cancel_wake_handoff(WAKE_BARGE_IN_MOD_ID);
            {
                let Self { workers, broker, .. } = self;
                if let Some(worker) = workers.get_mut(WAKE_BARGE_IN_MOD_ID) {
                    if !worker.cleanup_failed {
                        match broker.invalidate_wake_cycle(WAKE_BARGE_IN_MOD_ID, worker, now) {
                            Ok(_) => {}
                            Err(BrokerError::Worker(cause)) => worker.record_transport(cause),
                            Err(_) => {}
                        }
                    }
                }
            }
            self.prune_wake_notice();
        }

        /// T4 trusted seam: confirms that playback for the exact accepted
        /// one-shot notice really stopped. It opens only the bounded internal
        /// handoff to one fresh normal-lease capture; it is never an IPC command.
        pub(in crate::mod_host) fn acknowledge_wake_barge_in(
            &mut self,
            host: Option<&Host>,
            notice: &WakeBargeInNotice,
            now: Instant,
        ) -> bool {
            let Some(host) = host else {
                return false;
            };
            if !self.wake_barge_in || notice.mod_id != WAKE_BARGE_IN_MOD_ID {
                return false;
            }
            // Registry and ownership recheck before consuming the acknowledgement.
            self.fence(Some(host));
            if self.facade.flags().confirmation_pending
                || !self.wake_barge_in_eligible(host, WAKE_BARGE_IN_MOD_ID)
            {
                self.broker.cancel_wake_handoff(WAKE_BARGE_IN_MOD_ID);
                return false;
            }
            let accepted = {
                let Self { workers, broker, .. } = self;
                let Some(worker) = workers.get_mut(WAKE_BARGE_IN_MOD_ID) else {
                    return false;
                };
                match broker.acknowledge_wake_handoff(
                    WAKE_BARGE_IN_MOD_ID,
                    worker,
                    notice.lease,
                    notice.ts_ms,
                    now,
                ) {
                    Ok(accepted) => accepted,
                    Err(BrokerError::Worker(cause)) => {
                        worker.record_transport(cause);
                        false
                    }
                    Err(_) => false,
                }
            };
            if accepted {
                self.wake_barge_in_notice = None;
                let _ = self.facade.take_wake_barge_in();
            }
            accepted
        }

        /// A queued notice is valid only for the exact wake mod, an enabled
        /// experimental gate, active playback without confirmation, the broker's
        /// current wake-only epoch, and a live lease-ready worker.
        fn wake_notice_is_current(&self, notice: &WakeBargeInNotice) -> bool {
            let flags = self.facade.flags();
            notice.mod_id == WAKE_BARGE_IN_MOD_ID
                && self.wake_barge_in
                && flags.speaking
                && !flags.confirmation_pending
                && self.broker.wake_only_epoch(&notice.mod_id) == Some(notice.lease)
                && self.workers.get(&notice.mod_id).is_some_and(|worker| {
                    !worker.cleanup_failed && worker.lease_ready()
                })
        }

        fn collect_wake_notice(&mut self) {
            if let Some(notice) = self.facade.take_wake_barge_in() {
                if self.wake_notice_is_current(&notice) {
                    self.wake_barge_in_notice = Some(notice);
                } else {
                    self.discard_wake_slot();
                }
            }
            self.prune_wake_notice();
        }

        fn prune_wake_notice(&mut self) {
            if self
                .wake_barge_in_notice
                .as_ref()
                .is_some_and(|notice| !self.wake_notice_is_current(notice))
            {
                self.discard_wake_slot();
            }
        }

        /// Drops queued wake-only state and re-arms the facade one-shot slot
        /// without changing the current flags or guards, so a discarded notice
        /// can never replay and a fresh epoch can start cleanly.
        fn discard_wake_slot(&mut self) {
            self.wake_barge_in_notice = None;
            let flags = self.facade.flags();
            if flags.speaking || flags.confirmation_pending {
                self.facade.set_flags(ConversationFlags::default());
                self.facade.set_flags(flags);
            } else {
                let _ = self.facade.take_wake_barge_in();
            }
        }

        fn base(&self, id: &str) -> Base {
            let Some(worker) = self.workers.get(id) else {
                return base(State::Stopped, 0, 0, None, "stopped");
            };
            // An unconfirmed reap is terminal and reported through the view
            // only: the public state is disabled, the closed cleanup code
            // carries the cause, and the supervisor keeps its last phase.
            if worker.cleanup_failed {
                return Base {
                    state: "disabled",
                    mic: "stopped",
                    generation: worker.generation,
                    failures: worker.failures(),
                    last_error: Some("E_WORKER_CLEANUP"),
                };
            }
            let state = worker.state();
            base(
                state,
                worker.generation,
                worker.failures(),
                worker.last_error_code(),
                self.mic(id, state),
            )
        }

        /// The one broker's live microphone projection.
        fn mic(&self, id: &str, state: State) -> &'static str {
            if !matches!(state, State::Ready | State::Active) {
                return "stopped";
            }
            match self.broker.state(Some(id)) {
                AudioState::Idle => "idle",
                AudioState::Listening => "listening",
                AudioState::Capturing => "capturing",
                AudioState::TtsSuspended => "tts-suspended",
                AudioState::Paused => "paused",
                AudioState::Stopped => "stopped",
            }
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
            let (cleanup_failed, observations) = match self.workers.get_mut(id) {
                Some(worker) => (worker.cleanup_failed, worker.take_observations()),
                None => return,
            };
            for observation in observations {
                // The terminal phase after a failed reap is projected as the
                // same disabled view the public stop returns.
                let base = if cleanup_failed
                    && matches!(observation.state, State::Crashed | State::Disabled)
                {
                    Base {
                        state: "disabled",
                        mic: "stopped",
                        generation: observation.generation,
                        failures: observation.failures,
                        last_error: Some("E_WORKER_CLEANUP"),
                    }
                } else {
                    base(
                        observation.state,
                        observation.generation,
                        observation.failures,
                        observation.last_error,
                        self.mic(id, observation.state),
                    )
                };
                self.emit(id, base);
            }
            // A microphone transition can settle without a supervisor phase change.
            let settled = self.base(id);
            self.emit(id, settled);
        }

        /// Phase one under the caller's lock: the gate, the settings and the reservation.
        pub(in crate::mod_host) fn reserve_start(
            &mut self,
            host: &Host,
            id: &str,
        ) -> Result<Reserved, &'static str> {
            if let Some(worker) = self.workers.get(id) {
                if worker.cleanup_failed {
                    return Err("E_DISABLED");
                }
                match worker.state() {
                    State::Starting | State::Ready | State::Active | State::Crashed => {
                        return Ok(Reserved::Current(self.view(id)));
                    }
                    State::Stopping => return Err("E_BUSY"),
                    State::Installed | State::Stopped | State::Disabled => {}
                }
            }
            // The host gate and the prelaunch settings write happen inside the
            // same locked transaction, immediately before the spawn.
            let input = host.prepare_launch(id)?;
            #[cfg(test)]
            if let Some(selections) = &self.selections {
                selections.lock().unwrap().push(LaunchSelection {
                    version: input.manifest.version.to_string(),
                    package_dir: input.package_dir.clone(),
                    digest: input.digest.clone(),
                });
            }
            match self.workers.get_mut(id) {
                Some(worker) => {
                    worker.set_launch(
                        input.manifest,
                        input.package_dir,
                        input.data_dir,
                        input.digest,
                    )
                }
                None => {
                    let mut worker = Supervisor::owned(
                        input.manifest,
                        input.package_dir,
                        input.data_dir,
                        input.digest,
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
                .start_reserved();
            self.observe(id);
            match result {
                Ok(ticket) => {
                    self.in_flight = self.in_flight.saturating_add(1);
                    Ok(Reserved::Launch(ticket))
                }
                Err(SupervisorError::SafeMode) => Err("E_SAFE_MODE"),
                Err(SupervisorError::Busy) => Err("E_BUSY"),
                // A reservation that cannot begin is the existing disabled
                // refusal; the cause stays readable from the process view.
                Err(_) => Err("E_DISABLED"),
            }
        }

        /// Phase three: adopt the child only while its reservation still matches.
        pub(in crate::mod_host) fn settle_start(
            &mut self,
            host: Option<&Host>,
            id: &str,
            generation: u64,
            launched: Launched,
            shutting_down: bool,
        ) -> Settled {
            let current = !shutting_down
                && host.is_some_and(|host| self.authorized(host, id))
                && self.workers.get(id).is_some_and(|worker| worker.reserved(generation));
            let child = match (self.workers.get_mut(id), launched.0) {
                (Some(worker), Ok(child)) if current => worker.adopt(generation, child),
                (_, Ok(child)) => Some(child),
                (Some(worker), Err(failure)) => {
                    worker.failed(generation, failure);
                    None
                }
                (None, Err(_)) => None,
            };
            self.observe(id);
            let settled = match (child, self.workers.get(id).map(|worker| worker.state())) {
                (Some(mut child), _) => {
                    Settled::Discard(Some(Box::new(move || child.kill_and_reap().is_ok())))
                }
                // A failed attempt returns its view unless it left the mod
                // disabled again; only shutdown empties the entry.
                (None, None) => Settled::Done(Err("E_BUSY")),
                (None, Some(State::Disabled)) => Settled::Done(Err("E_DISABLED")),
                (None, Some(_)) => Settled::Done(Ok(self.view(id))),
            };
            // Only the handed-back child still needs its out-of-lock reap, and
            // `discarded` ends that launch once the reap is confirmed.
            if !matches!(settled, Settled::Discard(_)) {
                self.in_flight = self.in_flight.saturating_sub(1);
            }
            settled
        }

        /// Finalizes a cancelled launch after its child, if any, was reaped.
        pub(in crate::mod_host) fn discarded(
            &mut self,
            id: &str,
            reaped: bool,
        ) -> Result<ProcessView, &'static str> {
            // That launch recorded its outcome here, confirmed or not, unless
            // shutdown already swept its entry away.
            self.in_flight = self.in_flight.saturating_sub(1);
            let Some(worker) = self.workers.get_mut(id) else {
                // Only shutdown empties the entry while a launch is out.
                return Err("E_BUSY");
            };
            worker.discarded(reaped);
            self.observe(id);
            Ok(self.view(id))
        }

        /// One explicit start for a caller that already owns the whole slot.
        #[cfg(test)]
        pub(in crate::mod_host) fn start(
            &mut self,
            host: &Host,
            id: &str,
        ) -> Result<ProcessView, &'static str> {
            let ticket = match self.reserve_start(host, id)? {
                Reserved::Current(view) => return Ok(view),
                Reserved::Launch(ticket) => ticket,
            };
            let (generation, launched) = ticket.launch();
            match self.settle_start(Some(host), id, generation, Launched(launched), false) {
                Settled::Done(result) => result,
                Settled::Discard(reap) => {
                    let reaped = reap.map_or(true, |reap| reap());
                    self.discarded(id, reaped)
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
            match self.stop_worker(id) {
                // The unconfirmed reap is reported through the view, never as a
                // command error: state=disabled, lastError=E_WORKER_CLEANUP.
                Err("E_WORKER_CLEANUP") => Ok(self.view(id)),
                result => {
                    result?;
                    Ok(self.view(id))
                }
            }
        }

        /// A pause is valid only while running and is idempotent.
        pub(in crate::mod_host) fn pause(
            &mut self,
            host: &Host,
            id: &str,
        ) -> Result<ProcessView, &'static str> {
            self.running(host, id)?;
            let Some(worker) = self.workers.get_mut(id) else {
                return Err(NOT_RUNNING);
            };
            let result = self.broker.pause(id, worker);
            self.settle(id, result);
            self.observe(id);
            Ok(self.view(id))
        }

        /// The explicit resume never auto-resumes a pause or a voice suspension.
        pub(in crate::mod_host) fn resume(
            &mut self,
            host: &Host,
            id: &str,
        ) -> Result<ProcessView, &'static str> {
            self.running(host, id)?;
            // A resume can put the microphone back on a stale generation, so the
            // registry gate runs before the broker is asked to resume anything.
            self.fence(Some(host));
            // The broker alone decides, including a Pause it wrote but the
            // microphone has not confirmed: it no-ops when nothing was paused.
            let Some(worker) = self.workers.get_mut(id) else {
                return Err(NOT_RUNNING);
            };
            let result = self.broker.resume(id, worker);
            self.settle(id, result);
            self.observe(id);
            Ok(self.view(id))
        }

        /// A closed cause stays in the view without a streak or a false phase.
        fn settle(&mut self, id: &str, result: Result<(), BrokerError>) {
            if let Err(BrokerError::Worker(cause)) = result {
                if let Some(worker) = self.workers.get_mut(id) {
                    worker.record_transport(cause);
                }
            }
        }

        /// The pause/resume precondition: an installed process whose owned worker
        /// is live. An unconfirmed reap is never running.
        fn running(&self, host: &Host, id: &str) -> Result<(), &'static str> {
            if host.installed_kind(id)? != ModKind::Process {
                return Err("E_NOT_PROCESS");
            }
            match self.workers.get(id) {
                Some(worker)
                    if !worker.cleanup_failed
                        && matches!(worker.state(), State::Ready | State::Active) =>
                {
                    Ok(())
                }
                _ => Err(NOT_RUNNING),
            }
        }

        fn stop_worker(&mut self, id: &str) -> Result<(), &'static str> {
            let result = match self.workers.get_mut(id) {
                Some(worker) => worker.stop().map(|_| ()).map_err(|error| error.code()),
                None => Ok(()),
            };
            // Only a confirmed reap releases the one microphone; an unconfirmed
            // cleanup keeps the slot until the app restarts. A dormant owner
            // never held the slot, so it does not drive the broker at all.
            if self.enabled {
                self.broker.cancel_wake_handoff(id);
                let Self { workers, broker, .. } = self;
                if let Some(worker) = workers.get_mut(id) {
                    let _ = broker.poll(id, worker, Instant::now());
                }
            }
            self.prune_wake_notice();
            self.observe(id);
            result
        }

        pub(in crate::mod_host) fn stop_for_registry(
            &mut self,
            id: &str,
        ) -> Result<(), &'static str> {
            // A launch that left the slot lock has no settled child to stop:
            // the registry transition waits for it and reuses the existing
            // E_BUSY instead of queueing a retry.
            if self
                .workers
                .get(id)
                .is_some_and(|worker| worker.in_flight().is_some())
            {
                return Err("E_BUSY");
            }
            match self.stop_worker(id) {
                // A registry transition cannot proceed while the old worker's
                // reap is unconfirmed. E_BUSY is deliberately reused so the
                // admin allowlist and the v1 commands do not grow; this block
                // clears only when the app restarts and the worker is gone.
                Err("E_WORKER_CLEANUP") => Err("E_BUSY"),
                result => result,
            }
        }

        /// Every installed process mod, stopped and never started included.
        pub(in crate::mod_host) fn status(&self, host: &Host) -> ProcessStatus {
            ProcessStatus {
                processes: host
                    .get_snapshot()
                    .mods
                    .into_iter()
                    .filter(|view| view.kind == ModKind::Process)
                    .map(|view| ProcessStatusEntry {
                        id: view.id.clone(),
                        process: self.view(&view.id),
                    })
                    .collect(),
            }
        }

        /// Adds the runtime-only projection to every process mod of a snapshot.
        pub(in crate::mod_host) fn attach(&self, snapshot: &mut Snapshot) {
            for view in &mut snapshot.mods {
                if view.kind == ModKind::Process {
                    view.process = Some(self.view(&view.id));
                }
            }
        }

        /// One whole-slot tick: a caller that owns the slot settles its restarts
        /// in place, because no read or stop can interleave with it.
        #[cfg(test)]
        pub(in crate::mod_host) fn tick(
            &mut self,
            host: &Host,
            now: Instant,
        ) -> Vec<(String, ProcessView)> {
            self.tick_reserved(host, now);
            for (id, ticket) in self.take_restarts() {
                let (generation, launched) = super::launch_ticket(ticket);
                let settled = self.settle_start(Some(host), &id, generation, launched, false);
                if let Settled::Discard(reap) = settled {
                    let reaped = reap.map_or(true, |reap| reap());
                    let _ = self.discarded(&id, reaped);
                }
            }
            self.take_pending()
        }

        /// One bounded tick over the owned workers. A restart needs a fresh gate
        /// and a current `launch-settings.json` write before its spawn, and its
        /// reservation leaves the slot lock through `take_restarts`.
        pub(in crate::mod_host) fn tick_reserved(&mut self, host: &Host, now: Instant) {
            let ids: Vec<String> = self.workers.keys().cloned().collect();
            for id in &ids {
                if self.workers.get(id).is_some_and(|worker| worker.restart_due(now)) {
                    match host.prepare_launch(id) {
                        Ok(input) => {
                            if let Some(worker) = self.workers.get_mut(id) {
                                worker.set_launch(
                                    input.manifest,
                                    input.package_dir,
                                    input.data_dir,
                                    input.digest,
                                );
                            }
                        }
                        Err(code) => {
                            if let Some(worker) = self.workers.get_mut(id) {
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
            }
            // The private activation gate keeps the pre-activation owner: no
            // broker arbitration, no facade drive and no grant until enabled.
            if !self.enabled {
                for id in &ids {
                    self.reserve_restart(id, now);
                    if let Some(worker) = self.workers.get_mut(id) {
                        let _ = worker.tick(now);
                    }
                    self.observe(id);
                }
                return;
            }
            // The registry gate precedes arbitration and every drive: a stale
            // holder is stopped through the bounded existing reap, and a stale
            // candidate is never granted.
            self.fence(Some(host));
            // A speaking or confirmation-pending policy refuses a new capture in
            // the same tick that would revoke it again.
            if !self.facade.blocks_intents() {
                self.arbitrate(host, now);
            }
            // Confirmation is the hard hold; playback is checked separately by
            // the wake-only admission so unrelated grants stay closed.
            let flags = self.facade.flags();
            self.broker.hold_resume(flags.confirmation_pending);
            for id in &ids {
                self.reserve_restart(id, now);
                self.drive(id, now);
                // Recheck registry eligibility and current flags every tick;
                // wake-only admission runs only after the drive synced playback
                // and never bypasses the broker's own guards.
                if id == WAKE_BARGE_IN_MOD_ID
                    && self.wake_barge_in
                    && flags.speaking
                    && !flags.confirmation_pending
                {
                    self.admit_wake_only(host, now);
                }
                if id == WAKE_BARGE_IN_MOD_ID {
                    self.finish_wake_handoff(host, now);
                }
                self.observe(id);
            }
        }

        /// The only experimental wake-only target: exact approved mod identity,
        /// live lease readiness and both audio.frames and conversation.intent.
        fn wake_barge_in_eligible(&self, host: &Host, id: &str) -> bool {
            if id != WAKE_BARGE_IN_MOD_ID || !self.authorized(host, id) {
                return false;
            }
            let Some(worker) = self.workers.get(id) else {
                return false;
            };
            let capabilities = &worker.launch_manifest().capabilities;
            worker.lease_ready()
                && capabilities.iter().any(|cap| cap == "audio.frames")
                && capabilities.iter().any(|cap| cap == "conversation.intent")
        }

        fn admit_wake_only(&mut self, host: &Host, now: Instant) {
            if !self.wake_barge_in_eligible(host, WAKE_BARGE_IN_MOD_ID) {
                return;
            }
            let Self { workers, broker, .. } = self;
            let Some(worker) = workers.get_mut(WAKE_BARGE_IN_MOD_ID) else {
                return;
            };
            if let Err(BrokerError::Worker(cause)) =
                broker.admit_wake_only(WAKE_BARGE_IN_MOD_ID, worker, now)
            {
                worker.record_transport(cause);
            }
        }

        /// Consumes a bounded, acknowledged handoff once the fresh normal lease
        /// is live and confirmed Listening, authorizing the exact epoch before
        /// sending the single Capture without a second `WakeDetected`.
        fn finish_wake_handoff(&mut self, host: &Host, now: Instant) {
            let flags = self.facade.flags();
            if flags.confirmation_pending {
                self.broker.cancel_wake_handoff(WAKE_BARGE_IN_MOD_ID);
                return;
            }
            if flags.speaking || !self.wake_barge_in {
                return;
            }
            if !self.wake_barge_in_eligible(host, WAKE_BARGE_IN_MOD_ID) {
                self.broker.cancel_wake_handoff(WAKE_BARGE_IN_MOD_ID);
                return;
            }
            let Self {
                workers,
                broker,
                facade,
                ..
            } = self;
            let Some(worker) = workers.get_mut(WAKE_BARGE_IN_MOD_ID) else {
                return;
            };
            let Some(epoch) = broker.handoff_capture_epoch(WAKE_BARGE_IN_MOD_ID, worker, now)
            else {
                return;
            };
            if !facade.authorize_handoff_capture(WAKE_BARGE_IN_MOD_ID, epoch) {
                broker.cancel_wake_handoff(WAKE_BARGE_IN_MOD_ID);
                return;
            }
            match broker.capture_handoff(WAKE_BARGE_IN_MOD_ID, worker, now) {
                Ok(Some(sent)) if sent == epoch => {}
                Ok(_) => {
                    facade.clear_handoff_capture(WAKE_BARGE_IN_MOD_ID, epoch);
                }
                Err(error) => {
                    facade.clear_handoff_capture(WAKE_BARGE_IN_MOD_ID, epoch);
                    if let BrokerError::Worker(cause) = error {
                        worker.record_transport(cause);
                    }
                }
            }
        }

        /// Reserves the restart this tick would have launched under its own lock;
        /// the handshake runs once the caller holds no slot lock.
        fn reserve_restart(&mut self, id: &str, now: Instant) {
            let reserved = self
                .workers
                .get_mut(id)
                .filter(|worker| worker.restart_due(now))
                .map(|worker| worker.reserve());
            if let Some(Ok(ticket)) = reserved {
                self.in_flight = self.in_flight.saturating_add(1);
                self.restarts.push((id.to_owned(), ticket));
            }
        }

        /// Hands the reserved restarts to the caller that owns the slot lock.
        pub(in crate::mod_host) fn take_restarts(&mut self) -> Vec<(String, LaunchTicket)> {
            std::mem::take(&mut self.restarts)
        }

        /// The one automatic grant: the smallest eligible running mod; nothing is
        /// preempted, a user's pause is skipped, and only a confirmed reap frees it.
        fn arbitrate(&mut self, host: &Host, now: Instant) {
            let ids: Vec<String> = self.workers.keys().cloned().collect();
            let eligible: Vec<bool> = ids.iter().map(|id| self.eligible(host, id)).collect();
            let candidates: Vec<Candidate<'_>> = ids
                .iter()
                .zip(&eligible)
                .map(|(id, &eligible)| Candidate { id, eligible })
                .collect();
            let Some(next) = self.broker.arbitrate(&candidates).map(str::to_owned) else {
                return;
            };
            let Self { workers, broker, .. } = self;
            if let Some(worker) = workers.get_mut(&next) {
                let _ = broker.acquire_v0(&next, worker, now);
            }
        }

        /// A holder is authorized only while its immutable launch identity still
        /// matches the committed registry record and the approval for that exact
        /// digest. Readiness is a separate arbitration requirement, never proof
        /// that a failed cleanup was reaped.
        fn authorized(&self, host: &Host, id: &str) -> bool {
            let Some(worker) = self.workers.get(id) else {
                return false;
            };
            if worker.cleanup_failed {
                return false;
            }
            let Some(digest) = worker.launch_digest() else {
                return false;
            };
            let manifest = worker.launch_manifest();
            if manifest.id != id {
                return false;
            }
            host.launch_eligible(
                id,
                &manifest.version.to_string(),
                &manifest.capabilities,
                digest,
            )
        }

        /// Fail closed for arbitration: authorized, live and audio-ready.
        fn eligible(&self, host: &Host, id: &str) -> bool {
            self.authorized(host, id)
                && self
                    .workers
                    .get(id)
                    .is_some_and(|worker| worker.lease_ready())
        }

        /// One stale-holder fence for every regrant-capable entry. The bounded
        /// existing stop confirms the reap; an unconfirmed cleanup stays latched
        /// and the broker keeps its reserved slot, so a failed stop is never
        /// re-armed and no other target receives the microphone.
        fn fence(&mut self, host: Option<&Host>) {
            let Some(id) = self.broker.owner_id().map(str::to_owned) else {
                return;
            };
            if host.is_some_and(|host| self.authorized(host, &id)) {
                return;
            }
            match self.workers.get(&id) {
                Some(worker)
                    if !worker.cleanup_failed
                        && !matches!(
                            worker.state(),
                            State::Installed | State::Stopped | State::Disabled
                        ) => {}
                _ => return,
            }
            let _ = self.stop_worker(&id);
        }

        /// Exactly one broker drive per owned supervisor per tick.
        fn drive(&mut self, id: &str, now: Instant) {
            let Self {
                workers,
                broker,
                facade,
                ..
            } = self;
            if let Some(worker) = workers.get_mut(id) {
                let _ = facade.drive(broker, worker, now);
            }
            self.collect_wake_notice();
        }

        /// Applies one ordered flag change before the drive: a transient speaking
        /// edge and a guard cleared before the tick still take effect.
        pub(in crate::mod_host) fn apply_flags(
            &mut self,
            host: Option<&Host>,
            flags: ConversationFlags,
            now: Instant,
        ) {
            // The registry gate precedes the flag change that could regrant.
            self.fence(host);
            self.facade.set_flags(flags);
            self.broker.hold_resume(flags.confirmation_pending);
            self.prune_wake_notice();
            let Some(id) = self.broker.owner_id().map(str::to_owned) else {
                return;
            };
            // A holder the gate refused never receives the regrant a clear can
            // issue; the fence stopped it or latched its failed cleanup.
            if !host.is_some_and(|host| self.authorized(host, &id)) {
                return;
            }
            let wake_only = self.broker.wake_only_epoch(&id).is_some();
            let Some(worker) = self.workers.get_mut(&id) else {
                return;
            };
            // The clear is deferred while a guard still blocks the microphone;
            // a wake-only epoch is always rechecked on playback/guard changes.
            if flags.speaking || !flags.blocks_intents() || wake_only {
                let result = self.broker.sync_tts(&id, worker, flags.speaking, now);
                self.settle(&id, result);
            }
        }

        pub(in crate::mod_host) fn take_intents(&mut self) -> Vec<Intent> {
            self.facade.take_intents()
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
            self.broker.cancel_wake_handoff(id);
            let next = self.sequence.entry(id.to_owned()).or_insert(0);
            *next = next.saturating_add(1);
            self.prune_wake_notice();
        }

        /// Stops and reaps every owned worker. The boolean reports whether
        /// every reap was confirmed, so shutdown can keep the unclean marker.
        pub(in crate::mod_host) fn shutdown(&mut self) -> bool {
            // A launch that left the slot lock had no reaped child at the sweep.
            if self.in_flight > 0 {
                self.shutdown_unconfirmed = true;
            }
            let mut workers: Vec<_> = std::mem::take(&mut self.workers).into_values().collect();
            self.wake_barge_in_notice = None;
            self.broker.cancel_wake_handoff(WAKE_BARGE_IN_MOD_ID);
            if Supervisor::stop_all(&mut workers).is_err() {
                self.shutdown_unconfirmed = true;
            }
            self.prune_wake_notice();
            !self.shutdown_unconfirmed
        }

        pub(in crate::mod_host) fn take_pending(&mut self) -> Vec<(String, ProcessView)> {
            std::mem::take(&mut self.pending)
        }

        /// Launches that left the slot lock and have not recorded their outcome.
        pub(in crate::mod_host) fn in_flight(&self) -> usize {
            self.in_flight
        }

        /// A queued restart launches only while its own reservation is current:
        /// a stop in the meantime cancelled it and owns the terminal state.
        pub(in crate::mod_host) fn still_reserved(&self, id: &str, generation: u64) -> bool {
            self.workers
                .get(id)
                .is_some_and(|worker| worker.reserved(generation))
        }

        #[cfg(test)]
        pub(in crate::mod_host) fn ping(&mut self, id: &str, nonce: u64) {
            use super::super::broker::Port;
            if let Some(worker) = self.workers.get_mut(id) {
                let _ = Port::send(worker, super::super::protocol::HostToMod::Ping { nonce });
            }
        }

        #[cfg(test)]
        pub(in crate::mod_host) fn inject_fixture(
            &mut self,
            mode: impl Fn(u64) -> &'static str + Send + Sync + 'static,
        ) -> std::sync::Arc<TestWorker> {
            self.inject_fixture_with(mode, &[])
        }

        /// Same fixture, but `after` runs once the launch produced its child
        /// (or failed), before the launch returns to the caller. A test that
        /// parks there keeps a launch in flight while the child is already up,
        /// so a bounded shutdown wait covers only the kill and the reap.
        #[cfg(test)]
        pub(in crate::mod_host) fn inject_fixture_after_launch(
            &mut self,
            mode: impl Fn(u64) -> &'static str + Send + Sync + 'static,
            after: impl Fn(u64) + Send + Sync + 'static,
        ) -> std::sync::Arc<TestWorker> {
            let fixture = std::sync::Arc::new(super::super::launcher::tests::Fixture::new());
            let starts = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let selections = Arc::new(Mutex::new(Vec::new()));
            self.selections = Some(Arc::clone(&selections));
            let launch = std::sync::Arc::clone(&fixture);
            let counter = std::sync::Arc::clone(&starts);
            let mode = std::sync::Arc::new(mode);
            let after = std::sync::Arc::new(after);
            self.factory = Some(std::sync::Arc::new(move |_, generation, timeout| {
                use std::sync::atomic::Ordering;
                counter.fetch_add(1, Ordering::SeqCst);
                let launched = launch.start_generation(mode(generation), generation, timeout);
                after(generation);
                launched
            }));
            std::sync::Arc::new(TestWorker { fixture, starts, selections })
        }

        /// Same fixture, with the handshake capabilities the host manifest must
        /// also approve: the fixture refuses to negotiate beyond them.
        #[cfg(test)]
        pub(in crate::mod_host) fn inject_fixture_with(
            &mut self,
            mode: impl Fn(u64) -> &'static str + Send + Sync + 'static,
            capabilities: &[&str],
        ) -> std::sync::Arc<TestWorker> {
            self.inject_fixture_for("fixture.worker", mode, capabilities)
        }

        /// Same fixture with an explicit mod id, for the wake-only admission
        /// path that only accepts the approved `modora.wake` identity.
        #[cfg(test)]
        pub(in crate::mod_host) fn inject_fixture_for(
            &mut self,
            id: &str,
            mode: impl Fn(u64) -> &'static str + Send + Sync + 'static,
            capabilities: &[&str],
        ) -> std::sync::Arc<TestWorker> {
            let mut installer = super::super::launcher::tests::Fixture::new_for(id);
            for capability in capabilities {
                installer.manifest.capabilities.push((*capability).to_owned());
            }
            let fixture = std::sync::Arc::new(installer);
            let starts = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let selections = Arc::new(Mutex::new(Vec::new()));
            self.selections = Some(Arc::clone(&selections));
            let launch = std::sync::Arc::clone(&fixture);
            let counter = std::sync::Arc::clone(&starts);
            let mode = std::sync::Arc::new(mode);
            self.factory = Some(std::sync::Arc::new(move |_, generation, timeout| {
                use std::sync::atomic::Ordering;
                counter.fetch_add(1, Ordering::SeqCst);
                launch.start_generation(mode(generation), generation, timeout)
            }));
            std::sync::Arc::new(TestWorker { fixture, starts, selections })
        }
    }

    #[cfg(test)]
    pub(crate) struct TestWorker {
        fixture: std::sync::Arc<super::super::launcher::tests::Fixture>,
        starts: std::sync::Arc<std::sync::atomic::AtomicUsize>,
        selections: Arc<Mutex<Vec<LaunchSelection>>>,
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

        pub(crate) fn selections(&self) -> Vec<LaunchSelection> {
            self.selections.lock().unwrap().clone()
        }

        pub(crate) fn assert_reaped(&self) {
            self.fixture.assert_reaped();
        }
    }
}

#[cfg(not(target_os = "linux"))]
mod imp {
    use super::super::facade::{ConversationFlags, Intent, WakeBargeInNotice};
    use super::{Launched, ProcessStatus, ProcessView, Reserved, Settled};
    use crate::mod_host::host::{Host, Snapshot};
    use std::time::Instant;

    pub(in crate::mod_host) struct ProcessRuntime;

    #[rustfmt::skip] // The unsupported platform refuses every operation.
    impl ProcessRuntime {
        pub(in crate::mod_host) fn new(_: bool) -> Self { Self }
        pub(in crate::mod_host) fn in_flight(&self) -> usize { 0 }
        pub(in crate::mod_host) fn still_reserved(&self, _: &str, _: u64) -> bool { false }
        pub(in crate::mod_host) fn enable(&mut self) {}
        pub(in crate::mod_host) fn set_wake_barge_in(&mut self, _: bool) {}
        pub(in crate::mod_host) fn take_wake_barge_in(&mut self) -> Option<WakeBargeInNotice> { None }
        pub(in crate::mod_host) fn acknowledge_wake_barge_in(&mut self, _: Option<&Host>, _: &WakeBargeInNotice, _: Instant) -> bool { false }
        pub(in crate::mod_host) fn wake_stop_worker_generation(&self, _: Option<&Host>, _: &WakeBargeInNotice) -> Option<u64> { None }
        pub(in crate::mod_host) fn wake_barge_in_authorized(&self, _: Option<&Host>) -> bool { false }
        pub(in crate::mod_host) fn wake_handoff_pending(&self) -> bool { false }
        pub(in crate::mod_host) fn cancel_wake_handoff(&mut self) {}
        pub(in crate::mod_host) fn invalidate_wake_playback(&mut self, _: Instant) {}
        pub(in crate::mod_host) fn view(&self, _: &str) -> ProcessView { ProcessView { state: "stopped", mic: "stopped", generation: 0, sequence: 0, failures: 0, last_error: Some("E_UNSUPPORTED") } }
        pub(in crate::mod_host) fn start(&mut self, _: &Host, _: &str) -> Result<ProcessView, &'static str> { Err("E_UNSUPPORTED") }
        pub(in crate::mod_host) fn stop(&mut self, _: &Host, _: &str) -> Result<ProcessView, &'static str> { Err("E_UNSUPPORTED") }
        pub(in crate::mod_host) fn pause(&mut self, _: &Host, _: &str) -> Result<ProcessView, &'static str> { Err("E_UNSUPPORTED") }
        pub(in crate::mod_host) fn resume(&mut self, _: &Host, _: &str) -> Result<ProcessView, &'static str> { Err("E_UNSUPPORTED") }
        pub(in crate::mod_host) fn stop_for_registry(&mut self, _: &str) -> Result<(), &'static str> { Ok(()) }
        pub(in crate::mod_host) fn reserve_start(&mut self, _: &Host, _: &str) -> Result<Reserved, &'static str> { Err("E_UNSUPPORTED") }
        pub(in crate::mod_host) fn settle_start(&mut self, _: Option<&Host>, _: &str, _: u64, _: Launched, _: bool) -> Settled { Settled::Done(Err("E_UNSUPPORTED")) }
        pub(in crate::mod_host) fn discarded(&mut self, _: &str, _: bool) -> Result<ProcessView, &'static str> { Err("E_UNSUPPORTED") }
        pub(in crate::mod_host) fn status(&self, _: &Host) -> ProcessStatus { ProcessStatus { processes: Vec::new() } }
        pub(in crate::mod_host) fn attach(&self, _: &mut Snapshot) {}
        pub(in crate::mod_host) fn tick_reserved(&mut self, _: &Host, _: Instant) {}
        pub(in crate::mod_host) fn take_restarts(&mut self) -> Vec<(String, super::LaunchTicket)> { Vec::new() }
        pub(in crate::mod_host) fn apply_flags(&mut self, _: Option<&Host>, _: ConversationFlags, _: Instant) {}
        pub(in crate::mod_host) fn take_intents(&mut self) -> Vec<Intent> { Vec::new() }
        pub(in crate::mod_host) fn remove(&mut self, _: &str) {}
        pub(in crate::mod_host) fn shutdown(&mut self) -> bool { true }
        pub(in crate::mod_host) fn take_pending(&mut self) -> Vec<(String, ProcessView)> { Vec::new() }
    }
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::{ProcessRuntime, ProcessView, TestWorker};
    use crate::mod_host::{
        host::Host,
        import::sha256,
        process::facade::{ConversationFlags, Intent, WakeBargeInNotice},
    };
    use serde_json::json;
    use std::{
        fs,
        os::unix::fs::PermissionsExt,
        path::Path,
        time::{Duration, Instant},
    };

    fn host(directory: &Path) -> Host {
        host_with(directory, &["audio.frames"])
    }

    fn host_with(directory: &Path, capabilities: &[&str]) -> Host {
        host_for(directory, "fixture.worker", capabilities)
    }

    fn host_for(directory: &Path, id: &str, capabilities: &[&str]) -> Host {
        let source = directory.join("process");
        fs::create_dir_all(source.join("bin")).unwrap();
        let entry = source.join("bin/worker");
        fs::write(&entry, b"fixture worker").unwrap();
        fs::set_permissions(&entry, fs::Permissions::from_mode(0o700)).unwrap();
        let path = source.join("mod.json");
        let bytes = serde_json::to_vec(&json!({
            "schemaVersion": 2, "kind": "process", "id": id,
            "version": "1.0.0", "hostApi": {"min": "1.0.0", "max": "1.0.0"},
            "entry": "bin/worker",
            "platforms": [{"os": "linux", "arch": std::env::consts::ARCH,
                "digest": sha256(b"fixture worker")}],
            "capabilities": capabilities, "settings": {},
        }))
        .unwrap();
        fs::write(&path, bytes).unwrap();
        let mut host = Host::open(&directory.join("host"), Vec::new()).unwrap();
        let approved = host.approve_import(&path, 1, 0).unwrap();
        let installed = host.install(&path, 2, approved.revision).unwrap();
        host.activate(id, installed.revision).unwrap();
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
    fn the_dormant_owner_keeps_supervision_and_never_grants_the_microphone() {
        let (_temp, host, mut runtime) = setup();
        let worker = runtime.inject_fixture(|_| "microphone");
        let running = runtime.start(&host, "fixture.worker").unwrap();
        assert_eq!((running.state, running.mic), ("running", "idle"));
        for _ in 0..8 {
            runtime.tick(&host, Instant::now());
            std::thread::sleep(Duration::from_millis(10));
        }
        // The fixture records a grant on the wire; a dormant owner never writes one.
        assert!(!worker.data().join("granted").exists());
        assert!(runtime.take_intents().is_empty());
        assert_eq!(runtime.view("fixture.worker").mic, "idle");
        // The old supervision and stop path still run without the microphone.
        let stopped = runtime.stop(&host, "fixture.worker").unwrap();
        assert_eq!((stopped.state, stopped.mic), ("stopped", "stopped"));
        assert_eq!(worker.starts(), 1);
        worker.assert_reaped();
    }

    #[test]
    fn the_enabled_owner_grants_after_start_and_fences_a_stale_launch() {
        let (_temp, mut host, mut runtime) = setup();
        runtime.enable();
        let worker = runtime.inject_fixture(|_| "microphone");
        let running = runtime.start(&host, "fixture.worker").unwrap();
        assert_eq!((running.state, running.mic), ("running", "idle"));
        let deadline = Instant::now() + Duration::from_secs(5);
        while !worker.data().join("granted").exists() {
            runtime.tick(&host, Instant::now());
            assert!(Instant::now() < deadline, "the enabled owner never granted");
            std::thread::sleep(Duration::from_millis(10));
        }
        // A fixture that negotiates only `audio.frames` publishes no status, so
        // the wire grant is the observable while the projection stays idle.
        let granted = runtime.view("fixture.worker");
        assert_eq!((granted.state, granted.mic), ("running", "idle"));
        // A registry record that no longer matches the launch identity fences the
        // holder through the bounded existing stop and a confirmed reap.
        let revision = host.get_snapshot().revision;
        host.deactivate("fixture.worker", revision).unwrap();
        runtime.tick(&host, Instant::now());
        let stopped = runtime.view("fixture.worker");
        assert_eq!((stopped.state, stopped.mic), ("stopped", "stopped"));
        assert_eq!(worker.starts(), 1);
        worker.assert_reaped();
        for _ in 0..4 {
            runtime.tick(&host, Instant::now());
        }
        assert_eq!(runtime.view("fixture.worker").mic, "stopped");
        assert_eq!(worker.starts(), 1, "a refused holder is never regranted");
        assert_eq!(runtime.start(&host, "fixture.worker").err(), Some("E_NOT_ACTIVE"));
    }

    #[test]
    fn the_enabled_owner_fences_an_acknowledged_suspended_holder() {
        let temp = tempfile::tempdir().unwrap();
        let mut host = host_with(
            temp.path(),
            &["audio.frames", "status.publish", "conversation.intent"],
        );
        let mut runtime = ProcessRuntime::new(false);
        runtime.enable();
        let worker = runtime.inject_fixture_with(
            |_| "conversation",
            &["status.publish", "conversation.intent"],
        );
        runtime.start(&host, "fixture.worker").unwrap();
        let deadline = Instant::now() + Duration::from_secs(8);
        while runtime.view("fixture.worker").mic != "listening" {
            runtime.tick(&host, Instant::now());
            assert!(Instant::now() < deadline, "the owner never acquired the microphone");
            std::thread::sleep(Duration::from_millis(10));
        }
        // The facade drives the same owner and admits exactly one intent.
        let mut intents = runtime.take_intents();
        while intents.is_empty() {
            runtime.tick(&host, Instant::now());
            intents = runtime.take_intents();
            assert!(Instant::now() < deadline, "the facade never accepted an intent");
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!((intents.len(), intents[0].lease), (1, 1));
        // TTS revokes the epoch; the fixture withholds its ack until the ping.
        runtime.apply_flags(
            Some(&host),
            ConversationFlags { speaking: true, confirmation_pending: false },
            Instant::now(),
        );
        while !worker.data().join("lease-revoked").exists() {
            runtime.tick(&host, Instant::now());
            assert!(Instant::now() < deadline, "the revoke never reached the fixture");
            std::thread::sleep(Duration::from_millis(10));
        }
        runtime.ping("fixture.worker", 1);
        while runtime.view("fixture.worker").mic != "tts-suspended" {
            runtime.tick(&host, Instant::now());
            assert!(Instant::now() < deadline, "the acknowledged suspension never settled");
            std::thread::sleep(Duration::from_millis(10));
        }
        // An acknowledged suspended holder still owns the slot: a stale registry
        // fences it and the confirmed reap releases the microphone.
        let revision = host.get_snapshot().revision;
        host.deactivate("fixture.worker", revision).unwrap();
        runtime.tick(&host, Instant::now());
        let stopped = runtime.view("fixture.worker");
        assert_eq!((stopped.state, stopped.mic), ("stopped", "stopped"));
        assert_eq!(worker.starts(), 1);
        worker.assert_reaped();
        for _ in 0..4 {
            runtime.tick(&host, Instant::now());
        }
        assert_eq!(runtime.view("fixture.worker").mic, "stopped");
    }

    #[test]
    fn an_enabled_owner_reports_a_closed_pause_write_without_a_false_pause() {
        let (_temp, host, mut runtime) = setup();
        runtime.enable();
        let worker = runtime.inject_fixture(|_| "microphone-closed");
        let running = runtime.start(&host, "fixture.worker").unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while !worker.data().join("input-closed").exists() {
            runtime.tick(&host, Instant::now());
            assert!(Instant::now() < deadline, "the fixture never closed its input");
            std::thread::sleep(Duration::from_millis(10));
        }
        let paused = runtime.pause(&host, "fixture.worker").unwrap();
        assert_eq!(
            (paused.state, paused.mic, paused.last_error, paused.failures),
            ("running", "idle", Some("E_WORKER_CLOSED"), running.failures)
        );
        runtime.stop(&host, "fixture.worker").unwrap();
        worker.assert_reaped();
    }

    #[test]
    fn a_pause_then_resume_without_a_tick_keeps_the_microphone_listening() {
        let temp = tempfile::tempdir().unwrap();
        let host = host_with(
            temp.path(),
            &["audio.frames", "status.publish", "conversation.intent"],
        );
        let mut runtime = ProcessRuntime::new(false);
        runtime.enable();
        let worker = runtime.inject_fixture_with(
            |_| "conversation",
            &["status.publish", "conversation.intent"],
        );
        runtime.start(&host, "fixture.worker").unwrap();
        let deadline = Instant::now() + Duration::from_secs(8);
        while runtime.view("fixture.worker").mic != "listening" {
            runtime.tick(&host, Instant::now());
            assert!(Instant::now() < deadline, "the owner never listened");
            std::thread::sleep(Duration::from_millis(10));
        }
        // The confirmed path still pauses and resumes the one live lease.
        runtime.pause(&host, "fixture.worker").unwrap();
        while runtime.view("fixture.worker").mic != "paused" {
            runtime.tick(&host, Instant::now());
            assert!(Instant::now() < deadline, "the pause never settled");
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(runtime.resume(&host, "fixture.worker").unwrap().mic, "idle");
        while runtime.view("fixture.worker").mic != "listening" {
            runtime.tick(&host, Instant::now());
            assert!(Instant::now() < deadline, "the resume never settled");
            std::thread::sleep(Duration::from_millis(10));
        }
        runtime.take_pending();
        // No tick between the two commands: the Pause is on the wire and no
        // status confirms it, so the view is still listening when Resume arrives.
        let paused = runtime.pause(&host, "fixture.worker").unwrap();
        assert_eq!((paused.state, paused.mic), ("running", "listening"));
        let resumed = runtime.resume(&host, "fixture.worker").unwrap();
        assert_eq!((resumed.state, resumed.mic), ("running", "listening"));
        // The queued Pause ack is stale and never lands: the microphone keeps
        // listening instead of reporting the cancelled pause.
        let mut mics = Vec::new();
        for _ in 0..16 {
            runtime.tick(&host, Instant::now());
            mics.extend(runtime.take_pending().into_iter().map(|(_, view)| view.mic));
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(runtime.view("fixture.worker").mic, "listening");
        assert!(!mics.contains(&"paused"), "the pause landed: {mics:?}");
        runtime.stop(&host, "fixture.worker").unwrap();
        worker.assert_reaped();
    }

    #[test]
    fn a_launch_selection_records_the_host_verified_digest_before_the_fixture() {
        let (temp, host, mut runtime) = setup();
        let worker = runtime.inject_fixture(|_| "supervisor-clean");
        runtime.start(&host, "fixture.worker").unwrap();
        let selections = worker.selections();
        assert_eq!(selections.len(), 1);
        assert_eq!(selections[0].version, "1.0.0");
        // The recorded digest is the installed package the host verified, not the
        // synthetic ELF the injected factory actually executed.
        let manifest = fs::read(temp.path().join("process/mod.json")).unwrap();
        assert_eq!(selections[0].digest, sha256(&manifest));
        assert!(selections[0].package_dir.ends_with("packages/fixture.worker/1.0.0"));
        runtime.stop(&host, "fixture.worker").unwrap();
        worker.assert_reaped();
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
    fn a_zero_exit_before_ready_is_a_crashed_view_with_its_cause() {
        let (_temp, host, mut runtime) = setup();
        let worker = runtime.inject_fixture(|generation| {
            if generation == 1 {
                "exit-before-ready-0"
            } else {
                "supervisor-clean"
            }
        });
        let failed = runtime.start(&host, "fixture.worker").unwrap();
        assert_eq!(
            (
                failed.state,
                failed.generation,
                failed.failures,
                failed.last_error,
            ),
            ("crashed", 1, 1, Some("E_WORKER_CLOSED"))
        );
        assert_eq!(
            phases(runtime.take_pending()),
            [("starting", 1), ("crashed", 2)]
        );
        assert_eq!(runtime.view("fixture.worker"), failed);
        assert_eq!(worker.starts(), 1);
        worker.assert_reaped();
        // The existing failure policy still provides the one automatic retry.
        let recovered = runtime.tick(&host, Instant::now() + Duration::from_secs(30));
        assert_eq!(phases(recovered), [("starting", 3), ("running", 4)]);
        let running = runtime.view("fixture.worker");
        assert_eq!((running.state, running.failures), ("running", 1));
        runtime.stop(&host, "fixture.worker").unwrap();
        worker.assert_reaped();
    }

    #[test]
    fn a_zero_exit_after_ready_stays_a_stopped_view_without_a_retry() {
        let (_temp, host, mut runtime) = setup();
        let worker = runtime.inject_fixture(|_| "exit-after-ready-0");
        let running = runtime.start(&host, "fixture.worker").unwrap();
        assert_eq!(running.state, "running");
        let mut events = runtime.take_pending();
        for _ in 0..256 {
            if runtime.view("fixture.worker").state == "stopped" {
                break;
            }
            events.extend(runtime.tick(&host, Instant::now()));
            std::thread::sleep(Duration::from_millis(10));
        }
        let stopped = runtime.view("fixture.worker");
        assert_eq!(
            (stopped.state, stopped.failures, stopped.last_error),
            ("stopped", 0, None)
        );
        assert_eq!(
            phases(events),
            [("starting", 1), ("running", 2), ("stopped", 3)]
        );
        runtime.tick(&host, Instant::now() + Duration::from_secs(3600));
        assert_eq!(runtime.view("fixture.worker").state, "stopped");
        assert_eq!(worker.starts(), 1);
        worker.assert_reaped();
    }

    #[test]
    fn an_unconfirmed_reap_is_a_disabled_view_and_blocks_registry_and_start() {
        let (_temp, host, mut runtime) = setup();
        let worker = runtime.inject_fixture(|_| "exit-after-ready-0");
        runtime.start(&host, "fixture.worker").unwrap();
        reap_externally(&worker);
        runtime.take_pending();
        // A registry transition cannot commit while the old worker's reap is
        // unconfirmed; E_BUSY is deliberately reused for that refusal.
        assert_eq!(
            runtime.stop_for_registry("fixture.worker").err(),
            Some("E_BUSY")
        );
        assert_eq!(
            phases(runtime.take_pending()),
            [("stopping", 3), ("disabled", 4)]
        );
        let view = runtime.view("fixture.worker");
        assert_eq!(
            (view.state, view.failures, view.last_error),
            ("disabled", 0, Some("E_WORKER_CLEANUP"))
        );
        // The public stop reports the failed view, never a command error.
        assert_eq!(runtime.stop(&host, "fixture.worker").unwrap(), view);
        assert!(runtime.take_pending().is_empty());
        // A later start refuses without launching or clearing the failure.
        for _ in 0..2 {
            assert_eq!(
                runtime.start(&host, "fixture.worker").err(),
                Some("E_DISABLED")
            );
        }
        assert_eq!(runtime.view("fixture.worker"), view);
        assert!(runtime.take_pending().is_empty());
        // A blocked stop leaves no pending retry.
        runtime.tick(&host, Instant::now() + Duration::from_secs(30));
        assert_eq!(worker.starts(), 1);
        assert!(runtime.take_pending().is_empty());
        // A reinstall cannot reuse the unconfirmed owner.
        runtime.remove("fixture.worker");
        assert_eq!(runtime.view("fixture.worker"), view);
        assert_eq!(worker.starts(), 1);
    }

    #[test]
    fn status_and_snapshot_projection_cover_process_mods_only() {
        let temp = tempfile::tempdir().unwrap();
        let mut host = host(temp.path());
        let bytes = serde_json::to_vec(&json!({
            "schemaVersion": 1, "id": "fixture.data", "version": "1.0.0",
            "hostApi": {"min": "1.0.0", "max": "1.0.0"}, "capabilities": [],
            "exclusive": [], "settings": {},
        }))
        .unwrap();
        let path = temp.path().join("data.json");
        fs::write(&path, &bytes).unwrap();
        let revision = host.get_snapshot().revision;
        let approved = host.approve_import(&path, 1, revision).unwrap();
        host.install(&path, 2, approved.revision).unwrap();

        let runtime = ProcessRuntime::new(false);
        let status = serde_json::to_value(runtime.status(&host)).unwrap();
        assert_eq!(
            status,
            json!({"processes": [{"id": "fixture.worker", "state": "stopped",
                "mic": "stopped", "generation": 0, "sequence": 0,
                "failures": 0, "lastError": null}]})
        );

        let mut snapshot = host.get_snapshot();
        runtime.attach(&mut snapshot);
        let document = serde_json::to_value(&snapshot).unwrap();
        let mods = document["mods"].as_array().unwrap();
        let process = mods.iter().find(|view| view["id"] == "fixture.worker").unwrap();
        assert_eq!(
            process["process"],
            json!({"state": "stopped", "mic": "stopped", "generation": 0,
                "sequence": 0, "failures": 0, "lastError": null})
        );
        assert_eq!(snapshot.mods.len(), 2);
        assert_eq!(
            snapshot
                .mods
                .iter()
                .find(|view| view.id == "fixture.worker")
                .unwrap()
                .process,
            Some(runtime.view("fixture.worker"))
        );
        // The v1 contribution keeps its exact shape: no process field at all.
        let contribution = mods.iter().find(|view| view["id"] == "fixture.data").unwrap();
        assert!(contribution.get("process").is_none());
        assert_eq!(
            contribution.as_object().unwrap().keys().cloned().collect::<Vec<_>>(),
            [
                "active",
                "capabilities",
                "disabled",
                "id",
                "kind",
                "provenance",
                "settings",
                "settingsSchema",
                "version"
            ]
        );
    }

    #[test]
    fn shutdown_reaps_every_worker_and_latches_an_unconfirmed_reap() {
        let (temp, host, mut runtime) = setup();
        let marker = temp.path().join("host/run.marker");
        let worker = runtime.inject_fixture(|_| "supervisor-clean");
        runtime.start(&host, "fixture.worker").unwrap();
        assert!(marker.exists());
        let confirmed = runtime.shutdown();
        assert!(confirmed);
        worker.assert_reaped();
        host.finish(confirmed);
        assert!(!marker.exists());

        // One unconfirmed reap keeps every later shutdown from claiming a clean
        // run, even after the owned workers map is empty.
        let (temp, host, mut runtime) = setup();
        let marker = temp.path().join("host/run.marker");
        let worker = runtime.inject_fixture(|_| "exit-after-ready-0");
        runtime.start(&host, "fixture.worker").unwrap();
        reap_externally(&worker);
        assert!(marker.exists());
        for _ in 0..2 {
            let confirmed = runtime.shutdown();
            assert!(!confirmed);
            host.finish(confirmed);
            assert!(marker.exists());
        }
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
        assert_eq!(runtime.start(&host, "fixture.worker").err(), Some("E_DISABLED"));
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

    const WAKE_ID: &str = "modora.wake";
    const WAKE_CAPS: &[&str] = &["audio.frames", "status.publish", "conversation.intent"];
    const WAKE_FIXTURE_CAPS: &[&str] = &["status.publish", "conversation.intent"];

    fn wake_setup(
        mode: &'static str,
        fixture_caps: &[&str],
    ) -> (tempfile::TempDir, Host, ProcessRuntime, std::sync::Arc<TestWorker>) {
        let temp = tempfile::tempdir().unwrap();
        let host = host_for(temp.path(), WAKE_ID, WAKE_CAPS);
        let mut runtime = ProcessRuntime::new(false);
        runtime.enable();
        let worker = runtime.inject_fixture_for(WAKE_ID, move |_| mode, fixture_caps);
        (temp, host, runtime, worker)
    }

    fn speaking() -> ConversationFlags {
        ConversationFlags {
            speaking: true,
            confirmation_pending: false,
        }
    }

    fn tick_until(
        runtime: &mut ProcessRuntime,
        host: &Host,
        message: &str,
        mut ready: impl FnMut(&mut ProcessRuntime) -> bool,
    ) {
        let deadline = Instant::now() + Duration::from_secs(8);
        loop {
            runtime.tick(host, Instant::now());
            if ready(runtime) {
                return;
            }
            assert!(Instant::now() < deadline, "{message}");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    fn wait_file(runtime: &mut ProcessRuntime, host: &Host, path: &Path, message: &str) {
        tick_until(runtime, host, message, |_| path.exists());
    }

    fn wait_file_value(
        runtime: &mut ProcessRuntime,
        host: &Host,
        path: &Path,
        expected: &str,
        message: &str,
    ) {
        tick_until(runtime, host, message, |_| {
            fs::read_to_string(path).ok().as_deref() == Some(expected)
        });
    }

    fn wake_handoff_start(
        mode: &'static str,
    ) -> (
        tempfile::TempDir,
        Host,
        ProcessRuntime,
        std::sync::Arc<TestWorker>,
        WakeBargeInNotice,
    ) {
        let (temp, host, mut runtime, worker) = wake_setup(mode, WAKE_FIXTURE_CAPS);
        runtime.set_wake_barge_in(true);
        runtime.apply_flags(Some(&host), speaking(), Instant::now());
        runtime.start(&host, WAKE_ID).unwrap();
        let notice = wait_notice(&mut runtime, &host, "no wake-only notice");
        (temp, host, runtime, worker, notice)
    }

    fn wait_notice(runtime: &mut ProcessRuntime, host: &Host, message: &str) -> WakeBargeInNotice {
        let mut notice = None;
        tick_until(runtime, host, message, |runtime| {
            notice = runtime.take_wake_barge_in();
            notice.is_some()
        });
        notice.unwrap()
    }

    fn wait_intents(runtime: &mut ProcessRuntime, host: &Host, message: &str) -> Vec<Intent> {
        let mut intents = Vec::new();
        tick_until(runtime, host, message, |runtime| {
            intents = runtime.take_intents();
            !intents.is_empty()
        });
        intents
    }

    fn idle_ticks(runtime: &mut ProcessRuntime, host: &Host, count: usize) {
        for _ in 0..count {
            runtime.tick(host, Instant::now());
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    fn queue_wake_notice(host: &Host, runtime: &mut ProcessRuntime) {
        runtime.apply_flags(Some(host), speaking(), Instant::now());
        runtime.start(host, WAKE_ID).unwrap();
        tick_until(runtime, host, "wake-only notice was never queued", |runtime| {
            runtime.pending_wake_barge_in().is_some()
        });
        assert_eq!(runtime.pending_wake_barge_in().unwrap().mod_id, WAKE_ID);
    }

    fn assert_no_stale_notice(runtime: &mut ProcessRuntime) {
        assert!(runtime.pending_wake_barge_in().is_none(), "stale queued notice survived invalidation");
        assert!(runtime.take_wake_barge_in().is_none(), "stale queued notice survived invalidation");
    }

    #[test]
    fn verifier_queued_notice_after_stop() {
        let (_temp, host, mut runtime, worker) = wake_setup("wake", WAKE_FIXTURE_CAPS);
        runtime.set_wake_barge_in(true);
        queue_wake_notice(&host, &mut runtime);
        let queued = runtime.pending_wake_barge_in().cloned().unwrap();
        assert_eq!((queued.mod_id.as_str(), queued.lease, queued.ts_ms), (WAKE_ID, 1, 1));
        runtime.stop(&host, WAKE_ID).unwrap();
        assert_no_stale_notice(&mut runtime);
        worker.assert_reaped();
        // A fresh owner/epoch after stop starts a new one-shot, never a replay.
        runtime.start(&host, WAKE_ID).unwrap();
        tick_until(&mut runtime, &host, "fresh wake-only notice was never queued", |runtime| {
            runtime.pending_wake_barge_in().is_some()
        });
        let fresh = runtime.take_wake_barge_in().unwrap();
        assert_eq!((fresh.lease, fresh.ts_ms), (2, 2));
        assert!(runtime.take_wake_barge_in().is_none());
        runtime.stop(&host, WAKE_ID).unwrap();
        worker.assert_reaped();
    }

    #[test]
    fn queued_notice_is_discarded_by_ownership_and_gate_invalidations() {
        // stop_for_registry uses the same bounded stop path.
        let (_temp, host, mut runtime, worker) = wake_setup("wake", WAKE_FIXTURE_CAPS);
        runtime.set_wake_barge_in(true);
        queue_wake_notice(&host, &mut runtime);
        runtime.stop_for_registry(WAKE_ID).unwrap();
        assert_no_stale_notice(&mut runtime);
        worker.assert_reaped();
        // Registry deactivation fences the owner through the next tick.
        let (_temp, mut host, mut runtime, worker) = wake_setup("wake", WAKE_FIXTURE_CAPS);
        runtime.set_wake_barge_in(true);
        queue_wake_notice(&host, &mut runtime);
        let revision = host.get_snapshot().revision;
        host.deactivate(WAKE_ID, revision).unwrap();
        tick_until(&mut runtime, &host, "deactivated wake holder was not fenced", |runtime| {
            runtime.view(WAKE_ID).state == "stopped"
        });
        assert_no_stale_notice(&mut runtime);
        worker.assert_reaped();
        // Disabling and re-enabling while still speaking rotates to epoch 2;
        // epoch 1's queued notice is never delivered or replayed.
        let (_temp, host, mut runtime, worker) = wake_setup("wake", WAKE_FIXTURE_CAPS);
        runtime.set_wake_barge_in(true);
        queue_wake_notice(&host, &mut runtime);
        runtime.set_wake_barge_in(false);
        assert_no_stale_notice(&mut runtime);
        wait_file(
            &mut runtime,
            &host,
            &worker.data().join("lease-revoked"),
            "disabling the gate did not revoke wake-only",
        );
        assert_no_stale_notice(&mut runtime);
        runtime.set_wake_barge_in(true);
        tick_until(&mut runtime, &host, "fresh wake-only notice was never queued", |runtime| {
            runtime.pending_wake_barge_in().is_some()
        });
        let fresh = runtime.take_wake_barge_in().unwrap();
        assert_eq!((fresh.lease, fresh.ts_ms), (2, 2));
        runtime.stop(&host, WAKE_ID).unwrap();
        worker.assert_reaped();
    }

    #[test]
    fn wake_only_admission_is_default_off_and_exact_wake_mod_is_admitted_after_opt_in() {
        let (_temp, mut host, mut runtime, worker) = wake_setup("wake", WAKE_FIXTURE_CAPS);
        runtime.apply_flags(Some(&host), speaking(), Instant::now());
        runtime.start(&host, WAKE_ID).unwrap();
        idle_ticks(&mut runtime, &host, 8);
        assert!(!worker.data().join("wake-granted").exists(), "default-off admitted wake");
        assert!(runtime.take_wake_barge_in().is_none());
        assert!(runtime.take_intents().is_empty());
        // Future T3 host wiring flips only this internal gate.
        runtime.set_wake_barge_in(true);
        wait_file(
            &mut runtime,
            &host,
            &worker.data().join("wake-granted"),
            "eligible wake was never admitted",
        );
        let notice = wait_notice(&mut runtime, &host, "no typed wake-only notice");
        assert_eq!((notice.mod_id.as_str(), notice.lease, notice.ts_ms), (WAKE_ID, 1, 1));
        assert_eq!(runtime.view(WAKE_ID).mic, "tts-suspended");
        idle_ticks(&mut runtime, &host, 4);
        assert!(runtime.take_wake_barge_in().is_none());
        assert!(!worker.data().join("capture-received").exists());
        assert!(runtime.take_intents().is_empty());
        // Approval/activation is rechecked every tick: deactivation fences the holder.
        let revision = host.get_snapshot().revision;
        host.deactivate(WAKE_ID, revision).unwrap();
        tick_until(&mut runtime, &host, "deactivated wake holder was not fenced", |runtime| {
            runtime.view(WAKE_ID).state == "stopped"
        });
        assert!(runtime.take_wake_barge_in().is_none());
        worker.assert_reaped();
    }

    #[test]
    fn wake_only_accepts_one_notice_then_playback_end_rotates_to_a_fresh_normal_epoch() {
        let (_temp, host, mut runtime, worker) = wake_setup("wake-duplicate", WAKE_FIXTURE_CAPS);
        runtime.set_wake_barge_in(true);
        runtime.apply_flags(Some(&host), speaking(), Instant::now());
        runtime.start(&host, WAKE_ID).unwrap();
        let notice = wait_notice(&mut runtime, &host, "no wake-only notice");
        assert_eq!((notice.lease, notice.ts_ms), (1, 1));
        idle_ticks(&mut runtime, &host, 6);
        assert!(runtime.take_wake_barge_in().is_none());
        assert!(!worker.data().join("capture-received").exists());
        assert!(runtime.take_intents().is_empty());
        // Leaving playback revokes epoch 1 and only fresh epoch 2 captures the question.
        runtime.apply_flags(Some(&host), ConversationFlags::default(), Instant::now());
        let intents = wait_intents(
            &mut runtime,
            &host,
            "ordinary flow did not resume on a fresh epoch",
        );
        assert_eq!(intents.len(), 1);
        assert_eq!((intents[0].lease, intents[0].text.as_str()), (2, "  wake capture  "));
        assert_eq!(fs::read_to_string(worker.data().join("capture-received")).unwrap(), "2");
        assert!(runtime.take_wake_barge_in().is_none());
        assert!(runtime.take_intents().is_empty());
        runtime.stop(&host, WAKE_ID).unwrap();
        worker.assert_reaped();
    }

    #[test]
    fn wake_only_rejects_unrelated_and_underpermissioned_mods() {
        let cases: [(&str, &[&str], &[&str], &'static str, &str); 2] = [
            ("fixture.worker", &["audio.frames"], &[], "microphone", "granted"),
            (
                WAKE_ID,
                &["audio.frames", "status.publish"],
                &["status.publish"],
                "wake-no-intent",
                "wake-granted",
            ),
        ];
        for (id, host_caps, fixture_caps, mode, denied_marker) in cases {
            let temp = tempfile::tempdir().unwrap();
            let host = host_for(temp.path(), id, host_caps);
            let mut runtime = ProcessRuntime::new(false);
            runtime.enable();
            runtime.set_wake_barge_in(true);
            let worker = runtime.inject_fixture_for(id, move |_| mode, fixture_caps);
            runtime.apply_flags(Some(&host), speaking(), Instant::now());
            runtime.start(&host, id).unwrap();
            idle_ticks(&mut runtime, &host, 8);
            assert!(!worker.data().join(denied_marker).exists(), "{id}: {denied_marker}");
            assert!(runtime.take_wake_barge_in().is_none(), "{id}");
            runtime.stop(&host, id).unwrap();
            worker.assert_reaped();
        }
    }

    #[test]
    fn wake_only_confirmation_is_a_hard_block_and_rechecks_on_clear() {
        let (_temp, host, mut runtime, worker) = wake_setup("wake", WAKE_FIXTURE_CAPS);
        runtime.set_wake_barge_in(true);
        runtime.apply_flags(Some(&host), speaking(), Instant::now());
        runtime.start(&host, WAKE_ID).unwrap();
        wait_notice(&mut runtime, &host, "wake-only epoch never admitted");
        runtime.apply_flags(
            Some(&host),
            ConversationFlags { speaking: true, confirmation_pending: true },
            Instant::now(),
        );
        wait_file(
            &mut runtime,
            &host,
            &worker.data().join("lease-revoked"),
            "confirmation did not revoke wake-only",
        );
        idle_ticks(&mut runtime, &host, 6);
        assert_eq!(fs::read_to_string(worker.data().join("wake-granted")).unwrap(), "1");
        assert!(runtime.take_wake_barge_in().is_none());
        assert!(runtime.take_intents().is_empty());
        // Clearing confirmation during the same playback grants a fresh epoch 2.
        runtime.apply_flags(Some(&host), speaking(), Instant::now());
        let notice = wait_notice(&mut runtime, &host, "fresh wake-only epoch not admitted");
        assert_eq!((notice.lease, notice.ts_ms), (2, 2));
        assert_eq!(fs::read_to_string(worker.data().join("wake-granted")).unwrap(), "2");
        assert!(!worker.data().join("capture-received").exists());
        assert!(runtime.take_intents().is_empty());
        runtime.stop(&host, WAKE_ID).unwrap();
        worker.assert_reaped();
    }

    #[test]
    fn wake_handoff_acknowledged_stop_captures_once_on_fresh_normal_epoch_without_second_wake() {
        let (_temp, host, mut runtime, worker, notice) = wake_handoff_start("wake-handoff");
        assert_eq!((notice.mod_id.as_str(), notice.lease, notice.ts_ms), (WAKE_ID, 1, 1));
        assert_eq!(fs::read_to_string(worker.data().join("wake-emitted")).unwrap(), "1");
        assert_eq!(fs::read_to_string(worker.data().join("wake-granted")).unwrap(), "1");
        assert!(!worker.data().join("capture-received").exists());
        assert!(runtime.take_intents().is_empty());
        assert!(runtime.acknowledge_wake_barge_in(Some(&host), &notice, Instant::now()));
        assert!(!runtime.acknowledge_wake_barge_in(Some(&host), &notice, Instant::now()));
        runtime.apply_flags(Some(&host), ConversationFlags::default(), Instant::now());
        let intents = wait_intents(&mut runtime, &host, "handoff did not capture the fresh epoch");
        assert_eq!(intents.len(), 1);
        assert_eq!(intents[0].lease, 2);
        assert_eq!(intents[0].text, "  wake capture  ");
        assert_eq!(intents[0].confidence, 0.75);
        assert!(intents[0].id.parse::<u64>().is_ok_and(|id| id > 0));
        assert_eq!(fs::read_to_string(worker.data().join("capture-received")).unwrap(), "2");
        assert_eq!(fs::read_to_string(worker.data().join("capture-count")).unwrap(), "1");
        assert_eq!(fs::read_to_string(worker.data().join("wake-granted")).unwrap(), "2");
        assert_eq!(fs::read_to_string(worker.data().join("wake-emitted")).unwrap(), "1");
        idle_ticks(&mut runtime, &host, 6);
        assert!(runtime.take_wake_barge_in().is_none());
        assert!(runtime.take_intents().is_empty());
        assert_eq!(fs::read_to_string(worker.data().join("capture-count")).unwrap(), "1");
        assert!(!runtime.acknowledge_wake_barge_in(Some(&host), &notice, Instant::now()));
        runtime.stop(&host, WAKE_ID).unwrap();
        worker.assert_reaped();
    }

    #[test]
    fn wake_handoff_rejects_wrong_and_stale_acknowledgements() {
        let (_temp, host, mut runtime, worker, notice) = wake_handoff_start("wake-handoff");
        let wrong_mod = WakeBargeInNotice { mod_id: "other.worker".into(), ..notice.clone() };
        let wrong_lease = WakeBargeInNotice { lease: notice.lease + 1, ..notice.clone() };
        let wrong_ts = WakeBargeInNotice { ts_ms: notice.ts_ms + 1, ..notice.clone() };
        assert!(!runtime.acknowledge_wake_barge_in(Some(&host), &wrong_mod, Instant::now()));
        assert!(!runtime.acknowledge_wake_barge_in(Some(&host), &wrong_lease, Instant::now()));
        assert!(!runtime.acknowledge_wake_barge_in(Some(&host), &wrong_ts, Instant::now()));
        assert!(!runtime.acknowledge_wake_barge_in(None, &notice, Instant::now()));
        assert!(!worker.data().join("lease-revoked").exists());
        assert_eq!(fs::read_to_string(worker.data().join("wake-granted")).unwrap(), "1");
        idle_ticks(&mut runtime, &host, 4);
        assert!(!worker.data().join("capture-received").exists());
        assert!(runtime.take_intents().is_empty());
        assert!(runtime.acknowledge_wake_barge_in(Some(&host), &notice, Instant::now()));
        runtime.apply_flags(Some(&host), ConversationFlags::default(), Instant::now());
        let intents = wait_intents(&mut runtime, &host, "exact ack did not capture");
        assert_eq!(intents.len(), 1);
        assert_eq!(intents[0].lease, 2);
        idle_ticks(&mut runtime, &host, 6);
        assert!(!runtime.acknowledge_wake_barge_in(Some(&host), &notice, Instant::now()));
        assert!(runtime.take_intents().is_empty());
        assert_eq!(fs::read_to_string(worker.data().join("capture-count")).unwrap(), "1");
        runtime.stop(&host, WAKE_ID).unwrap();
        worker.assert_reaped();
    }

    #[test]
    fn wake_handoff_natural_end_without_ack_never_captures() {
        let (_temp, host, mut runtime, worker, notice) = wake_handoff_start("wake-handoff");
        runtime.apply_flags(Some(&host), ConversationFlags::default(), Instant::now());
        wait_file_value(
            &mut runtime,
            &host,
            &worker.data().join("wake-granted"),
            "2",
            "fresh normal epoch was not granted after natural end",
        );
        idle_ticks(&mut runtime, &host, 8);
        assert!(!worker.data().join("capture-received").exists());
        assert!(!worker.data().join("capture-count").exists());
        assert!(runtime.take_intents().is_empty());
        assert_eq!(fs::read_to_string(worker.data().join("wake-emitted")).unwrap(), "1");
        assert!(!runtime.acknowledge_wake_barge_in(Some(&host), &notice, Instant::now()));
        idle_ticks(&mut runtime, &host, 4);
        assert!(!worker.data().join("capture-received").exists());
        assert!(runtime.take_intents().is_empty());
        runtime.stop(&host, WAKE_ID).unwrap();
        worker.assert_reaped();
    }

    #[test]
    fn wake_handoff_is_default_off_and_never_captures() {
        let (_temp, host, mut runtime, worker) = wake_setup("wake-handoff", WAKE_FIXTURE_CAPS);
        runtime.apply_flags(Some(&host), speaking(), Instant::now());
        runtime.start(&host, WAKE_ID).unwrap();
        idle_ticks(&mut runtime, &host, 10);
        assert!(!worker.data().join("wake-granted").exists());
        assert!(runtime.take_wake_barge_in().is_none());
        assert!(!worker.data().join("capture-received").exists());
        assert!(runtime.take_intents().is_empty());
        let fake = WakeBargeInNotice { mod_id: WAKE_ID.into(), lease: 1, ts_ms: 1 };
        assert!(!runtime.acknowledge_wake_barge_in(Some(&host), &fake, Instant::now()));
        idle_ticks(&mut runtime, &host, 4);
        assert!(!worker.data().join("capture-received").exists());
        assert!(runtime.take_wake_barge_in().is_none());
        assert!(runtime.take_intents().is_empty());
        runtime.stop(&host, WAKE_ID).unwrap();
        worker.assert_reaped();
    }

    #[test]
    fn wake_handoff_stop_and_deactivation_invalidate_pending_capture() {
        let (_temp, host, mut runtime, worker, notice) = wake_handoff_start("wake-handoff");
        assert!(runtime.acknowledge_wake_barge_in(Some(&host), &notice, Instant::now()));
        runtime.stop(&host, WAKE_ID).unwrap();
        worker.assert_reaped();
        runtime.apply_flags(Some(&host), ConversationFlags::default(), Instant::now());
        idle_ticks(&mut runtime, &host, 8);
        assert!(!worker.data().join("capture-received").exists());
        assert!(runtime.take_intents().is_empty());
        assert!(!runtime.acknowledge_wake_barge_in(Some(&host), &notice, Instant::now()));

        let (_temp, mut host, mut runtime, worker, notice) = wake_handoff_start("wake-handoff");
        assert!(runtime.acknowledge_wake_barge_in(Some(&host), &notice, Instant::now()));
        let revision = host.get_snapshot().revision;
        host.deactivate(WAKE_ID, revision).unwrap();
        tick_until(&mut runtime, &host, "deactivated handoff owner was not fenced", |runtime| {
            runtime.view(WAKE_ID).state == "stopped"
        });
        idle_ticks(&mut runtime, &host, 6);
        assert!(!worker.data().join("capture-received").exists());
        assert!(runtime.take_intents().is_empty());
        assert!(!runtime.acknowledge_wake_barge_in(Some(&host), &notice, Instant::now()));
        worker.assert_reaped();
    }

    #[test]
    fn wake_handoff_confirmation_blocks_and_clears_pending_capture() {
        let (_temp, host, mut runtime, worker, notice) = wake_handoff_start("wake-handoff");
        runtime.apply_flags(
            Some(&host),
            ConversationFlags { speaking: true, confirmation_pending: true },
            Instant::now(),
        );
        assert!(!runtime.acknowledge_wake_barge_in(Some(&host), &notice, Instant::now()));
        wait_file(
            &mut runtime,
            &host,
            &worker.data().join("lease-revoked"),
            "confirmation did not revoke wake-only",
        );
        idle_ticks(&mut runtime, &host, 6);
        assert_eq!(fs::read_to_string(worker.data().join("wake-granted")).unwrap(), "1");
        assert!(!worker.data().join("capture-received").exists());
        assert!(runtime.take_intents().is_empty());
        runtime.apply_flags(Some(&host), speaking(), Instant::now());
        wait_file_value(
            &mut runtime,
            &host,
            &worker.data().join("wake-granted"),
            "2",
            "clearing confirmation did not admit a fresh wake-only epoch",
        );
        idle_ticks(&mut runtime, &host, 6);
        assert!(!worker.data().join("capture-received").exists());
        assert!(runtime.take_intents().is_empty());
        runtime.stop(&host, WAKE_ID).unwrap();
        worker.assert_reaped();

        let (_temp, host, mut runtime, worker, notice) = wake_handoff_start("wake-handoff");
        assert!(runtime.acknowledge_wake_barge_in(Some(&host), &notice, Instant::now()));
        runtime.apply_flags(
            Some(&host),
            ConversationFlags { speaking: true, confirmation_pending: true },
            Instant::now(),
        );
        runtime.apply_flags(Some(&host), ConversationFlags::default(), Instant::now());
        idle_ticks(&mut runtime, &host, 8);
        assert!(!worker.data().join("capture-received").exists());
        assert!(runtime.take_intents().is_empty());
        assert!(!runtime.acknowledge_wake_barge_in(Some(&host), &notice, Instant::now()));
        runtime.stop(&host, WAKE_ID).unwrap();
        worker.assert_reaped();
    }

    #[test]
    fn wake_handoff_gate_disable_cancels_pending_capture() {
        let (_temp, host, mut runtime, worker, notice) = wake_handoff_start("wake-handoff");
        runtime.set_wake_barge_in(false);
        assert!(!runtime.acknowledge_wake_barge_in(Some(&host), &notice, Instant::now()));
        runtime.apply_flags(Some(&host), ConversationFlags::default(), Instant::now());
        idle_ticks(&mut runtime, &host, 8);
        assert!(!worker.data().join("capture-received").exists());
        assert!(runtime.take_intents().is_empty());
        assert_eq!(fs::read_to_string(worker.data().join("wake-emitted")).unwrap(), "1");
        runtime.stop(&host, WAKE_ID).unwrap();
        worker.assert_reaped();

        let (_temp, host, mut runtime, worker, notice) = wake_handoff_start("wake-handoff");
        assert!(runtime.acknowledge_wake_barge_in(Some(&host), &notice, Instant::now()));
        runtime.set_wake_barge_in(false);
        runtime.apply_flags(Some(&host), ConversationFlags::default(), Instant::now());
        idle_ticks(&mut runtime, &host, 8);
        assert!(!worker.data().join("capture-received").exists());
        assert!(runtime.take_intents().is_empty());
        assert!(!runtime.acknowledge_wake_barge_in(Some(&host), &notice, Instant::now()));
        runtime.stop(&host, WAKE_ID).unwrap();
        worker.assert_reaped();
    }

    #[test]
    fn wake_handoff_expires_before_capture() {
        let (_temp, host, mut runtime, worker, notice) = wake_handoff_start("wake-handoff");
        let expired = Instant::now()
            .checked_sub(
                crate::mod_host::process::broker::WAKE_HANDOFF_TIMEOUT
                    + Duration::from_secs(1),
            )
            .unwrap();
        assert!(runtime.acknowledge_wake_barge_in(Some(&host), &notice, expired));
        runtime.apply_flags(Some(&host), ConversationFlags::default(), Instant::now());
        wait_file_value(
            &mut runtime,
            &host,
            &worker.data().join("wake-granted"),
            "2",
            "ordinary normal epoch was not granted after expired handoff",
        );
        idle_ticks(&mut runtime, &host, 8);
        assert!(!worker.data().join("capture-received").exists());
        assert!(!worker.data().join("capture-count").exists());
        assert!(runtime.take_intents().is_empty());
        assert_eq!(fs::read_to_string(worker.data().join("wake-emitted")).unwrap(), "1");
        runtime.stop(&host, WAKE_ID).unwrap();
        worker.assert_reaped();
    }

    #[test]
    fn wake_handoff_duplicate_wake_notifications_yield_one_capture_and_intent() {
        let (_temp, host, mut runtime, worker, notice) = wake_handoff_start("wake-handoff-duplicate");
        assert_eq!((notice.lease, notice.ts_ms), (1, 1));
        assert_eq!(fs::read_to_string(worker.data().join("wake-emitted")).unwrap(), "2");
        idle_ticks(&mut runtime, &host, 4);
        assert!(runtime.take_wake_barge_in().is_none());
        assert!(runtime.pending_wake_barge_in().is_none());
        assert!(runtime.acknowledge_wake_barge_in(Some(&host), &notice, Instant::now()));
        runtime.apply_flags(Some(&host), ConversationFlags::default(), Instant::now());
        let intents = wait_intents(&mut runtime, &host, "duplicate wake prevented handoff capture");
        assert_eq!(intents.len(), 1);
        assert_eq!(intents[0].lease, 2);
        idle_ticks(&mut runtime, &host, 6);
        assert_eq!(fs::read_to_string(worker.data().join("capture-received")).unwrap(), "2");
        assert_eq!(fs::read_to_string(worker.data().join("capture-count")).unwrap(), "1");
        assert!(runtime.take_intents().is_empty());
        assert!(runtime.take_wake_barge_in().is_none());
        runtime.stop(&host, WAKE_ID).unwrap();
        worker.assert_reaped();
    }
}
