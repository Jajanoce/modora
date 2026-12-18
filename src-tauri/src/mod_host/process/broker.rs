use super::{
    facade::WAKE_BARGE_IN_MOD_ID, launcher::LaunchError, protocol::*, supervisor::Supervisor,
};
use std::{
    collections::{BTreeMap, BTreeSet},
    time::{Duration, Instant},
};

pub(super) const RELEASE_TIMEOUT: Duration = Duration::from_secs(1);

/// Bound on the trusted playback-stop handoff from an accepted wake notice to
/// one exact-epoch capture; expiry leaves ordinary arbitration to decide.
pub(in crate::mod_host) const WAKE_HANDOFF_TIMEOUT: Duration = Duration::from_secs(5);

/// The one v0 capture profile. Automatic arbitration and explicit user Start
/// both take their grant parameters from here, so the pair never drifts.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct CaptureProfile {
    pub(super) device: &'static str,
    pub(super) sample_rate: u32,
}

pub(super) const V0_CAPTURE: CaptureProfile = CaptureProfile {
    device: "default",
    sample_rate: 16_000,
};

#[derive(Clone, Copy, Debug, Default)]
pub(super) enum LeaseGate {
    #[default]
    None,
    Active(u64),
    Pending(u64),
    Resuming(u64),
    Acked(u64, Instant),
}

impl LeaseGate {
    pub(super) fn ack_time(self, epoch: u64) -> Option<Instant> {
        match self {
            Self::Acked(lease, at) if lease == epoch => Some(at),
            _ => None,
        }
    }
}

pub(super) fn filter_inbound(
    gate: &mut Gate,
    filter: LeaseGate,
    inbound: Decode<ModToHost>,
) -> Decision {
    let epoch = match (&inbound, filter) {
        (Decode::Known(ModToHost::LeaseReleased { .. }), LeaseGate::Pending(epoch)) => Some(epoch),
        (Decode::Known(message), LeaseGate::Active(epoch)) if intent_epoch(message).is_some() => {
            Some(epoch)
        }
        _ => None,
    };
    // Disallowed lease traffic has no matching epoch. The frozen gate still checks
    // capabilities first and owns the single consecutive-discard counter.
    gate.set_current_lease(epoch);
    gate.receive(inbound)
}

// The reader advances this filter in wire order, even when delivery is backpressured.
#[rustfmt::skip]
pub(super) fn observe_inbound(gate: &mut Gate, filter: &mut LeaseGate, inbound: Decode<ModToHost>, now: Instant) -> Decision {
    let decision = filter_inbound(gate, *filter, inbound);
    match (&decision, *filter) {
        (Decision::Accept(ModToHost::LeaseReleased { lease }), LeaseGate::Pending(_)) => *filter = LeaseGate::Acked(*lease, now),
        (Decision::Accept(ModToHost::Status { state: Status::Listening | Status::Capturing }), LeaseGate::Resuming(epoch)) => *filter = LeaseGate::Active(epoch),
        _ => {}
    }
    decision
}

fn intent_epoch(message: &ModToHost) -> Option<u64> {
    match message {
        ModToHost::WakeDetected { lease, .. }
        | ModToHost::ProposeTranscript { lease, .. }
        | ModToHost::RequestTurn { lease }
        | ModToHost::CancelOwnRequest { lease } => Some(*lease),
        _ => None,
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum AudioState {
    #[default]
    Idle,
    Listening,
    Capturing,
    TtsSuspended,
    Paused,
    Stopped,
}

/// One worker offered to automatic lease arbitration. The owner computes
/// `eligible` from its own gate: an authorized install, a supervisor that is
/// Ready or Active, and a worker that negotiated `audio.frames`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Candidate<'a> {
    pub(super) id: &'a str,
    pub(super) eligible: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Error {
    Busy,
    SafeMode,
    State,
    Capability,
    Protocol,
    Exhausted,
    Worker(LaunchError),
}
impl Error {
    pub(super) fn code(self) -> &'static str {
        match self {
            Self::Busy => "E_BUSY",
            Self::SafeMode => "E_SAFE_MODE",
            Self::State => "E_LEASE_STATE",
            Self::Capability => "E_CAPABILITY",
            Self::Protocol => "E_PROTOCOL",
            Self::Exhausted => "E_LEASE_EXHAUSTED",
            Self::Worker(cause) => cause.code(),
        }
    }
}
impl From<LaunchError> for Error {
    fn from(cause: LaunchError) -> Self {
        Self::Worker(cause)
    }
}

/// Closed, host-only diagnostics for failed captures. The broker counts these
/// internally: they never carry text or a payload and never become
/// `ProcessView::last_error` or a new event.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct CaptureDiagnostics {
    failures: u64,
    last: Option<Error>,
}

impl CaptureDiagnostics {
    pub(super) fn failures(&self) -> u64 {
        self.failures
    }

    pub(super) fn last(&self) -> Option<Error> {
        self.last
    }

    fn record(&mut self, error: Error) {
        self.failures = self.failures.saturating_add(1);
        self.last = Some(error);
    }
}

pub(super) trait Port {
    fn matches_id(&self, _: &str) -> bool {
        true
    }
    fn generation(&self) -> u64;
    fn available(&self) -> bool;
    fn audio(&self) -> bool;
    fn set_filter(&mut self, filter: LeaseGate);
    fn send(&mut self, message: HostToMod) -> Result<(), LaunchError>;
    fn kill(&mut self, now: Instant) -> Result<(), LaunchError>;
    fn reaped(&self, generation: u64) -> bool;
    fn observed_ack(&self, epoch: u64) -> Option<Instant>;
    fn revoke_written_at(&self) -> Option<Instant> {
        None
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Phase {
    Live,
    CaptureRequested,
    Pausing,
    Paused,
    Resuming,
    /// Experimental barge-in lease active only while TTS playback holds the
    /// microphone. It is a fresh epoch that accepts only one current-epoch
    /// `WakeDetected`; capture, transcript and turn authorization stay closed.
    WakeOnly,
    Releasing {
        reason: RevokeReason,
        deadline: Instant,
    },
}
#[derive(Clone)]
struct Lease {
    id: String,
    generation: u64,
    epoch: u64,
    device: String,
    rate: u32,
    phase: Phase,
    paused_before_revoke: bool,
    wake_notice_sent: bool,
    wake_notice_ts: Option<u64>,
    /// True for the restricted wake-only lease, including through its revoke.
    wake_only_lease: bool,
    /// The wake-only lease replaced a normal owner previously suspended by TTS.
    restore_normal: bool,
    /// Bounded trusted handoff deadline on the current wake cycle.
    handoff: Option<Instant>,
}
impl Lease {
    fn matches(&self, id: &str, port: &impl Port) -> bool {
        self.id == id && port.matches_id(id) && self.generation == port.generation()
    }
}
// The broker lives in the Send runtime owner; observers cross with it.
type Observer<'a> = Box<dyn FnMut(&str, AudioState) + Send + 'a>;

pub(super) struct Broker<'a> {
    safe_mode: bool,
    timeout: Duration,
    epoch: u64,
    owner: Option<Lease>,
    // Resuming entries retain only device/rate until the next grant; they hold no lease.
    paused_owners: BTreeMap<String, Lease>,
    voice_paused_after_reap: BTreeSet<String>,
    suspended: Option<(Lease, RevokeReason)>,
    /// Pending intent to grant the suspended owner a new epoch; permission is separate.
    deferred_resume: bool,
    /// Confirmation/legacy guard hard-blocks grants; playback is separate so the
    /// restricted wake-only phase can exist only while `speaking` holds the slot.
    guard_blocked: bool,
    /// Current voice state: no pending regrant runs while a playback is active.
    speaking: bool,
    /// Experimental admission gate. Default-off; only the future T3 host wiring
    /// may enable it, and even then only the exact approved wake mod is admitted.
    wake_barge_in: bool,
    states: BTreeMap<String, AudioState>,
    status: AudioState,
    capture_diagnostics: CaptureDiagnostics,
    observer: Option<Observer<'a>>,
}

impl<'a> Broker<'a> {
    pub(super) fn new(safe_mode: bool, timeout: Duration) -> Self {
        Self {
            safe_mode,
            timeout,
            epoch: 0,
            owner: None,
            paused_owners: BTreeMap::new(),
            voice_paused_after_reap: BTreeSet::new(),
            suspended: None,
            deferred_resume: false,
            guard_blocked: false,
            speaking: false,
            wake_barge_in: false,
            states: BTreeMap::new(),
            status: AudioState::Idle,
            capture_diagnostics: CaptureDiagnostics::default(),
            observer: None,
        }
    }

    pub(super) fn observe(&mut self, observer: impl FnMut(&str, AudioState) + Send + 'a) {
        self.observer = Some(Box::new(observer));
    }

    pub(super) fn state(&self, id: Option<&str>) -> AudioState {
        id.map_or(self.status, |id| {
            self.states.get(id).copied().unwrap_or_default()
        })
    }

    /// Experimental wake-only admission switch; default off.
    pub(super) fn set_wake_barge_in(&mut self, enabled: bool) {
        self.wake_barge_in = enabled;
        if !enabled {
            self.cancel_wake_handoff(WAKE_BARGE_IN_MOD_ID);
        }
    }

    /// The current restricted wake-only epoch for `id`, if one is active.
    pub(super) fn wake_only_epoch(&self, id: &str) -> Option<u64> {
        self.owner
            .as_ref()
            .filter(|lease| lease.id == id && lease.phase == Phase::WakeOnly)
            .map(|lease| lease.epoch)
    }

    /// An active production hold: TTS playback (`speaking`) or the confirmation
    /// guard. It belongs to the broker, not to a worker record: a confirmed reap
    /// frees the suspended lease but never admits a new owner while the host
    /// still holds the microphone. v0 has no separate Core STT hold signal.
    fn held(&self) -> bool {
        self.speaking || self.guard_blocked
    }

    /// The automatic acquisition target for one tick: the smallest eligible mod
    /// id, independent of the caller's iteration order. Safe mode, a held slot
    /// (a current or suspended owner, or a reap not yet confirmed), an active
    /// voice or confirmation hold and a user's pause all refuse. Nothing is
    /// preempted and a pause is never reverted.
    pub(super) fn arbitrate<'c>(&self, candidates: &[Candidate<'c>]) -> Option<&'c str> {
        if self.safe_mode || self.owner.is_some() || self.suspended.is_some() || self.held() {
            return None;
        }
        candidates
            .iter()
            .filter(|candidate| {
                candidate.eligible && self.state(Some(candidate.id)) != AudioState::Paused
            })
            .min_by_key(|candidate| candidate.id)
            .map(|candidate| candidate.id)
    }

    /// The live, releasing or suspended holder of the one microphone, whose
    /// launch identity the runtime re-validates against the committed registry
    /// before every regrant-capable entry.
    pub(super) fn owner_id(&self) -> Option<&str> {
        self.owner
            .as_ref()
            .map(|lease| lease.id.as_str())
            .or_else(|| {
                self.suspended
                    .as_ref()
                    .map(|(lease, _)| lease.id.as_str())
            })
    }

    pub(super) fn capture_diagnostics(&self) -> CaptureDiagnostics {
        self.capture_diagnostics
    }

    fn transition(&mut self, id: &str, state: AudioState) {
        if state != AudioState::Paused {
            self.voice_paused_after_reap.remove(id);
        }
        // Another owner's real stream state takes precedence over a per-mod update.
        if self.owner.as_ref().is_none_or(|owner| owner.id == id) {
            self.status = state;
        }
        if self.state(Some(id)) != state {
            self.states.insert(id.into(), state);
            if let Some(observer) = &mut self.observer {
                observer(id, state);
            }
        }
    }

    pub(super) fn acquire(
        &mut self,
        id: &str,
        worker: &mut impl Port,
        device: &str,
        rate: u32,
        now: Instant,
    ) -> Result<u64, Error> {
        if self.safe_mode {
            return Err(Error::SafeMode);
        }
        if self.owner.is_some() || self.suspended.is_some() || self.held() {
            return Err(Error::Busy);
        }
        if self.state(Some(id)) == AudioState::Paused {
            return Err(Error::State);
        }
        // A resumed record supplies parameters, not a reservation on the slot.
        if let Some(owner) = self.paused_owners.get(id) {
            if !owner.matches(id, worker) || owner.phase != Phase::Resuming {
                return Err(Error::State);
            }
            let (device, rate) = (owner.device.clone(), owner.rate);
            let epoch = self.grant(id, worker, &device, rate, now)?;
            self.paused_owners.remove(id);
            return Ok(epoch);
        }
        self.grant(id, worker, device, rate, now)
    }

    /// Explicit user Start with the one v0 capture profile.
    pub(super) fn acquire_v0(
        &mut self,
        id: &str,
        worker: &mut impl Port,
        now: Instant,
    ) -> Result<u64, Error> {
        self.acquire(id, worker, V0_CAPTURE.device, V0_CAPTURE.sample_rate, now)
    }

    fn grant(
        &mut self,
        id: &str,
        worker: &mut impl Port,
        device: &str,
        rate: u32,
        now: Instant,
    ) -> Result<u64, Error> {
        self.grant_with_phase(id, worker, device, rate, now, Phase::Live, false)
    }

    fn grant_with_phase(
        &mut self,
        id: &str,
        worker: &mut impl Port,
        device: &str,
        rate: u32,
        now: Instant,
        phase: Phase,
        restore_normal: bool,
    ) -> Result<u64, Error> {
        if !worker.matches_id(id) || !worker.available() {
            return Err(Error::State);
        }
        if !worker.audio() {
            return Err(Error::Capability);
        }
        let epoch = self.epoch.checked_add(1).ok_or(Error::Exhausted)?;
        let message = HostToMod::LeaseGranted {
            lease: epoch,
            device: device.into(),
            sample_rate: rate,
        };
        if !message.valid() {
            return Err(Error::Protocol);
        }
        self.epoch = epoch;
        self.owner = Some(Lease {
            id: id.into(),
            generation: worker.generation(),
            epoch,
            device: device.into(),
            rate,
            phase,
            paused_before_revoke: false,
            wake_notice_sent: false,
            wake_notice_ts: None,
            wake_only_lease: phase == Phase::WakeOnly,
            restore_normal: phase == Phase::WakeOnly && restore_normal,
            handoff: None,
        });
        // WakeOnly stays projected as TTS-suspended: no general listening/capture
        // state is exposed while playback holds the microphone.
        let state = if phase == Phase::WakeOnly {
            AudioState::TtsSuspended
        } else {
            AudioState::Idle
        };
        self.transition(id, state);
        worker.set_filter(LeaseGate::Active(epoch));
        if let Err(cause) = worker.send(message) {
            // A partial grant has uncertain delivery. Reserve the slot until reap.
            self.owner.as_mut().unwrap().phase = Phase::Releasing {
                reason: RevokeReason::Shutdown,
                deadline: now,
            };
            worker.set_filter(LeaseGate::None);
            return Err(cause.into());
        }
        Ok(epoch)
    }

    /// Experimental wake-only admission during playback. Confirmation is a hard
    /// block, unrelated owners/suspensions are never preempted, and every grant
    /// is a fresh epoch in `Phase::WakeOnly`; the normal capture path stays shut.
    pub(super) fn admit_wake_only(
        &mut self,
        id: &str,
        worker: &mut impl Port,
        now: Instant,
    ) -> Result<bool, Error> {
        if !self.wake_barge_in
            || self.safe_mode
            || id != WAKE_BARGE_IN_MOD_ID
            || !self.speaking
            || self.guard_blocked
            || self.owner.is_some()
        {
            return Ok(false);
        }
        if self.state(Some(id)) == AudioState::Paused || self.paused_owners.contains_key(id) {
            return Ok(false);
        }
        // An accepted wake handoff waiting while playback still holds the slot
        // is not replaced by a fresh wake-only epoch; it belongs to this same
        // playback and resumes through the normal-lease restoration once the
        // trusted stop report lands.
        if self
            .suspended
            .as_ref()
            .is_some_and(|(lease, _)| lease.id == id && lease.handoff.is_some())
        {
            return Ok(false);
        }
        if let Some((suspended, reason)) = &self.suspended {
            if suspended.id != id
                || *reason != RevokeReason::Tts
                || !suspended.matches(id, worker)
                || suspended.paused_before_revoke
                || worker.reaped(suspended.generation)
                || !worker.available()
                || !worker.audio()
            {
                return Ok(false);
            }
            let restore_normal = if suspended.wake_only_lease {
                suspended.restore_normal
            } else {
                true
            };
            let (device, rate) = (suspended.device.clone(), suspended.rate);
            let result = self.grant_with_phase(
                id,
                worker,
                &device,
                rate,
                now,
                Phase::WakeOnly,
                restore_normal,
            );
            if result.is_ok() || self.owner.is_some() {
                self.suspended = None;
                self.deferred_resume = false;
            }
            return result.map(|_| true);
        }
        self.grant_with_phase(
            id,
            worker,
            V0_CAPTURE.device,
            V0_CAPTURE.sample_rate,
            now,
            Phase::WakeOnly,
            false,
        )
        .map(|_| true)
    }

    /// T4 trusted seam: accepts an explicit playback-stop acknowledgement for
    /// the exact current wake-only epoch's accepted first detection. It starts
    /// the real TTS revoke barrier and bounds the pending handoff; a missing,
    /// wrong, duplicate or stale acknowledgement never opens a normal grant.
    pub(super) fn acknowledge_wake_handoff(
        &mut self,
        id: &str,
        worker: &mut impl Port,
        wake_lease: u64,
        ts_ms: u64,
        now: Instant,
    ) -> Result<bool, Error> {
        if !self.wake_barge_in
            || self.safe_mode
            || id != WAKE_BARGE_IN_MOD_ID
            || self.guard_blocked
        {
            return Ok(false);
        }
        let phase = {
            let Some(lease) = self.owner.as_ref().filter(|lease| lease.matches(id, worker))
            else {
                return Ok(false);
            };
            if lease.epoch != wake_lease
                || lease.wake_notice_ts != Some(ts_ms)
                || !lease.wake_notice_sent
                || !lease.wake_only_lease
                || lease.handoff.is_some()
            {
                return Ok(false);
            }
            lease.phase
        };
        let deadline = now
            .checked_add(WAKE_HANDOFF_TIMEOUT)
            .ok_or(Error::Protocol)?;
        match phase {
            Phase::WakeOnly => {
                self.revoke(id, worker, RevokeReason::Tts, now)?;
                if let Some(owner) = self
                    .owner
                    .as_mut()
                    .filter(|lease| lease.id == id && lease.epoch == wake_lease)
                {
                    owner.handoff = Some(deadline);
                }
                self.deferred_resume = true;
                Ok(true)
            }
            Phase::Releasing {
                reason: RevokeReason::Tts,
                ..
            } => {
                if let Some(owner) = self
                    .owner
                    .as_mut()
                    .filter(|lease| lease.id == id && lease.epoch == wake_lease)
                {
                    owner.handoff = Some(deadline);
                }
                self.deferred_resume = true;
                Ok(true)
            }
            _ => Ok(false),
        }
    }

    /// The exact fresh normal epoch ready for the one handoff capture, only
    /// after playback stopped, confirmation cleared, gate enabled and the
    /// worker confirmed Listening under host authorization.
    pub(super) fn handoff_capture_epoch(
        &mut self,
        id: &str,
        worker: &mut impl Port,
        now: Instant,
    ) -> Option<u64> {
        self.expire_handoffs(now);
        if self.safe_mode || !self.wake_barge_in || self.guard_blocked || self.speaking {
            return None;
        }
        let lease = self
            .owner
            .as_ref()
            .filter(|lease| lease.matches(id, worker))?;
        if lease.id != id
            || lease.wake_only_lease
            || lease.phase != Phase::Live
            || lease.handoff.is_none()
            || self.state(Some(id)) != AudioState::Listening
        {
            return None;
        }
        Some(lease.epoch)
    }

    /// Sends the single handoff `Capture` on the exact fresh normal epoch and
    /// clears the pending state even on a write failure, preserving one-shot.
    pub(super) fn capture_handoff(
        &mut self,
        id: &str,
        worker: &mut impl Port,
        now: Instant,
    ) -> Result<Option<u64>, Error> {
        let Some(epoch) = self.handoff_capture_epoch(id, worker, now) else {
            return Ok(None);
        };
        let result = self.request_capture(id, worker);
        if let Some(owner) = self
            .owner
            .as_mut()
            .filter(|lease| lease.id == id && lease.epoch == epoch)
        {
            owner.handoff = None;
        }
        match result {
            Ok(()) => Ok(Some(epoch)),
            Err(error) => {
                self.capture_diagnostics.record(error);
                Err(error)
            }
        }
    }

    /// True only for the exact restricted wake-only owner, its single accepted
    /// wake notice and a current worker generation.
    pub(super) fn wake_stop_notice_current(
        &self,
        id: &str,
        worker: &impl Port,
        wake_lease: u64,
        ts_ms: u64,
    ) -> bool {
        self.owner.as_ref().is_some_and(|lease| {
            lease.id == id
                && lease.matches(id, worker)
                && lease.epoch == wake_lease
                && lease.wake_only_lease
                && lease.phase == Phase::WakeOnly
                && lease.wake_notice_sent
                && lease.wake_notice_ts == Some(ts_ms)
        })
    }

    /// Whether the current owner or suspended lease still carries a bounded
    /// wake handoff.
    pub(super) fn wake_handoff_pending(&self, id: &str) -> bool {
        self.owner
            .as_ref()
            .is_some_and(|lease| lease.id == id && lease.handoff.is_some())
            || self
                .suspended
                .as_ref()
                .is_some_and(|(lease, _)| lease.id == id && lease.handoff.is_some())
    }

    /// A new playback or conflicting owner invalidates the whole wake cycle:
    /// the pending handoff is dropped and an active restricted epoch crosses
    /// the normal TTS revoke barrier so the new playback can get a fresh one.
    /// A revoke already in flight is not written again.
    pub(super) fn invalidate_wake_cycle(
        &mut self,
        id: &str,
        worker: &mut impl Port,
        now: Instant,
    ) -> Result<bool, Error> {
        self.cancel_wake_handoff(id);
        let active_wake_only = self.owner.as_ref().is_some_and(|lease| {
            lease.id == id
                && lease.matches(id, worker)
                && lease.wake_only_lease
                && lease.phase == Phase::WakeOnly
        });
        if !active_wake_only {
            return Ok(false);
        }
        self.revoke(id, worker, RevokeReason::Tts, now)?;
        Ok(true)
    }

    /// Explicit invalidation (guard, gate disable, stop or failed handoff).
    pub(super) fn cancel_wake_handoff(&mut self, id: &str) {
        let mut cleared = false;
        let mut restore = false;
        let mut drop_suspended = false;
        if let Some(owner) = self.owner.as_mut().filter(|lease| lease.id == id) {
            if owner.handoff.take().is_some() {
                cleared = true;
                restore = restore || owner.restore_normal;
            }
        }
        if let Some((lease, _)) = self.suspended.as_mut().filter(|(lease, _)| lease.id == id) {
            if lease.handoff.take().is_some() {
                cleared = true;
                restore = restore || lease.restore_normal;
                if lease.wake_only_lease && !lease.restore_normal {
                    drop_suspended = true;
                }
            }
        }
        if drop_suspended {
            self.suspended = None;
        }
        if cleared {
            self.deferred_resume = restore && !drop_suspended;
        }
    }

    fn expire_handoffs(&mut self, now: Instant) {
        let mut cleared = false;
        let mut restore = false;
        let mut drop_suspended = false;
        if let Some(owner) = self.owner.as_mut() {
            if owner.handoff.is_some_and(|deadline| now >= deadline) {
                owner.handoff = None;
                cleared = true;
                restore = restore || owner.restore_normal;
            }
        }
        if let Some((lease, _)) = self.suspended.as_mut() {
            if lease.handoff.is_some_and(|deadline| now >= deadline) {
                lease.handoff = None;
                cleared = true;
                restore = restore || lease.restore_normal;
                if lease.wake_only_lease && !lease.restore_normal {
                    drop_suspended = true;
                }
            }
        }
        if drop_suspended {
            self.suspended = None;
        }
        if cleared {
            self.deferred_resume = restore && !drop_suspended;
        }
    }

    fn owned(&mut self, id: &str, worker: &impl Port) -> Result<&mut Lease, Error> {
        self.owner
            .as_mut()
            .filter(|lease| lease.matches(id, worker))
            .ok_or(Error::State)
    }

    pub(super) fn revoke(
        &mut self,
        id: &str,
        worker: &mut impl Port,
        reason: RevokeReason,
        now: Instant,
    ) -> Result<(), Error> {
        let timeout = self.timeout;
        let lease = self.owned(id, worker)?;
        if matches!(lease.phase, Phase::Releasing { .. }) {
            return Err(Error::Busy);
        }
        lease.paused_before_revoke = matches!(lease.phase, Phase::Pausing | Phase::Paused);
        // Uncertain/failed writes retain the slot and expire immediately.
        lease.phase = Phase::Releasing {
            reason,
            deadline: now,
        };
        worker.send(HostToMod::LeaseRevoked {
            lease: lease.epoch,
            reason,
        })?;
        let sent = worker.revoke_written_at().unwrap_or(now);
        let deadline = sent.checked_add(timeout).ok_or(Error::Protocol)?;
        lease.phase = Phase::Releasing { reason, deadline };
        Ok(())
    }

    /// A cancellation or a guard invalidated an in-flight capture: rotate the
    /// epoch with `RevokeReason::Stt` so a late transcript of the old epoch can
    /// never be admitted. The old owner stays exclusive until the matching ack
    /// or a confirmed reap, and the deferred resume then grants a NEW epoch.
    pub(super) fn invalidate_capture(
        &mut self,
        id: &str,
        worker: &mut impl Port,
        lease: u64,
        now: Instant,
    ) -> Result<bool, Error> {
        // The broker drains a batch before the facade reacts to its wake.
        // A cancel in that batch may still see a live lease instead of a capture.
        let in_flight = self
            .owner
            .as_ref()
            .filter(|owner| owner.epoch == lease && owner.matches(id, worker))
            .is_some_and(|owner| matches!(owner.phase, Phase::Live | Phase::CaptureRequested));
        if !in_flight {
            return Ok(false);
        }
        let revoke = self.revoke(id, worker, RevokeReason::Stt, now);
        // revoke fences this matched owner before writing. Even on failure,
        // confirmed reap must release the slot rather than suspend it forever.
        self.deferred_resume = true;
        revoke?;
        Ok(true)
    }

    /// Sets whether a pending deferred regrant may actually run. This is
    /// permission only: the pending intent is retained for the clear.
    pub(super) fn hold_resume(&mut self, blocked: bool) {
        self.guard_blocked = blocked;
        if blocked {
            self.cancel_wake_handoff(WAKE_BARGE_IN_MOD_ID);
        }
    }

    pub(super) fn sync_tts(
        &mut self,
        id: &str,
        worker: &mut impl Port,
        speaking: bool,
        now: Instant,
    ) -> Result<(), Error> {
        // One voice state: a second playback never writes another revoke, and a
        // pending regrant never runs while it is active.
        self.speaking = speaking;
        let wake_phase = self
            .owner
            .as_ref()
            .filter(|lease| lease.matches(id, worker) && lease.wake_only_lease)
            .map(|lease| lease.phase);
        if wake_phase == Some(Phase::WakeOnly) {
            // Leaving playback, opening the confirmation hard block or disabling
            // the experimental gate ends the restricted epoch through the one
            // revoke barrier. Only a prior normal owner is restored on a plain
            // stop; an initially empty slot leaves ordinary arbitration to decide.
            if !speaking || self.guard_blocked || !self.wake_barge_in {
                let restore = self
                    .owner
                    .as_ref()
                    .is_some_and(|lease| lease.restore_normal);
                let result = self.revoke(id, worker, RevokeReason::Tts, now);
                self.deferred_resume = restore;
                result?;
            }
            return Ok(());
        }
        if speaking {
            let owner = self
                .owner
                .as_ref()
                .filter(|lease| lease.matches(id, worker));
            if owner.is_some_and(|lease| matches!(lease.phase, Phase::Releasing { .. })) {
                return Ok(());
            }
            if let Some(lease) = owner {
                if lease.handoff.is_some() && !lease.wake_only_lease {
                    // A new playback before the handoff capture cancels it.
                    self.cancel_wake_handoff(id);
                }
                return self.revoke(id, worker, RevokeReason::Tts, now);
            }
            return Ok(());
        }
        let releasing = self
            .owner
            .as_ref()
            .filter(|lease| lease.matches(id, worker))
            .is_some_and(|lease| {
                matches!(
                    lease.phase,
                    Phase::Releasing {
                        reason: RevokeReason::Tts,
                        ..
                    }
                )
            });
        let suspended = self
            .suspended
            .as_ref()
            .is_some_and(|(lease, reason)| lease.id == id && *reason == RevokeReason::Tts);
        if releasing || suspended {
            match self.resume_after(id, worker, RevokeReason::Tts, now) {
                Ok(_) | Err(Error::State) => {}
                Err(error) => return Err(error),
            }
        }
        Ok(())
    }

    /// A user's pause. A live owned lease gets one Pause command; a lease that
    /// is already being revoked for voice/STT records the pause on that lease.
    /// Without a lease the choice is recorded so arbitration never grants until
    /// the user resumes explicitly.
    pub(super) fn pause(&mut self, id: &str, worker: &mut impl Port) -> Result<(), Error> {
        if self
            .owner
            .as_ref()
            .is_some_and(|lease| lease.matches(id, worker) && lease.handoff.is_some())
        {
            self.cancel_wake_handoff(id);
        }
        // A pause accepted while a voice/STT revoke is in flight belongs to the
        // user, not to the suspension: retain it across the clear.
        if let Some(owner) = self.owner.as_mut().filter(|lease| lease.matches(id, worker)) {
            if matches!(
                owner.phase,
                Phase::Releasing {
                    reason: RevokeReason::Tts | RevokeReason::Stt,
                    ..
                }
            ) {
                owner.paused_before_revoke = true;
                return Ok(());
            }
        } else if let Some((lease, reason)) = self.suspended.as_mut() {
            if lease.id == id && matches!(reason, RevokeReason::Tts | RevokeReason::Stt) {
                lease.paused_before_revoke = true;
                self.transition(id, AudioState::Paused);
                return Ok(());
            }
        }
        // Another worker's lease is never touched by this mod's local pause.
        if self.owner.as_ref().is_some_and(|lease| !lease.matches(id, worker)) {
            if self.state(Some(id)) != AudioState::Paused {
                self.transition(id, AudioState::Paused);
            }
            return Ok(());
        }
        if self.owner.is_none() {
            if self.state(Some(id)) != AudioState::Paused {
                self.transition(id, AudioState::Paused);
            }
            return Ok(());
        }
        let lease = self.owned(id, worker)?;
        match lease.phase {
            Phase::Pausing | Phase::Paused => return Ok(()),
            Phase::Live | Phase::CaptureRequested => {}
            _ => return Err(Error::State),
        }
        lease.phase = Phase::Pausing;
        worker.set_filter(LeaseGate::None);
        worker.send(HostToMod::Pause {})?;
        Ok(())
    }

    pub(super) fn resume(&mut self, id: &str, worker: &mut impl Port) -> Result<(), Error> {
        if self.owner.is_none()
            && self.suspended.is_none()
            && !self.paused_owners.contains_key(id)
            && self.state(Some(id)) != AudioState::Paused
        {
            // Nothing was paused for this mod: a repeated resume is a no-op.
            return Ok(());
        }
        if self.suspended.as_ref().is_some_and(|(lease, _)| lease.id == id) {
            // The voice/guard suspension still holds this microphone.
            return Err(Error::State);
        }
        if self.owner.as_ref().is_some_and(|lease| !lease.matches(id, worker)) {
            // Another worker owns the microphone; only this mod's pause clears.
            if self.state(Some(id)) == AudioState::Paused {
                self.transition(id, AudioState::Idle);
            }
            return Ok(());
        }
        if let Some(owner) = self.paused_owners.get_mut(id) {
            if self.owner.is_some()
                || !owner.matches(id, worker)
                || !worker.available()
                || owner.phase != Phase::Paused
            {
                return Err(Error::State);
            }
            worker.send(HostToMod::Resume {})?;
            owner.phase = Phase::Resuming;
            self.transition(id, AudioState::Idle);
            return Ok(());
        }
        if self.owner.is_none()
            && self.state(Some(id)) == AudioState::Paused
            && worker.matches_id(id)
            && (!self.voice_paused_after_reap.contains(id)
                || (worker.available() && !worker.reaped(worker.generation())))
        {
            // An ordinary user revoke needs only a local preference clear.
            self.transition(id, AudioState::Idle);
            return Ok(());
        }
        let lease = self.owned(id, worker)?;
        if lease.phase == Phase::Pausing {
            // The Pause is written but the microphone has not confirmed it yet.
            // The explicit intent replaces it before it lands: no revoke happened,
            // so the same epoch continues and nothing is regranted. The view keeps
            // its current state; only `Resuming` filters the stale Pause ack.
            if !worker.available() {
                return Err(Error::State);
            }
            let epoch = lease.epoch;
            worker.set_filter(LeaseGate::Resuming(epoch));
            if let Err(cause) = worker.send(HostToMod::Resume {}) {
                worker.set_filter(LeaseGate::None);
                return Err(cause.into());
            }
            lease.phase = Phase::Resuming;
            return Ok(());
        }
        if lease.phase != Phase::Paused || !worker.available() {
            return Err(Error::State);
        }
        worker.set_filter(LeaseGate::Resuming(lease.epoch));
        if let Err(cause) = worker.send(HostToMod::Resume {}) {
            worker.set_filter(LeaseGate::None);
            return Err(cause.into());
        }
        lease.phase = Phase::Resuming;
        self.transition(id, AudioState::Idle);
        Ok(())
    }

    pub(super) fn resume_after(
        &mut self,
        id: &str,
        worker: &mut impl Port,
        reason: RevokeReason,
        now: Instant,
    ) -> Result<Option<u64>, Error> {
        if let Ok(lease) = self.owned(id, worker) {
            if matches!(reason, RevokeReason::Tts | RevokeReason::Stt)
                && matches!(lease.phase, Phase::Releasing { reason: pending, .. } if pending == reason)
            {
                self.deferred_resume = true;
                return Ok(None); // Accepted without granting a new epoch; retain the slot.
            }
            return Err(Error::State);
        }
        if self.safe_mode || self.owner.is_some() {
            return Err(Error::State);
        }
        let Some((lease, expected)) = &self.suspended else {
            return Err(Error::State);
        };
        if lease.id != id || !worker.matches_id(id) || *expected != reason {
            return Err(Error::State);
        }
        if worker.reaped(lease.generation) {
            let was_paused = lease.paused_before_revoke;
            self.suspended = None;
            self.deferred_resume = false;
            self.paused_owners.remove(id);
            self.report_reaped(id, was_paused);
            return if was_paused {
                Err(Error::State)
            } else {
                Ok(None)
            };
        }
        if lease.generation != worker.generation() || !worker.available() {
            return Err(Error::State);
        }
        if !worker.audio() {
            return Err(Error::Capability);
        }
        if self
            .suspended
            .as_ref()
            .is_some_and(|(lease, _)| lease.paused_before_revoke)
        {
            self.suspended = None;
            self.deferred_resume = false;
            self.transition(id, AudioState::Paused);
            return Err(Error::State);
        }
        if self.held() {
            // Keep the intent and the suspended lease; only permission is missing.
            self.deferred_resume = true;
            return Ok(None);
        }
        let (lease, _) = self.suspended.take().unwrap();
        let handoff = lease.handoff;
        let allow_handoff =
            handoff.is_some() && self.wake_barge_in && !self.guard_blocked && !self.safe_mode;
        if lease.wake_only_lease && !lease.restore_normal && !allow_handoff {
            // An initially empty wake-only slot ended without a valid handoff:
            // drop the record and let ordinary arbitration decide any normal lease.
            self.deferred_resume = false;
            return Ok(None);
        }
        self.deferred_resume = false;
        let epoch = self.grant(id, worker, &lease.device, lease.rate, now)?;
        if allow_handoff {
            if let Some(owner) = self.owner.as_mut() {
                owner.handoff = handoff;
            }
        }
        Ok(Some(epoch))
    }

    pub(super) fn capture(&mut self, id: &str, worker: &mut impl Port) -> Result<(), Error> {
        let result = self.request_capture(id, worker);
        if let Err(error) = result {
            self.capture_diagnostics.record(error);
        }
        result
    }

    fn request_capture(&mut self, id: &str, worker: &mut impl Port) -> Result<(), Error> {
        if !worker.available() || self.state(Some(id)) != AudioState::Listening {
            return Err(Error::State);
        }
        let lease = self.owned(id, worker)?;
        if lease.phase != Phase::Live {
            return Err(Error::State);
        }
        worker.send(HostToMod::Capture {})?;
        lease.phase = Phase::CaptureRequested;
        Ok(())
    }

    // Internal wire-state step; drive settles any deferred regrant in the same tick.
    fn event(
        &mut self,
        id: &str,
        worker: &mut impl Port,
        event: ModToHost,
        now: Instant,
    ) -> Option<ModToHost> {
        if let ModToHost::CancelOwnRequest { lease } = event {
            let in_flight = self.owner.as_ref().is_some_and(|owner| {
                owner.epoch == lease
                    && owner.matches(id, worker)
                    && matches!(owner.phase, Phase::Live | Phase::CaptureRequested)
            });
            if in_flight {
                // Rotate before the rest of this drained batch is considered. A
                // failed revoke write still leaves the owner releasing, so the
                // batch stays stale; poll then expires or reaps it.
                let _ = self.invalidate_capture(id, worker, lease, now);
                return Some(event);
            }
        }
        let lease = self.owned(id, worker).ok()?;
        if let Phase::Releasing { reason, deadline } = lease.phase {
            let received = worker.observed_ack(lease.epoch).unwrap_or(now);
            if received < deadline
                && matches!(event, ModToHost::LeaseReleased { lease: epoch } if epoch == lease.epoch)
            {
                worker.set_filter(LeaseGate::None);
                self.release(id, reason, false);
            }
            return None;
        }
        if lease.phase == Phase::WakeOnly {
            // The restricted phase forwards exactly one current-epoch wake event.
            // Every transcript, turn, cancel, status and stale epoch is dropped.
            if let ModToHost::WakeDetected { lease: epoch, ts_ms, .. } = &event {
                if *epoch == lease.epoch && !lease.wake_notice_sent {
                    lease.wake_notice_sent = true;
                    lease.wake_notice_ts = Some(*ts_ms);
                    return Some(event);
                }
            }
            return None;
        }
        if let ModToHost::Status { state } = event {
            let state = match state {
                // A worker's `paused` confirms only a pause the host requested;
                // an unsolicited one (the worker's handshake status) must not end
                // a live lease or clear its filter.
                Status::Paused if matches!(lease.phase, Phase::Pausing | Phase::Paused) => {
                    lease.phase = Phase::Paused;
                    worker.set_filter(LeaseGate::None);
                    AudioState::Paused
                }
                Status::Stopped if lease.phase != Phase::Resuming => {
                    lease.phase = Phase::Paused;
                    worker.set_filter(LeaseGate::None);
                    AudioState::Stopped
                }
                Status::Listening | Status::Capturing
                    if matches!(lease.phase, Phase::Live | Phase::Resuming)
                        || (state == Status::Capturing
                            && lease.phase == Phase::CaptureRequested) =>
                {
                    lease.phase = Phase::Live;
                    worker.set_filter(LeaseGate::Active(lease.epoch));
                    if state == Status::Listening {
                        AudioState::Listening
                    } else {
                        AudioState::Capturing
                    }
                }
                _ => return None,
            };
            self.transition(id, state);
        } else if matches!(lease.phase, Phase::Live | Phase::CaptureRequested)
            && intent_epoch(&event) == Some(lease.epoch)
        {
            if matches!(event, ModToHost::ProposeTranscript { .. })
                && lease.phase == Phase::CaptureRequested
            {
                lease.phase = Phase::Live;
            }
            return Some(event);
        }
        None
    }

    fn report_reaped(&mut self, id: &str, user_paused: bool) {
        // Only a voice-interrupted pause needs a new live generation to resume.
        if user_paused {
            self.voice_paused_after_reap.insert(id.into());
        }
        self.transition(
            id,
            if user_paused {
                AudioState::Paused
            } else {
                AudioState::Stopped
            },
        );
    }

    fn release(&mut self, id: &str, reason: RevokeReason, reaped: bool) {
        let lease = self.owner.take().expect("only the owner can be released");
        self.paused_owners.remove(id);
        let voice_revoke = matches!(reason, RevokeReason::Tts | RevokeReason::Stt);
        let user_paused = voice_revoke && lease.paused_before_revoke;
        let suspend = if lease.wake_only_lease {
            voice_revoke && !reaped && (lease.restore_normal || lease.handoff.is_some())
        } else {
            voice_revoke && !(reaped && self.deferred_resume)
        };
        if suspend {
            if !reaped && user_paused {
                let mut paused = lease.clone();
                // Revocation ended the active epoch, not the user's pause.
                paused.phase = Phase::Paused;
                self.paused_owners.insert(id.into(), paused);
            }
            let wake_handoff = lease.wake_only_lease;
            self.suspended = Some((lease, reason));
            if wake_handoff {
                self.deferred_resume = true;
            }
        } else {
            self.deferred_resume = false;
        }
        if reaped {
            self.report_reaped(id, user_paused);
        } else {
            self.transition(
                id,
                match reason {
                    RevokeReason::Tts => AudioState::TtsSuspended,
                    RevokeReason::Stt => AudioState::Idle,
                    RevokeReason::User => AudioState::Paused,
                    RevokeReason::Shutdown => AudioState::Stopped,
                },
            );
        }
    }

    pub(super) fn poll(
        &mut self,
        id: &str,
        worker: &mut impl Port,
        now: Instant,
    ) -> Result<(), Error> {
        self.expire_handoffs(now);
        if let Some(paused) = self
            .paused_owners
            .get(id)
            .filter(|lease| worker.matches_id(id) && worker.reaped(lease.generation))
        {
            let user_paused = paused.phase == Phase::Paused;
            self.paused_owners.remove(id);
            if self
                .suspended
                .as_ref()
                .is_some_and(|(lease, _)| lease.id == id)
            {
                self.suspended = None;
                self.deferred_resume = false;
            }
            self.report_reaped(id, user_paused);
        }
        // A confirmed reap frees a suspended slot even while a guard blocks the
        // actual regrant; the intent is dropped because no live owner remains.
        let suspended_reaped = self.suspended.as_ref().is_some_and(|(lease, _)| {
            lease.id == id && worker.matches_id(id) && worker.reaped(lease.generation)
        });
        if suspended_reaped {
            let (lease, _) = self.suspended.take().unwrap();
            self.deferred_resume = false;
            self.paused_owners.remove(id);
            self.report_reaped(id, lease.paused_before_revoke);
        }
        if self.deferred_resume {
            if let Some((lease, reason)) = &self.suspended {
                if lease.id == id && worker.matches_id(id) {
                    if let Err(error @ Error::Worker(_)) =
                        self.resume_after(id, worker, *reason, now)
                    {
                        return Err(error);
                    }
                }
            }
        }
        let Some(lease) = self
            .owner
            .as_ref()
            .filter(|lease| lease.id == id && worker.matches_id(id))
        else {
            return Ok(());
        };
        let gen = lease.generation;
        let reason = if let Phase::Releasing { reason, deadline } = lease.phase {
            if worker
                .observed_ack(lease.epoch)
                .is_some_and(|at| at < deadline)
            {
                worker.set_filter(LeaseGate::None);
                self.release(id, reason, false);
                return self.poll(id, worker, now);
            }
            if now >= deadline && worker.generation() == gen && !worker.reaped(gen) {
                worker.kill(now)?;
            }
            reason
        } else {
            RevokeReason::Shutdown
        };
        if worker.reaped(gen) {
            self.release(id, reason, true);
        }
        Ok(())
    }

    pub(super) fn drive(
        &mut self,
        worker: &mut Supervisor<'_>,
        now: Instant,
    ) -> Result<Vec<ModToHost>, Error> {
        let id = worker.broker_id().to_owned();
        self.expire_handoffs(now);
        let mut events = Vec::new();
        let tick = worker.tick_with(now, |event| events.push(event));
        // Deliver in wire order before resuming or applying expiry. The receipt record
        // also covers an ack not yet delivered by the bounded event queue.
        let intents = self.deliver_batch(&id, worker, events, now);
        self.poll(&id, worker, now)?;
        tick.map_err(|error| Error::Worker(error.worker_cause()))?;
        Ok(intents)
    }

    /// Deliver one already-drained wire batch in order. Every decision that a
    /// batch makes for an epoch is visible to the rest of that same batch.
    fn deliver_batch(
        &mut self,
        id: &str,
        worker: &mut impl Port,
        events: Vec<ModToHost>,
        now: Instant,
    ) -> Vec<ModToHost> {
        events
            .into_iter()
            .filter_map(|event| self.event(id, worker, event, now))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct Worker {
        generation: u64,
        available: bool,
        audio: bool,
        reaped: bool,
        reaped_generation: Option<u64>,
        killed: usize,
        messages: Vec<HostToMod>,
        during_revoke: Option<fn(&mut LeaseGate, Instant)>,
        receipt_time: Option<Instant>,
        fail_revoke: bool,
        filter: LeaseGate,
    }
    #[rustfmt::skip]
    impl Worker {
        fn ready() -> Self { Self { generation: 1, available: true, audio: true, ..Self::default() } }
    }
    #[rustfmt::skip]
    impl Port for Worker {
        fn generation(&self) -> u64 { self.generation }
        fn available(&self) -> bool { self.available }
        fn audio(&self) -> bool { self.audio }
        fn set_filter(&mut self, filter: LeaseGate) { self.filter = filter; }
        fn send(&mut self, msg: HostToMod) -> Result<(), LaunchError> {
            if self.fail_revoke && matches!(msg, HostToMod::LeaseRevoked { .. }) {
                return Err(LaunchError::Closed);
            }
            if let HostToMod::LeaseRevoked { lease, .. } = msg {
                self.filter = LeaseGate::None;
                if let Some(reader) = self.during_revoke.take() { reader(&mut self.filter, self.receipt_time.unwrap()); }
                self.filter = LeaseGate::Pending(lease);
            }
            self.messages.push(msg); Ok(())
        }
        fn observed_ack(&self, epoch: u64) -> Option<Instant> { self.filter.ack_time(epoch) }
        fn kill(&mut self, _: Instant) -> Result<(), LaunchError> {
            self.killed += 1;
            if !self.reaped {
                return Err(LaunchError::Cleanup);
            }
            self.available = false;
            Ok(())
        }
        fn reaped(&self, generation: u64) -> bool {
            (self.reaped && self.generation == generation)
                || self.reaped_generation == Some(generation)
        }
    }

    fn new() -> Broker<'static> {
        Broker::new(false, RELEASE_TIMEOUT)
    }
    fn acquire(b: &mut Broker<'_>, id: &str, worker: &mut Worker) -> Result<u64, Error> {
        b.acquire(id, worker, "default", 16_000, Instant::now())
    }
    #[rustfmt::skip]
    fn listening() -> ModToHost { status(Status::Listening) }
    #[rustfmt::skip]
    fn status(state: Status) -> ModToHost { ModToHost::Status { state } }
    #[rustfmt::skip]
    fn released(lease: u64) -> ModToHost { ModToHost::LeaseReleased { lease } }
    #[rustfmt::skip]
    fn turn(lease: u64) -> ModToHost { ModToHost::RequestTurn { lease } }
    #[rustfmt::skip]
    fn wake(lease: u64, ts_ms: u64) -> ModToHost { ModToHost::WakeDetected { lease, engine: "fixture".into(), score: 0.5, ts_ms } }
    #[rustfmt::skip]
    fn transcript(lease: u64) -> ModToHost { ModToHost::ProposeTranscript { lease, text: "late".into(), confidence: 0.5 } }
    #[rustfmt::skip]
    fn cancel(lease: u64) -> ModToHost { ModToHost::CancelOwnRequest { lease } }
    fn granted(w: &Worker) -> usize {
        w.messages
            .iter()
            .filter(|message| matches!(message, HostToMod::LeaseGranted { .. }))
            .count()
    }

    #[test]
    fn leases_are_exclusive_and_epoch_is_global() {
        let (mut b, mut a, mut other) = (new(), Worker::ready(), Worker::ready());
        let now = Instant::now();
        assert_eq!(acquire(&mut b, "a", &mut a), Ok(1));
        assert_eq!(
            a.messages,
            [HostToMod::LeaseGranted {
                lease: 1,
                device: "default".into(),
                sample_rate: 16_000
            }]
        );
        assert_eq!(acquire(&mut b, "b", &mut other), Err(Error::Busy));
        b.revoke("a", &mut a, RevokeReason::User, now).unwrap();
        assert_eq!(acquire(&mut b, "b", &mut other), Err(Error::Busy));
        b.event("a", &mut a, released(1), now);
        assert_eq!(acquire(&mut b, "b", &mut other), Ok(2));
    }

    #[test]
    fn rejects_safe_mode_unready_missing_capability_and_bad_wire_input() {
        let (mut b, mut w) = (Broker::new(true, Duration::ZERO), Worker::ready());
        assert_eq!(acquire(&mut b, "a", &mut w), Err(Error::SafeMode));
        let mut b = new();
        w.available = false;
        assert_eq!(acquire(&mut b, "a", &mut w), Err(Error::State));
        w.available = true;
        w.audio = false;
        assert_eq!(acquire(&mut b, "a", &mut w), Err(Error::Capability));
        w.audio = true;
        assert_eq!(
            b.acquire("a", &mut w, "default", 7_999, Instant::now()),
            Err(Error::Protocol)
        );
        assert!(w.messages.is_empty());
        assert_eq!(acquire(&mut b, "a", &mut w), Ok(1));
    }

    #[test]
    fn revoke_only_accepts_the_matching_pending_ack_and_derives_state() {
        for (reason, state) in [
            (RevokeReason::Tts, AudioState::TtsSuspended),
            (RevokeReason::Stt, AudioState::Idle),
            (RevokeReason::User, AudioState::Paused),
            (RevokeReason::Shutdown, AudioState::Stopped),
        ] {
            let (mut b, mut w) = (new(), Worker::ready());
            let now = Instant::now();
            assert_eq!(acquire(&mut b, "a", &mut w), Ok(1));
            b.event("a", &mut w, listening(), now);
            assert_eq!(
                b.event("a", &mut w, released(1), now),
                None,
                "unsolicited ack"
            );
            assert_eq!(b.event("a", &mut w, turn(0), now), None, "stale intent");
            b.revoke("a", &mut w, reason, now).unwrap();
            assert_eq!(
                w.messages.last(),
                Some(&HostToMod::LeaseRevoked { lease: 1, reason })
            );
            assert_eq!(b.event("a", &mut w, turn(1), now), None);
            assert_eq!(b.event("a", &mut w, released(2), now), None);
            assert_eq!(b.event("a", &mut w, released(1), now), None);
            assert_eq!(b.state(Some("a")), state);
            assert_eq!(b.state(None), state);
        }
    }

    #[test]
    fn expiry_reserves_lease_until_confirmed_reap() {
        let (mut b, mut a, mut other) = (new(), Worker::ready(), Worker::ready());
        let now = Instant::now();
        assert_eq!(acquire(&mut b, "a", &mut a), Ok(1));
        b.revoke("a", &mut a, RevokeReason::User, now).unwrap();
        b.poll("a", &mut a, now + Duration::from_millis(999))
            .unwrap();
        assert_eq!(a.killed, 0);
        let deadline = now + Duration::from_secs(1);
        assert_eq!(b.event("a", &mut a, released(1), deadline), None);
        assert_eq!(
            b.poll("a", &mut a, deadline),
            Err(Error::Worker(LaunchError::Cleanup))
        );
        assert_eq!(a.killed, 1);
        assert_eq!(acquire(&mut b, "b", &mut other), Err(Error::Busy));
        a.reaped = true;
        b.poll("a", &mut a, deadline).unwrap();
        assert_eq!(b.state(Some("a")), AudioState::Stopped);
        assert_eq!(acquire(&mut b, "b", &mut other), Ok(2));
    }

    #[test]
    fn pause_and_capture_follow_confirmed_state() {
        let (mut b, mut w) = (new(), Worker::ready());
        let now = Instant::now();
        assert_eq!(b.capture("a", &mut w), Err(Error::State));
        acquire(&mut b, "a", &mut w).unwrap();
        assert_eq!(b.capture("a", &mut w), Err(Error::State));
        b.event("a", &mut w, listening(), now);
        b.capture("a", &mut w).unwrap();
        assert_eq!(w.messages.last(), Some(&HostToMod::Capture {}));
        b.event("a", &mut w, status(Status::Capturing), now);
        assert_eq!(b.capture("a", &mut w), Err(Error::State));
        b.pause("a", &mut w).unwrap();
        assert_ne!(b.state(None), AudioState::Paused);
        assert_eq!(b.event("a", &mut w, turn(1), now), None);
        b.event("a", &mut w, status(Status::Paused), now);
        assert_eq!(b.state(None), AudioState::Paused);
        assert_eq!(b.capture("a", &mut w), Err(Error::State));
        b.resume("a", &mut w).unwrap();
        assert_eq!(b.state(None), AudioState::Idle);
        b.event("a", &mut w, listening(), now);
        assert_eq!(b.state(None), AudioState::Listening);
    }

    #[test]
    fn unsolicited_pause_after_grant_does_not_hold_a_live_lease() {
        let (mut b, mut w) = (new(), Worker::ready());
        let now = Instant::now();
        // The worker sends `ready` then `status paused` with no lease; the queued
        // pause is drained only after the host granted the lease.
        assert_eq!(acquire(&mut b, "a", &mut w), Ok(1));
        assert_eq!(b.event("a", &mut w, status(Status::Paused), now), None);
        assert_eq!(b.state(Some("a")), AudioState::Idle);
        assert!(matches!(w.filter, LeaseGate::Active(1)));
        // The worker's following `status listening` confirms the live lease.
        assert_eq!(b.event("a", &mut w, listening(), now), None);
        assert_eq!(b.state(Some("a")), AudioState::Listening);
        assert_eq!(b.state(None), AudioState::Listening);
        assert!(matches!(w.filter, LeaseGate::Active(1)));
        assert_eq!(b.event("a", &mut w, wake(1, 1), now), Some(wake(1, 1)));
        assert_eq!(
            b.event("a", &mut w, transcript(1), now),
            Some(transcript(1))
        );
    }

    #[test]
    fn a_worker_stopped_status_still_ends_the_lease_state() {
        let (mut b, mut w) = (new(), Worker::ready());
        let now = Instant::now();
        assert_eq!(acquire(&mut b, "a", &mut w), Ok(1));
        b.event("a", &mut w, listening(), now);
        assert_eq!(b.event("a", &mut w, status(Status::Stopped), now), None);
        assert_eq!(b.state(Some("a")), AudioState::Stopped);
        assert_eq!(b.state(None), AudioState::Stopped);
        assert!(matches!(w.filter, LeaseGate::None));
        assert_eq!(b.event("a", &mut w, listening(), now), None);
    }

    #[test]
    fn an_explicit_resume_cancels_a_pause_the_microphone_has_not_confirmed() {
        let (mut b, mut w) = (new(), Worker::ready());
        let now = Instant::now();
        acquire(&mut b, "a", &mut w).unwrap();
        b.event("a", &mut w, listening(), now);
        b.pause("a", &mut w).unwrap();
        // The Pause is written but unconfirmed: the view still reports listening.
        assert_eq!(w.messages.last(), Some(&HostToMod::Pause {}));
        assert_eq!(b.state(Some("a")), AudioState::Listening);
        // The explicit intent replaces it before it lands: same epoch, no grant.
        assert_eq!(b.resume("a", &mut w), Ok(()));
        assert_eq!(w.messages.last(), Some(&HostToMod::Resume {}));
        assert!(matches!(w.filter, LeaseGate::Resuming(1)));
        assert_eq!(granted(&w), 1);
        assert_eq!(b.state(Some("a")), AudioState::Listening);
        // The already queued Pause ack is stale and never settles a pause.
        assert_eq!(b.event("a", &mut w, status(Status::Paused), now), None);
        assert_eq!(b.state(Some("a")), AudioState::Listening);
        // Stale intents stay closed until the microphone confirms the resume.
        assert_eq!(b.event("a", &mut w, turn(1), now), None);
        assert_eq!(b.event("a", &mut w, listening(), now), None);
        assert!(matches!(w.filter, LeaseGate::Active(1)));
        assert_eq!(b.event("a", &mut w, turn(1), now), Some(turn(1)));
    }

    #[test]
    fn a_resume_with_a_voice_suspension_pending_writes_nothing() {
        let (mut b, mut w) = (new(), Worker::ready());
        let now = Instant::now();
        acquire(&mut b, "a", &mut w).unwrap();
        b.event("a", &mut w, listening(), now);
        b.revoke("a", &mut w, RevokeReason::Tts, now).unwrap();
        b.event("a", &mut w, released(1), now);
        assert_eq!(b.state(Some("a")), AudioState::TtsSuspended);
        let written = w.messages.len();
        assert_eq!(b.resume("a", &mut w), Err(Error::State));
        assert_eq!(w.messages.len(), written, "a held suspension is silent");
        assert_eq!(b.owner_id(), Some("a"));
        assert_eq!(granted(&w), 1);
    }

    #[test]
    fn resume_after_tts_or_stt_grants_a_new_epoch_and_does_not_admit_old_events() {
        for reason in [RevokeReason::Tts, RevokeReason::Stt] {
            let (mut b, mut w) = (new(), Worker::ready());
            let now = Instant::now();
            acquire(&mut b, "a", &mut w).unwrap();
            b.revoke("a", &mut w, reason, now).unwrap();
            assert_eq!(b.resume_after("a", &mut w, reason, now), Ok(None));
            b.event("a", &mut w, released(1), now);
            assert_eq!(b.resume("a", &mut w), Err(Error::State));
            assert_eq!(b.capture("a", &mut w), Err(Error::State));
            // The same tick that delivers the ack polls the broker; no second end.
            b.poll("a", &mut w, now).unwrap();
            assert!(matches!(
                w.messages.last(),
                Some(HostToMod::LeaseGranted { lease: 2, .. })
            ));
            assert_eq!(b.event("a", &mut w, turn(1), now), None);
            assert_eq!(b.event("a", &mut w, turn(2), now), Some(turn(2)));
        }
    }

    #[test]
    fn crash_reap_updates_only_the_owner_and_observer_is_idempotent() {
        let mut seen = Vec::new();
        let (mut a, mut other) = (Worker::ready(), Worker::ready());
        let now = Instant::now();
        {
            let mut b = new_with_observer(&mut seen);
            acquire(&mut b, "a", &mut a).unwrap();
            b.event("a", &mut a, listening(), now);
            b.event("a", &mut a, listening(), now);
            a.available = false;
            assert_eq!(acquire(&mut b, "b", &mut other), Err(Error::Busy));
            a.reaped = true;
            b.poll("a", &mut a, now).unwrap();
            b.poll("a", &mut a, now).unwrap();
            assert_eq!(b.state(Some("a")), AudioState::Stopped);
            assert_eq!(b.state(Some("b")), AudioState::Idle);
            assert_eq!(acquire(&mut b, "b", &mut other), Ok(2));
        }
        assert_eq!(
            seen,
            [
                ("a".into(), AudioState::Listening),
                ("a".into(), AudioState::Stopped)
            ]
        );
    }
    fn new_with_observer(seen: &mut Vec<(String, AudioState)>) -> Broker<'_> {
        let mut broker = Broker::new(false, Duration::from_secs(1));
        broker.observe(|id, state| seen.push((id.into(), state)));
        broker
    }

    #[test]
    fn short_tts_does_not_lose_its_end_or_undo_a_pause() {
        for paused in [false, true] {
            let (mut b, mut w) = (new(), Worker::ready());
            let now = Instant::now();
            acquire(&mut b, "a", &mut w).unwrap();
            if paused {
                b.pause("a", &mut w).unwrap();
                b.event("a", &mut w, status(Status::Paused), now);
            }
            b.revoke("a", &mut w, RevokeReason::Tts, now).unwrap();
            b.resume_after("a", &mut w, RevokeReason::Tts, now).ok();
            assert_eq!(w.messages.len(), if paused { 3 } else { 2 });
            b.event("a", &mut w, released(1), now);
            b.poll("a", &mut w, now).unwrap(); // Previously left the slot suspended indefinitely.
            assert_eq!(
                b.state(None),
                if paused {
                    AudioState::Paused
                } else {
                    AudioState::Idle
                }
            );
            assert_eq!(b.event("a", &mut w, turn(2), now).is_some(), !paused);
        }
    }

    #[test]
    #[rustfmt::skip]
    fn revoke_barrier_discards_an_ack_during_the_write_and_counts_it() {
        let (mut b, mut w) = (new(), Worker::ready());
        let now = Instant::now();
        acquire(&mut b, "a", &mut w).unwrap();
        let mut gate = audio_gate();
        assert_eq!(observe_inbound(&mut gate, &mut w.filter, Decode::Known(released(1)), now), Decision::Discard(DiscardReason::StaleLease));
        w.receipt_time = Some(now);
        w.during_revoke = Some(|filter, at| {
            let ack = observe_inbound(&mut audio_gate(), filter, Decode::Known(released(1)), at);
            assert_eq!(ack, Decision::Discard(DiscardReason::StaleLease));
        });
        b.revoke("a", &mut w, RevokeReason::User, now).unwrap();
        assert_eq!(acquire(&mut b, "b", &mut Worker::ready()), Err(Error::Busy));
        let at = now + Duration::from_millis(999);
        assert_eq!(observe_inbound(&mut gate, &mut w.filter, Decode::Known(released(1)), at), Decision::Accept(released(1)));
        b.poll("a", &mut w, now + Duration::from_secs(2)).unwrap();
        assert_eq!((w.killed, b.state(None)), (0, AudioState::Paused));
    }

    #[test]
    fn ending_voice_work_before_ack_is_successfully_deferred() {
        for reason in [RevokeReason::Tts, RevokeReason::Stt] {
            let (mut b, mut a, mut other) = (new(), Worker::ready(), Worker::ready());
            let now = Instant::now();
            assert_eq!(acquire(&mut b, "a", &mut a), Ok(1));
            b.revoke("a", &mut a, reason, now).unwrap();
            // The accepted end is deferred, not rejected just because the worker still owes an ack.
            assert_eq!(b.resume_after("a", &mut a, reason, now), Ok(None));
            assert_eq!(acquire(&mut b, "b", &mut other), Err(Error::Busy));
            a.reaped = true;
            b.poll("a", &mut a, now + RELEASE_TIMEOUT).unwrap();
            assert_eq!(b.state(Some("a")), AudioState::Stopped);
            assert_eq!(a.messages.len(), 2, "no regrant to the reaped worker");
            assert_eq!(acquire(&mut b, "b", &mut other), Ok(2));
        }
    }

    #[test]
    fn resuming_without_a_lease_does_not_reserve_the_slot() {
        let (mut b, mut a, mut other) = (new(), Worker::ready(), Worker::ready());
        let now = Instant::now();
        assert_eq!(acquire(&mut b, "a", &mut a), Ok(1));
        b.pause("a", &mut a).unwrap();
        b.event("a", &mut a, status(Status::Paused), now);
        b.revoke("a", &mut a, RevokeReason::Tts, now).unwrap();
        b.event("a", &mut a, released(1), now);
        assert_eq!(
            b.resume_after("a", &mut a, RevokeReason::Tts, now),
            Err(Error::State)
        );
        b.resume("a", &mut a).unwrap();
        assert_eq!(a.messages.last(), Some(&HostToMod::Resume {}));
        assert_eq!(b.state(None), AudioState::Idle);
        // A has not requested a new lease. B may acquire, but A may not overlap it.
        assert_eq!(acquire(&mut b, "b", &mut other), Ok(2));
        assert_eq!(acquire(&mut b, "a", &mut a), Err(Error::Busy));
        assert_eq!(a.messages.last(), Some(&HostToMod::Resume {}));
    }

    #[test]
    fn ordinary_ownerless_pause_can_clear_after_exit_without_sending_resume() {
        let (mut b, mut w) = (new(), Worker::ready());
        let now = Instant::now();
        assert_eq!(acquire(&mut b, "a", &mut w), Ok(1));
        b.revoke("a", &mut w, RevokeReason::User, now).unwrap();
        b.event("a", &mut w, released(1), now);
        w.available = false;
        w.reaped = true;
        assert_eq!(b.resume("a", &mut w), Ok(()));
        assert_eq!(b.state(None), AudioState::Idle);
        assert_eq!(w.messages.len(), 2, "no Resume and no regrant");
    }

    #[test]
    fn reap_removes_the_old_owner_but_retains_the_users_pause() {
        for poll_first in [false, true] {
            let (mut b, mut w) = (new(), Worker::ready());
            let now = Instant::now();
            assert_eq!(acquire(&mut b, "a", &mut w), Ok(1));
            b.pause("a", &mut w).unwrap();
            b.event("a", &mut w, status(Status::Paused), now);
            b.revoke("a", &mut w, RevokeReason::Stt, now).unwrap();
            b.event("a", &mut w, released(1), now);
            w.available = false;
            w.reaped = true;
            if poll_first {
                b.poll("a", &mut w, now).unwrap();
            }
            assert_eq!(
                b.resume_after("a", &mut w, RevokeReason::Stt, now),
                Err(Error::State)
            );
            assert_eq!(b.state(Some("a")), AudioState::Paused);
            assert!(!b.paused_owners.contains_key("a"));
            assert_eq!(b.resume("a", &mut w), Err(Error::State));
            assert_eq!(acquire(&mut b, "b", &mut Worker::ready()), Ok(2));
        }
    }

    #[test]
    fn paused_owner_resumes_explicitly_and_reacquires_with_a_new_epoch() {
        for reaped in [false, true] {
            let (mut b, mut w) = (new(), Worker::ready());
            let now = Instant::now();
            b.acquire("a", &mut w, "chosen-device", 48_000, now)
                .unwrap();
            b.pause("a", &mut w).unwrap();
            b.event("a", &mut w, status(Status::Paused), now);
            b.revoke("a", &mut w, RevokeReason::Tts, now).unwrap();
            b.event("a", &mut w, released(1), now);
            w.reaped = reaped;
            assert_eq!(
                b.resume_after("a", &mut w, RevokeReason::Tts, now),
                Err(Error::State)
            );
            if reaped {
                b.poll("a", &mut w, now).unwrap();
                assert_eq!(b.state(Some("a")), AudioState::Paused);
                assert_eq!(b.resume("a", &mut w), Err(Error::State));
                continue;
            }
            assert_eq!(b.state(None), AudioState::Paused);
            b.resume("a", &mut w).unwrap();
            assert_eq!(w.messages.last(), Some(&HostToMod::Resume {})); // No silent Idle shortcut.
            assert_eq!(b.state(None), AudioState::Idle);
            assert_eq!(b.resume("a", &mut w), Err(Error::State));
            assert_eq!(acquire(&mut b, "a", &mut w), Ok(2));
            assert_eq!(
                w.messages.last(),
                Some(&HostToMod::LeaseGranted {
                    lease: 2,
                    device: "chosen-device".into(),
                    sample_rate: 48_000,
                })
            );
        }
    }

    #[test]
    #[rustfmt::skip]
    fn listening_confirms_resume_before_next_wire_intent() {
        let (mut b, mut w) = (new(), Worker::ready());
        let now = Instant::now();
        acquire(&mut b, "a", &mut w).unwrap();
        b.pause("a", &mut w).unwrap();
        b.event("a", &mut w, status(Status::Paused), now);
        b.resume("a", &mut w).unwrap();
        let mut gate = audio_gate();
        let input = |msg| Decode::Known(msg);
        assert!(matches!(observe_inbound(&mut gate, &mut w.filter, input(turn(1)), now), Decision::Discard(_)));
        assert_eq!(observe_inbound(&mut gate, &mut w.filter, input(listening()), now), Decision::Accept(listening()));
        assert_eq!(observe_inbound(&mut gate, &mut w.filter, input(turn(1)), now), Decision::Accept(turn(1)));
    }

    #[rustfmt::skip]
    fn audio_gate() -> Gate {
        let caps = vec![Capability::AudioFrames, Capability::ConversationIntent, Capability::StatusPublish];
        let token = "0".repeat(32);
        let mut gate = Gate::new(1, token.clone(), caps.clone());
        let ready = ModToHost::Ready { protocol: 1, mod_id: "fixture.worker".into(), generation: 1,
            session_token: token, capabilities: caps };
        assert!(matches!(gate.receive(Decode::Known(ready)), Decision::Accept(_)));
        gate
    }

    #[test]
    #[rustfmt::skip] // Keep each table assertion with its full gate input.
    fn adapter_routes_suppressed_frames_as_counted_stale_leases() {
        let token = "0".repeat(32);
        let setup = |audio| {
            let caps = if audio { vec![Capability::AudioFrames, Capability::ConversationIntent] } else { vec![] };
            let mut gate = Gate::new(1, token.clone(), caps.clone());
            let ready = ModToHost::Ready { protocol: 1, mod_id: "fixture.worker".into(), generation: 1,
                session_token: token.clone(), capabilities: caps };
            assert!(matches!(gate.receive(Decode::Known(ready)), Decision::Accept(_)));
            gate
        };
        let mut gate = setup(true);
        for _ in 0..7 {
            assert!(matches!(filter_inbound(&mut gate, LeaseGate::Active(1), Decode::Known(released(1))), Decision::Discard(_)));
        }
        assert_eq!(filter_inbound(&mut gate, LeaseGate::Pending(1), Decode::Known(turn(1))), Decision::Fatal(ErrorCode::Protocol));
        assert_eq!(filter_inbound(&mut setup(false), LeaseGate::Pending(1), Decode::Known(released(1))), Decision::Fatal(ErrorCode::Capability));
        assert!(matches!(filter_inbound(&mut setup(true), LeaseGate::Pending(1), Decode::Known(released(1))), Decision::Accept(_)));
    }

    #[test]
    fn the_single_v0_profile_is_the_grant_source() {
        assert_eq!(
            V0_CAPTURE,
            CaptureProfile {
                device: "default",
                sample_rate: 16_000,
            }
        );
        let (mut b, mut w) = (new(), Worker::ready());
        assert_eq!(b.acquire_v0("a", &mut w, Instant::now()), Ok(1));
        assert_eq!(
            w.messages,
            [HostToMod::LeaseGranted {
                lease: 1,
                device: V0_CAPTURE.device.into(),
                sample_rate: V0_CAPTURE.sample_rate,
            }]
        );
    }

    #[test]
    fn automatic_arbitration_is_deterministic_and_never_preempts_or_reverts_a_pause() {
        let (mut b, mut a, mut other) = (new(), Worker::ready(), Worker::ready());
        let now = Instant::now();
        let pick = |id, eligible| Candidate { id, eligible };
        assert_eq!(b.arbitrate(&[]), None);
        assert_eq!(b.arbitrate(&[pick("b", true), pick("a", true)]), Some("a"));
        assert_eq!(b.arbitrate(&[pick("c", true), pick("a", false)]), Some("c"));
        assert_eq!(b.arbitrate(&[pick("a", false)]), None);
        assert_eq!(b.acquire_v0("b", &mut other, now), Ok(1));
        assert_eq!(b.arbitrate(&[pick("a", true)]), None, "never preempts");
        b.revoke("b", &mut other, RevokeReason::User, now).unwrap();
        b.event("b", &mut other, released(1), now);
        assert_eq!(b.state(Some("b")), AudioState::Paused);
        // A paused user is skipped, never reverted, and is not started implicitly.
        assert_eq!(
            b.arbitrate(&[pick("b", true), pick("c", true)]),
            Some("c")
        );
        assert_eq!(b.state(Some("b")), AudioState::Paused);
        assert_eq!(b.acquire_v0("b", &mut other, now), Err(Error::State));
        assert_eq!(b.acquire_v0("c", &mut a, now), Ok(2));
        assert_eq!(b.arbitrate(&[pick("d", true)]), None, "slot is held");
    }

    #[test]
    fn a_user_pause_is_idempotent_and_holds_the_slot_without_a_lease() {
        let (mut b, mut w) = (new(), Worker::ready());
        let now = Instant::now();
        // No lease yet: pausing records the user's choice so arbitration skips it.
        b.pause("a", &mut w).unwrap();
        assert_eq!(b.state(Some("a")), AudioState::Paused);
        assert_eq!(b.arbitrate(&[Candidate { id: "a", eligible: true }]), None);
        assert!(w.messages.is_empty(), "no lease was open");
        // The user's own resume clears the preference; arbitration may then grant.
        b.resume("a", &mut w).unwrap();
        assert!(w.messages.is_empty(), "no lease was open to resume");
        assert_eq!(b.state(Some("a")), AudioState::Idle);
        assert_eq!(b.arbitrate(&[Candidate { id: "a", eligible: true }]), Some("a"));
        // Pausing an owned lease twice sends exactly one Pause command.
        assert_eq!(b.acquire_v0("a", &mut w, now), Ok(1));
        b.pause("a", &mut w).unwrap();
        b.pause("a", &mut w).unwrap();
        assert_eq!(
            w.messages
                .iter()
                .filter(|message| matches!(message, HostToMod::Pause {}))
                .count(),
            1
        );
    }

    #[test]
    fn a_non_owner_pause_is_local_and_never_disturbs_the_owner() {
        let (mut b, mut owner, mut other) = (new(), Worker::ready(), Worker::ready());
        assert_eq!(acquire(&mut b, "a.owner", &mut owner), Ok(1));
        assert_eq!(b.pause("b.other", &mut other), Ok(()));
        assert_eq!(b.state(Some("b.other")), AudioState::Paused);
        assert_eq!(b.owner_id(), Some("a.owner"));
        assert_eq!(b.state(Some("a.owner")), AudioState::Idle);
        assert!(other.messages.is_empty(), "a non-owner pause writes nothing");
        assert_eq!(b.resume("b.other", &mut other), Ok(()));
        assert_eq!(b.state(Some("b.other")), AudioState::Idle);
        assert_eq!(b.owner_id(), Some("a.owner"));
        assert_eq!(owner.messages.len(), 1, "the owner's grant is untouched");
    }

    #[test]
    fn a_blocked_guard_holds_the_same_drive_ack_and_resumes_once_on_clear() {
        let (mut b, mut w) = (new(), Worker::ready());
        let now = Instant::now();
        assert_eq!(acquire(&mut b, "a", &mut w), Ok(1));
        b.event("a", &mut w, listening(), now);
        assert_eq!(b.capture("a", &mut w), Ok(()));
        b.hold_resume(true);
        assert_eq!(b.invalidate_capture("a", &mut w, 1, now), Ok(true));
        let mut gate = audio_gate();
        let at = now + Duration::from_millis(1);
        assert_eq!(
            observe_inbound(&mut gate, &mut w.filter, Decode::Known(released(1)), at),
            Decision::Accept(released(1))
        );
        b.poll("a", &mut w, at).unwrap();
        b.poll("a", &mut w, at).unwrap();
        assert_eq!(granted(&w), 1, "the guard blocks the same-drive ack");
        b.hold_resume(false);
        b.poll("a", &mut w, at).unwrap();
        b.poll("a", &mut w, at).unwrap();
        assert_eq!(granted(&w), 2, "one legitimate next epoch on clear");
    }

    #[test]
    fn a_blocked_guard_frees_a_reaped_suspended_owner_without_a_grant() {
        let (mut b, mut w) = (new(), Worker::ready());
        let now = Instant::now();
        assert_eq!(acquire(&mut b, "a", &mut w), Ok(1));
        b.event("a", &mut w, listening(), now);
        assert_eq!(b.capture("a", &mut w), Ok(()));
        b.hold_resume(true);
        assert_eq!(b.invalidate_capture("a", &mut w, 1, now), Ok(true));
        let mut gate = audio_gate();
        let at = now + Duration::from_millis(1);
        assert_eq!(
            observe_inbound(&mut gate, &mut w.filter, Decode::Known(released(1)), at),
            Decision::Accept(released(1))
        );
        b.poll("a", &mut w, at).unwrap();
        b.poll("a", &mut w, at).unwrap();
        assert_eq!(granted(&w), 1);
        w.reaped = true;
        b.poll("a", &mut w, at).unwrap();
        assert_eq!(granted(&w), 1, "a confirmed reap frees the slot, never a grant");
        assert_eq!(b.state(Some("a")), AudioState::Stopped);
        // The record is freed, but the guard still holds the microphone.
        assert_eq!(b.arbitrate(&[Candidate { id: "b", eligible: true }]), None);
        b.hold_resume(false);
        assert_eq!(
            b.arbitrate(&[Candidate { id: "b", eligible: true }]),
            Some("b")
        );
    }

    #[test]
    fn a_blocked_guard_gates_the_tts_clear_until_release() {
        let (mut b, mut w) = (new(), Worker::ready());
        let now = Instant::now();
        assert_eq!(acquire(&mut b, "a", &mut w), Ok(1));
        b.hold_resume(true);
        assert_eq!(b.sync_tts("a", &mut w, true, now), Ok(()));
        let mut gate = audio_gate();
        let at = now + Duration::from_millis(1);
        assert_eq!(
            observe_inbound(&mut gate, &mut w.filter, Decode::Known(released(1)), at),
            Decision::Accept(released(1))
        );
        b.poll("a", &mut w, at).unwrap();
        assert_eq!(granted(&w), 1);
        assert_eq!(b.sync_tts("a", &mut w, false, at), Ok(()));
        assert_eq!(granted(&w), 1, "the clear waits for the guard");
        b.hold_resume(false);
        assert_eq!(b.sync_tts("a", &mut w, false, at), Ok(()));
        b.poll("a", &mut w, at).unwrap();
        assert_eq!(granted(&w), 2, "one grant after the release");
    }

    #[test]
    fn speaking_holds_a_pending_stt_regrant_until_the_clear() {
        let (mut b, mut w) = (new(), Worker::ready());
        let now = Instant::now();
        assert_eq!(acquire(&mut b, "a", &mut w), Ok(1));
        b.event("a", &mut w, listening(), now);
        assert_eq!(b.capture("a", &mut w), Ok(()));
        assert_eq!(b.invalidate_capture("a", &mut w, 1, now), Ok(true));
        assert_eq!(b.sync_tts("a", &mut w, true, now), Ok(()));
        let mut gate = audio_gate();
        let at = now + Duration::from_millis(1);
        assert_eq!(
            observe_inbound(&mut gate, &mut w.filter, Decode::Known(released(1)), at),
            Decision::Accept(released(1))
        );
        b.poll("a", &mut w, at).unwrap();
        b.poll("a", &mut w, at).unwrap();
        assert_eq!(granted(&w), 1, "speaking must not be regranted");
        assert_eq!(b.sync_tts("a", &mut w, false, at), Ok(()));
        b.poll("a", &mut w, at).unwrap();
        assert_eq!(granted(&w), 2, "the pending STT regrant survives the voice edge");
    }

    /// R1-001: the broker-owned hold (TTS `speaking` or the confirmation guard)
    /// is independent of the worker-specific suspension. A confirmed reap clears
    /// that record but never admits a substitute owner until the host signals the
    /// existing release. The `Stt` arm is a transient revoke under that same
    /// confirmation guard, not a separately signaled Core STT interval: the seam
    /// defines that handoff but it is not the main v0 path.
    #[test]
    fn a_confirmed_reap_never_admits_a_substitute_owner_during_a_voice_hold() {
        for reason in [RevokeReason::Tts, RevokeReason::Stt] {
            let (mut b, mut a, mut other) = (new(), Worker::ready(), Worker::ready());
            let now = Instant::now();
            assert_eq!(acquire(&mut b, "a", &mut a), Ok(1));
            b.event("a", &mut a, listening(), now);
            match reason {
                RevokeReason::Tts => b.sync_tts("a", &mut a, true, now).unwrap(),
                RevokeReason::Stt => {
                    b.hold_resume(true);
                    assert_eq!(b.invalidate_capture("a", &mut a, 1, now), Ok(true));
                }
                _ => unreachable!(),
            }
            let mut gate = audio_gate();
            let at = now + Duration::from_millis(1);
            assert_eq!(
                observe_inbound(&mut gate, &mut a.filter, Decode::Known(released(1)), at),
                Decision::Accept(released(1))
            );
            b.poll("a", &mut a, at).unwrap();
            b.poll("a", &mut a, at).unwrap();
            assert_eq!(granted(&a), 1, "{reason:?}: the held owner got a regrant");
            a.reaped = true;
            b.poll("a", &mut a, at).unwrap();
            // Proven reap clears the worker record; it never ends the hold.
            assert_eq!(b.owner_id(), None, "{reason:?}: the reap kept the owner");
            assert_eq!(b.state(Some("a")), AudioState::Stopped, "{reason:?}");
            // (i) no substitute admission while the hold is still in force.
            assert_eq!(
                b.arbitrate(&[Candidate { id: "b", eligible: true }]),
                None,
                "{reason:?}: a substitute acquired during the voice hold"
            );
            assert_eq!(b.acquire_v0("b", &mut other, at), Err(Error::Busy));
            assert!(
                other.messages.is_empty(),
                "{reason:?}: a refused owner was written to"
            );
            // (iii) no unrelated fallback and no false confirmation.
            assert_eq!(b.state(Some("b")), AudioState::Idle, "{reason:?}");
            assert_eq!(b.owner_id(), None, "{reason:?}: a phantom owner appeared");
            assert_eq!(granted(&other), 0, "{reason:?}");
            // (ii) the host's existing release ends the hold; ownership reopens.
            match reason {
                RevokeReason::Tts => b.sync_tts("a", &mut a, false, at).unwrap(),
                RevokeReason::Stt => b.hold_resume(false),
                _ => unreachable!(),
            }
            assert_eq!(
                b.arbitrate(&[Candidate { id: "b", eligible: true }]),
                Some("b"),
                "{reason:?}: the release never reopened the slot"
            );
            assert_eq!(b.acquire_v0("b", &mut other, at), Ok(2));
            assert_eq!(granted(&other), 1, "{reason:?}");
        }
    }

    #[test]
    fn a_blocked_guard_keeps_a_manual_pause_and_never_grants() {
        let (mut b, mut w) = (new(), Worker::ready());
        let now = Instant::now();
        assert_eq!(acquire(&mut b, "a", &mut w), Ok(1));
        b.pause("a", &mut w).unwrap();
        b.event("a", &mut w, status(Status::Paused), now);
        b.hold_resume(true);
        b.revoke("a", &mut w, RevokeReason::Tts, now).unwrap();
        let mut gate = audio_gate();
        let at = now + Duration::from_millis(1);
        assert_eq!(
            observe_inbound(&mut gate, &mut w.filter, Decode::Known(released(1)), at),
            Decision::Accept(released(1))
        );
        b.poll("a", &mut w, at).unwrap();
        b.hold_resume(false);
        b.sync_tts("a", &mut w, false, at).unwrap();
        b.poll("a", &mut w, at).unwrap();
        assert_eq!((b.state(Some("a")), granted(&w)), (AudioState::Paused, 1));
        b.resume("a", &mut w).unwrap();
        assert_eq!(granted(&w), 1, "only an explicit resume is written");
    }

    #[test]
    fn a_restarted_generation_never_proves_the_old_lease_was_reaped() {
        let (mut b, mut w) = (new(), Worker::ready());
        let now = Instant::now();
        assert_eq!(acquire(&mut b, "a", &mut w), Ok(1));
        b.revoke("a", &mut w, RevokeReason::User, now).unwrap();
        // The same id is back as a live generation 2 before generation 1's reap.
        w.generation = 2;
        b.poll("a", &mut w, now + RELEASE_TIMEOUT).unwrap();
        assert_eq!(b.state(Some("a")), AudioState::Idle);
        assert_eq!(acquire(&mut b, "b", &mut Worker::ready()), Err(Error::Busy));
        // Only confirmed reap evidence for generation 1 releases the slot.
        w.reaped_generation = Some(1);
        b.poll("a", &mut w, now + RELEASE_TIMEOUT).unwrap();
        assert_eq!(b.state(Some("a")), AudioState::Stopped);
        assert_eq!(acquire(&mut b, "b", &mut Worker::ready()), Ok(2));
    }

    /// R4-001: a second confirmed reap of a newer generation must not erase the
    /// proof the suspended lease's generation still needs, or the one slot stays
    /// held forever. Only a real confirmed reap, never an unconfirmed one, frees it.
    #[test]
    fn a_second_confirmed_reap_never_strands_the_suspended_generation() {
        use super::super::{
            launcher::tests::Fixture,
            supervisor::{Supervisor, Timing},
        };
        let f = Fixture::new();
        let fixture = &f;
        let mut s = Supervisor::new(&f.manifest, &f.package, &f.data, false, Timing::default());
        s.launcher = Some(Box::new(move |generation, timeout| {
            fixture.start_generation("supervisor-clean", generation, timeout)
        }));
        let id = s.broker_id().to_owned();
        let (mut b, now) = (new(), Instant::now());
        s.start().unwrap();
        assert_eq!(b.acquire(&id, &mut s, "default", 16_000, now), Ok(1));
        b.revoke(&id, &mut s, RevokeReason::Tts, now).unwrap();
        b.event(&id, &mut s, released(1), now);
        assert_eq!(b.state(Some(id.as_str())), AudioState::TtsSuspended);
        // Two confirmed reaps of two generations, both before the hold ends.
        s.stop().unwrap();
        s.start().unwrap();
        s.stop().unwrap();
        assert!(Port::reaped(&s, 2), "the second reap is confirmed");
        // The hold ends: the suspended lease frees the slot instead of stranding it.
        b.sync_tts(&id, &mut s, false, now).unwrap();
        assert_eq!(
            b.arbitrate(&[Candidate {
                id: "other.mod",
                eligible: true
            }]),
            Some("other.mod")
        );
        assert!(
            Port::reaped(&s, 1),
            "the first confirmed reap is still proven"
        );
        s.start().unwrap();
        assert_eq!(b.acquire_v0(&id, &mut s, now), Ok(2));
        // An unconfirmed reap stays fail-closed: it proves nothing and frees nothing.
        let pid = f.report()["pid"].as_i64().unwrap() as libc::pid_t;
        assert_eq!(unsafe { libc::kill(pid, libc::SIGKILL) }, 0);
        assert_eq!(unsafe { libc::waitpid(pid, std::ptr::null_mut(), 0) }, pid);
        assert_eq!(
            s.stop().err().map(|error| error.code()),
            Some("E_WORKER_CLEANUP")
        );
        assert!(Port::reaped(&s, 1) && !Port::reaped(&s, 3));
    }

    #[test]
    fn capture_invalidation_rotates_the_epoch_and_rejects_the_old_epoch_at_the_gate() {
        let (mut b, mut w) = (new(), Worker::ready());
        let now = Instant::now();
        assert_eq!(acquire(&mut b, "a", &mut w), Ok(1));
        b.event("a", &mut w, listening(), now);
        b.capture("a", &mut w).unwrap();
        let late = || ModToHost::ProposeTranscript {
            lease: 1,
            text: "late".into(),
            confidence: 0.5,
        };
        // A stale lease or an already rotating one writes nothing.
        assert_eq!(b.invalidate_capture("a", &mut w, 0, now), Ok(false));
        assert_eq!(b.invalidate_capture("a", &mut w, 1, now), Ok(true));
        assert_eq!(
            w.messages.last(),
            Some(&HostToMod::LeaseRevoked {
                lease: 1,
                reason: RevokeReason::Stt
            })
        );
        assert_eq!(b.invalidate_capture("a", &mut w, 1, now), Ok(false));
        assert_eq!(acquire(&mut b, "b", &mut Worker::ready()), Err(Error::Busy));
        // The late transcript is stale at the revoke barrier and after the regrant.
        let mut gate = audio_gate();
        assert_eq!(
            observe_inbound(&mut gate, &mut w.filter, Decode::Known(late()), now),
            Decision::Discard(DiscardReason::StaleLease)
        );
        assert_eq!(
            observe_inbound(&mut gate, &mut w.filter, Decode::Known(released(1)), now),
            Decision::Accept(released(1))
        );
        b.poll("a", &mut w, now).unwrap();
        assert!(matches!(
            w.messages.last(),
            Some(HostToMod::LeaseGranted { lease: 2, .. })
        ));
        assert_eq!(b.event("a", &mut w, turn(1), now), None);
        assert_eq!(
            observe_inbound(&mut gate, &mut w.filter, Decode::Known(late()), now),
            Decision::Discard(DiscardReason::StaleLease)
        );
        assert_eq!(
            observe_inbound(&mut gate, &mut w.filter, Decode::Known(turn(2)), now),
            Decision::Accept(turn(2))
        );
    }

    #[test]
    fn a_cancelled_epoch_drops_the_rest_of_its_drained_batch_and_still_grants_the_next() {
        let (mut b, mut w) = (new(), Worker::ready());
        let now = Instant::now();
        assert_eq!(b.acquire_v0("a", &mut w, now), Ok(1));
        b.event("a", &mut w, listening(), now);
        b.capture("a", &mut w).unwrap();
        let batch = vec![cancel(1), transcript(1), wake(1, 2), transcript(1)];
        let forwarded = b.deliver_batch("a", &mut w, batch, now);
        assert_eq!(forwarded, [cancel(1)], "only the cancellation may leave the batch");
        assert_eq!(
            w.messages.last(),
            Some(&HostToMod::LeaseRevoked {
                lease: 1,
                reason: RevokeReason::Stt
            })
        );
        assert_eq!(
            w.messages
                .iter()
                .filter(|message| matches!(message, HostToMod::Capture {}))
                .count(),
            1,
            "the cancelled epoch opened another capture"
        );
        // The old owner keeps the slot until its ack; the deferred resume grants at once.
        assert_eq!(b.event("a", &mut w, released(1), now), None);
        b.poll("a", &mut w, now).unwrap();
        assert!(matches!(
            w.messages.last(),
            Some(HostToMod::LeaseGranted { lease: 2, .. })
        ));
        let next = b.deliver_batch("a", &mut w, vec![wake(2, 3), transcript(2)], now);
        assert_eq!(next, [wake(2, 3), transcript(2)], "a later granted epoch is normal");
    }

    #[test]
    fn a_failed_revoke_write_still_fences_the_cancelled_batch() {
        let (mut b, mut w) = (new(), Worker::ready());
        let now = Instant::now();
        assert_eq!(b.acquire_v0("a", &mut w, now), Ok(1));
        b.event("a", &mut w, listening(), now);
        b.capture("a", &mut w).unwrap();
        w.fail_revoke = true;
        let forwarded =
            b.deliver_batch("a", &mut w, vec![cancel(1), wake(1, 2), transcript(1)], now);
        assert_eq!(forwarded, [cancel(1)], "the stale batch escaped after a failed write");
        assert_eq!(
            w.messages
                .iter()
                .filter(|message| matches!(message, HostToMod::Capture {}))
                .count(),
            1
        );
        assert_eq!(acquire(&mut b, "b", &mut Worker::ready()), Err(Error::Busy));
        assert_eq!(b.poll("a", &mut w, now), Err(Error::Worker(LaunchError::Cleanup)));
        assert_eq!(acquire(&mut b, "b", &mut Worker::ready()), Err(Error::Busy));
        w.reaped = true;
        b.poll("a", &mut w, now).unwrap();
        assert_eq!(b.state(Some("a")), AudioState::Stopped);
        assert_eq!(acquire(&mut b, "b", &mut Worker::ready()), Ok(2));
    }

    #[test]
    fn a_user_pause_during_a_voice_revoke_survives_its_clear() {
        for reason in [RevokeReason::Tts, RevokeReason::Stt] {
            for acknowledged in [false, true] {
                let (mut b, mut w) = (new(), Worker::ready());
                let now = Instant::now();
                assert_eq!(b.acquire_v0("a", &mut w, now), Ok(1));
                b.revoke("a", &mut w, reason, now).unwrap();
                if reason == RevokeReason::Stt {
                    // invalidate_capture asks for its deferred resume as soon as it rotates.
                    assert_eq!(b.resume_after("a", &mut w, reason, now), Ok(None));
                }
                if acknowledged {
                    b.event("a", &mut w, released(1), now);
                }
                assert_eq!(
                    b.pause("a", &mut w),
                    Ok(()),
                    "{reason:?} acknowledged={acknowledged}"
                );
                if acknowledged {
                    assert_eq!(b.state(Some("a")), AudioState::Paused);
                }
                if !acknowledged {
                    b.event("a", &mut w, released(1), now);
                }
                assert_eq!(
                    b.acquire_v0("other", &mut Worker::ready(), now),
                    Err(Error::Busy),
                    "{reason:?} acknowledged={acknowledged}: the suspended slot was released"
                );
                match reason {
                    RevokeReason::Tts => b.sync_tts("a", &mut w, false, now).unwrap(),
                    RevokeReason::Stt => b.poll("a", &mut w, now).unwrap(),
                    _ => unreachable!(),
                }
                assert_eq!(
                    b.state(Some("a")),
                    AudioState::Paused,
                    "{reason:?} acknowledged={acknowledged}: the clear undid the user's pause: {:?}",
                    w.messages
                );
                assert_eq!(
                    granted(&w),
                    1,
                    "{reason:?} acknowledged={acknowledged}: the clear granted a new epoch"
                );
                assert_eq!(
                    b.acquire_v0("a", &mut w, now),
                    Err(Error::State),
                    "{reason:?} acknowledged={acknowledged}: a paused user was granted without resume"
                );
                b.resume("a", &mut w).unwrap();
                assert_eq!(b.acquire_v0("a", &mut w, now), Ok(2));
                assert_eq!(granted(&w), 2);
            }
        }
    }

    #[test]
    fn capture_faults_are_counted_with_closed_codes_only() {
        let (mut b, mut w) = (new(), Worker::ready());
        let now = Instant::now();
        assert!(b.capture("a", &mut w).is_err());
        assert_eq!(b.capture_diagnostics().failures(), 1);
        assert_eq!(
            b.capture_diagnostics().last().map(Error::code),
            Some("E_LEASE_STATE")
        );
        acquire(&mut b, "a", &mut w).unwrap();
        assert_eq!(b.capture("a", &mut w), Err(Error::State));
        b.event("a", &mut w, listening(), now);
        b.capture("a", &mut w).unwrap();
        // A successful capture adds no fault and keeps the closed code.
        assert_eq!(b.capture_diagnostics().failures(), 2);
        assert_eq!(
            b.capture_diagnostics().last().map(Error::code),
            Some("E_LEASE_STATE")
        );
    }

    const WAKE_MOD: &str = super::super::facade::WAKE_BARGE_IN_MOD_ID;

    fn wake_broker() -> (Broker<'static>, Worker) {
        let mut broker = new();
        broker.set_wake_barge_in(true);
        (broker, Worker::ready())
    }

    fn granted_frame(lease: u64, device: &str, rate: u32) -> HostToMod {
        HostToMod::LeaseGranted {
            lease,
            device: device.into(),
            sample_rate: rate,
        }
    }

    fn tts_revoked(lease: u64) -> HostToMod {
        HostToMod::LeaseRevoked {
            lease,
            reason: RevokeReason::Tts,
        }
    }

    fn open_wake_only(b: &mut Broker<'_>, w: &mut Worker, now: Instant) {
        b.sync_tts(WAKE_MOD, w, true, now).unwrap();
        assert_eq!(b.admit_wake_only(WAKE_MOD, w, now), Ok(true));
    }

    #[test]
    fn wake_only_admission_is_default_off_and_restricted_to_the_wake_mod() {
        let (mut b, mut wake_worker, mut other) = (new(), Worker::ready(), Worker::ready());
        let now = Instant::now();
        b.sync_tts(WAKE_MOD, &mut wake_worker, true, now).unwrap();
        // Default-off: playback alone never grants a wake-only epoch.
        assert_eq!(b.admit_wake_only(WAKE_MOD, &mut wake_worker, now), Ok(false));
        assert!(wake_worker.messages.is_empty());
        assert_eq!(b.owner_id(), None);
        b.set_wake_barge_in(true);
        // Another mod id is never admitted by the broker even with equal approval.
        assert_eq!(b.admit_wake_only("other.worker", &mut other, now), Ok(false));
        assert!(other.messages.is_empty());
        let mut safe = Broker::new(true, RELEASE_TIMEOUT);
        safe.set_wake_barge_in(true);
        safe.sync_tts(WAKE_MOD, &mut wake_worker, true, now).unwrap();
        assert_eq!(safe.admit_wake_only(WAKE_MOD, &mut wake_worker, now), Ok(false));
        assert!(wake_worker.messages.is_empty());
        // The exact wake mod gets one fresh epoch in the restricted phase.
        assert_eq!(b.admit_wake_only(WAKE_MOD, &mut wake_worker, now), Ok(true));
        assert_eq!(
            wake_worker.messages,
            [granted_frame(1, V0_CAPTURE.device, V0_CAPTURE.sample_rate)]
        );
        assert_eq!(b.wake_only_epoch(WAKE_MOD), Some(1));
        assert_eq!(b.state(Some(WAKE_MOD)), AudioState::TtsSuspended);
        assert_eq!(b.admit_wake_only(WAKE_MOD, &mut wake_worker, now), Ok(false));
        assert_eq!(granted(&wake_worker), 1);
        // Disabling the experimental gate ends an active wake-only epoch through TTS.
        b.set_wake_barge_in(false);
        b.sync_tts(WAKE_MOD, &mut wake_worker, true, now).unwrap();
        assert_eq!(wake_worker.messages.last(), Some(&tts_revoked(1)));
    }

    #[test]
    fn wake_only_admits_one_current_epoch_wake_and_never_authorizes_capture_or_submits() {
        let (mut b, mut w) = wake_broker();
        let now = Instant::now();
        open_wake_only(&mut b, &mut w, now);
        assert_eq!(b.event(WAKE_MOD, &mut w, wake(1, 10), now), Some(wake(1, 10)));
        // One-shot: repeats and stale epochs are dropped in the restricted phase.
        for event in [wake(1, 10), wake(1, 11), wake(0, 12), wake(2, 13)] {
            assert_eq!(b.event(WAKE_MOD, &mut w, event, now), None);
        }
        // Transcript, turn, cancel and status are never forwarded while wake-only.
        for event in [transcript(1), turn(1), cancel(1), listening()] {
            assert_eq!(b.event(WAKE_MOD, &mut w, event, now), None);
        }
        assert_eq!(b.wake_only_epoch(WAKE_MOD), Some(1));
        assert_eq!(b.capture(WAKE_MOD, &mut w), Err(Error::State));
        assert_eq!(
            w.messages,
            [granted_frame(1, V0_CAPTURE.device, V0_CAPTURE.sample_rate)]
        );
        assert_eq!(b.capture_diagnostics().failures(), 1);
        assert!(matches!(w.filter, LeaseGate::Active(1)));
    }

    #[test]
    fn wake_only_clear_uses_the_revoke_barrier_and_regrants_a_fresh_normal_epoch() {
        let (mut b, mut w) = wake_broker();
        let now = Instant::now();
        open_wake_only(&mut b, &mut w, now);
        assert_eq!(b.event(WAKE_MOD, &mut w, wake(1, 10), now), Some(wake(1, 10)));
        b.sync_tts(WAKE_MOD, &mut w, false, now).unwrap();
        assert_eq!(w.messages.last(), Some(&tts_revoked(1)));
        assert_eq!(b.wake_only_epoch(WAKE_MOD), None);
        assert_eq!(b.capture(WAKE_MOD, &mut w), Err(Error::State));
        // The old epoch and its late events never cross the revoke barrier.
        for event in [wake(1, 11), transcript(1), turn(1), released(1)] {
            assert_eq!(b.event(WAKE_MOD, &mut w, event, now), None);
        }
        b.poll(WAKE_MOD, &mut w, now).unwrap();
        // An initially empty wake-only slot has no prior owner to restore and
        // no trusted handoff acknowledgement: only ordinary arbitration grants.
        assert_eq!(granted(&w), 1);
        assert_eq!(b.owner_id(), None);
        assert_eq!(
            b.arbitrate(&[Candidate {
                id: WAKE_MOD,
                eligible: true
            }]),
            Some(WAKE_MOD)
        );
        assert_eq!(b.acquire_v0(WAKE_MOD, &mut w, now), Ok(2));
        assert_eq!(
            w.messages.last(),
            Some(&granted_frame(2, "default", 16_000))
        );
        assert_eq!(b.wake_only_epoch(WAKE_MOD), None);
        assert_eq!(b.event(WAKE_MOD, &mut w, wake(1, 12), now), None);
        assert_eq!(b.event(WAKE_MOD, &mut w, listening(), now), None);
        assert_eq!(b.capture(WAKE_MOD, &mut w), Ok(()));
        assert_eq!(w.messages.last(), Some(&HostToMod::Capture {}));
    }

    #[test]
    fn wake_only_confirmation_is_a_hard_block_and_rechecks_on_transitions() {
        let (mut b, mut w) = wake_broker();
        let now = Instant::now();
        b.hold_resume(true);
        b.sync_tts(WAKE_MOD, &mut w, true, now).unwrap();
        assert_eq!(b.admit_wake_only(WAKE_MOD, &mut w, now), Ok(false));
        assert!(w.messages.is_empty());
        b.hold_resume(false);
        assert_eq!(b.admit_wake_only(WAKE_MOD, &mut w, now), Ok(true));
        assert_eq!(b.event(WAKE_MOD, &mut w, wake(1, 10), now), Some(wake(1, 10)));
        // Confirmation revokes the active wake-only epoch through the TTS barrier.
        b.hold_resume(true);
        b.sync_tts(WAKE_MOD, &mut w, true, now).unwrap();
        assert_eq!(w.messages.last(), Some(&tts_revoked(1)));
        assert_eq!(b.event(WAKE_MOD, &mut w, released(1), now), None);
        b.poll(WAKE_MOD, &mut w, now).unwrap();
        assert_eq!(granted(&w), 1);
        assert_eq!(b.admit_wake_only(WAKE_MOD, &mut w, now), Ok(false));
        assert_eq!(b.event(WAKE_MOD, &mut w, wake(2, 20), now), None);
        // Clearing confirmation during playback needs a fresh wake-only epoch.
        b.hold_resume(false);
        b.poll(WAKE_MOD, &mut w, now).unwrap();
        assert_eq!(granted(&w), 1);
        assert_eq!(b.admit_wake_only(WAKE_MOD, &mut w, now), Ok(true));
        assert_eq!(b.wake_only_epoch(WAKE_MOD), Some(2));
        assert_eq!(b.event(WAKE_MOD, &mut w, wake(2, 21), now), Some(wake(2, 21)));
    }

    #[test]
    fn wake_only_never_preempts_an_unrelated_owner_or_suspension() {
        let (mut b, mut w) = wake_broker();
        let mut other = Worker::ready();
        let now = Instant::now();
        assert_eq!(b.acquire_v0("other.mod", &mut other, now), Ok(1));
        b.sync_tts("other.mod", &mut other, true, now).unwrap();
        assert_eq!(b.event("other.mod", &mut other, released(1), now), None);
        assert_eq!(b.state(Some("other.mod")), AudioState::TtsSuspended);
        assert_eq!(b.admit_wake_only(WAKE_MOD, &mut w, now), Ok(false));
        assert!(w.messages.is_empty());
        assert_eq!(b.owner_id(), Some("other.mod"));
    }

    #[test]
    fn wake_handoff_requires_exact_ack_and_captures_one_exact_fresh_epoch() {
        let (mut b, mut w) = wake_broker();
        let now = Instant::now();
        open_wake_only(&mut b, &mut w, now);
        assert_eq!(b.event(WAKE_MOD, &mut w, wake(1, 10), now), Some(wake(1, 10)));
        assert_eq!(b.acknowledge_wake_handoff(WAKE_MOD, &mut w, 2, 10, now), Ok(false));
        assert_eq!(b.acknowledge_wake_handoff(WAKE_MOD, &mut w, 1, 11, now), Ok(false));
        assert_eq!(b.acknowledge_wake_handoff("other", &mut w, 1, 10, now), Ok(false));
        assert_eq!(w.messages.last(), Some(&granted_frame(1, V0_CAPTURE.device, V0_CAPTURE.sample_rate)));
        assert_eq!(b.acknowledge_wake_handoff(WAKE_MOD, &mut w, 1, 10, now), Ok(true));
        assert_eq!(w.messages.last(), Some(&tts_revoked(1)));
        assert_eq!(b.acknowledge_wake_handoff(WAKE_MOD, &mut w, 1, 10, now), Ok(false));
        assert_eq!(w.messages.iter().filter(|m| matches!(m, HostToMod::LeaseRevoked { .. })).count(), 1);
        w.filter = LeaseGate::Acked(1, now);
        assert_eq!(b.event(WAKE_MOD, &mut w, released(1), now), None);
        b.poll(WAKE_MOD, &mut w, now).unwrap();
        assert_eq!(granted(&w), 1, "fresh normal lease was granted during playback");
        b.sync_tts(WAKE_MOD, &mut w, false, now).unwrap();
        b.poll(WAKE_MOD, &mut w, now).unwrap();
        assert_eq!(granted(&w), 2);
        assert_eq!(w.messages.last(), Some(&granted_frame(2, V0_CAPTURE.device, V0_CAPTURE.sample_rate)));
        assert_eq!(b.handoff_capture_epoch(WAKE_MOD, &mut w, now), None);
        assert_eq!(b.event(WAKE_MOD, &mut w, listening(), now), None);
        assert_eq!(b.handoff_capture_epoch(WAKE_MOD, &mut w, now), Some(2));
        assert_eq!(b.capture_handoff(WAKE_MOD, &mut w, now), Ok(Some(2)));
        assert_eq!(w.messages.last(), Some(&HostToMod::Capture {}));
        assert_eq!(b.capture_handoff(WAKE_MOD, &mut w, now), Ok(None));
        assert_eq!(w.messages.iter().filter(|m| matches!(m, HostToMod::Capture {})).count(), 1);
        assert_eq!(b.event(WAKE_MOD, &mut w, wake(1, 11), now), None);
        assert_eq!(b.event(WAKE_MOD, &mut w, transcript(2), now), Some(transcript(2)));
    }

    #[test]
    fn wake_handoff_pending_state_expires_and_cancels_without_capture() {
        let now = Instant::now();
        let (mut b, mut w) = wake_broker();
        b.sync_tts(WAKE_MOD, &mut w, true, now).unwrap();
        assert_eq!(b.admit_wake_only(WAKE_MOD, &mut w, now), Ok(true));
        assert_eq!(b.event(WAKE_MOD, &mut w, wake(1, 10), now), Some(wake(1, 10)));
        assert_eq!(b.acknowledge_wake_handoff(WAKE_MOD, &mut w, 1, 10, now), Ok(true));
        w.filter = LeaseGate::Acked(1, now);
        assert_eq!(b.event(WAKE_MOD, &mut w, released(1), now), None);
        b.poll(WAKE_MOD, &mut w, now).unwrap();
        b.sync_tts(WAKE_MOD, &mut w, false, now).unwrap();
        b.poll(WAKE_MOD, &mut w, now).unwrap();
        assert_eq!(granted(&w), 2);
        let expired = now + WAKE_HANDOFF_TIMEOUT + Duration::from_millis(1);
        b.poll(WAKE_MOD, &mut w, expired).unwrap();
        assert_eq!(b.event(WAKE_MOD, &mut w, listening(), expired), None);
        assert_eq!(b.handoff_capture_epoch(WAKE_MOD, &mut w, expired), None);
        assert_eq!(b.capture_handoff(WAKE_MOD, &mut w, expired), Ok(None));
        assert!(!w.messages.iter().any(|m| matches!(m, HostToMod::Capture {})));

        let (mut b, mut w) = wake_broker();
        b.sync_tts(WAKE_MOD, &mut w, true, now).unwrap();
        assert_eq!(b.admit_wake_only(WAKE_MOD, &mut w, now), Ok(true));
        assert_eq!(b.event(WAKE_MOD, &mut w, wake(1, 10), now), Some(wake(1, 10)));
        b.hold_resume(true);
        assert_eq!(b.acknowledge_wake_handoff(WAKE_MOD, &mut w, 1, 10, now), Ok(false));
        assert_eq!(w.messages.last(), Some(&granted_frame(1, V0_CAPTURE.device, V0_CAPTURE.sample_rate)));

        let (mut b, mut w) = wake_broker();
        b.sync_tts(WAKE_MOD, &mut w, true, now).unwrap();
        assert_eq!(b.admit_wake_only(WAKE_MOD, &mut w, now), Ok(true));
        assert_eq!(b.event(WAKE_MOD, &mut w, wake(1, 10), now), Some(wake(1, 10)));
        assert_eq!(b.acknowledge_wake_handoff(WAKE_MOD, &mut w, 1, 10, now), Ok(true));
        b.hold_resume(true);
        w.filter = LeaseGate::Acked(1, now);
        assert_eq!(b.event(WAKE_MOD, &mut w, released(1), now), None);
        b.poll(WAKE_MOD, &mut w, now).unwrap();
        b.sync_tts(WAKE_MOD, &mut w, false, now).unwrap();
        b.poll(WAKE_MOD, &mut w, now).unwrap();
        assert_eq!(granted(&w), 1);
        assert!(!w.messages.iter().any(|m| matches!(m, HostToMod::Capture {})));

        let (mut b, mut w) = wake_broker();
        b.sync_tts(WAKE_MOD, &mut w, true, now).unwrap();
        assert_eq!(b.admit_wake_only(WAKE_MOD, &mut w, now), Ok(true));
        assert_eq!(b.event(WAKE_MOD, &mut w, wake(1, 10), now), Some(wake(1, 10)));
        assert_eq!(b.acknowledge_wake_handoff(WAKE_MOD, &mut w, 1, 10, now), Ok(true));
        b.set_wake_barge_in(false);
        w.filter = LeaseGate::Acked(1, now);
        assert_eq!(b.event(WAKE_MOD, &mut w, released(1), now), None);
        b.poll(WAKE_MOD, &mut w, now).unwrap();
        b.sync_tts(WAKE_MOD, &mut w, false, now).unwrap();
        b.poll(WAKE_MOD, &mut w, now).unwrap();
        assert_eq!(granted(&w), 1);
        assert!(!w.messages.iter().any(|m| matches!(m, HostToMod::Capture {})));
    }

    #[test]
    fn wake_handoff_distinguishes_prior_normal_restoration_from_empty_slot() {
        let now = Instant::now();
        let (mut b, mut w) = wake_broker();
        assert_eq!(b.acquire_v0(WAKE_MOD, &mut w, now), Ok(1));
        b.event(WAKE_MOD, &mut w, listening(), now);
        b.sync_tts(WAKE_MOD, &mut w, true, now).unwrap();
        w.filter = LeaseGate::Acked(1, now);
        assert_eq!(b.event(WAKE_MOD, &mut w, released(1), now), None);
        b.poll(WAKE_MOD, &mut w, now).unwrap();
        assert_eq!(b.admit_wake_only(WAKE_MOD, &mut w, now), Ok(true));
        assert_eq!(w.messages.last(), Some(&granted_frame(2, V0_CAPTURE.device, V0_CAPTURE.sample_rate)));
        b.sync_tts(WAKE_MOD, &mut w, false, now).unwrap();
        assert_eq!(w.messages.last(), Some(&tts_revoked(2)));
        w.filter = LeaseGate::Acked(2, now);
        assert_eq!(b.event(WAKE_MOD, &mut w, released(2), now), None);
        b.poll(WAKE_MOD, &mut w, now).unwrap();
        assert_eq!(granted(&w), 3);
        assert_eq!(w.messages.last(), Some(&granted_frame(3, V0_CAPTURE.device, V0_CAPTURE.sample_rate)));
        assert_eq!(b.handoff_capture_epoch(WAKE_MOD, &mut w, now), None);

        let (mut b, mut w) = wake_broker();
        b.sync_tts(WAKE_MOD, &mut w, true, now).unwrap();
        assert_eq!(b.admit_wake_only(WAKE_MOD, &mut w, now), Ok(true));
        b.sync_tts(WAKE_MOD, &mut w, false, now).unwrap();
        assert_eq!(w.messages.last(), Some(&tts_revoked(1)));
        w.filter = LeaseGate::Acked(1, now);
        assert_eq!(b.event(WAKE_MOD, &mut w, released(1), now), None);
        b.poll(WAKE_MOD, &mut w, now).unwrap();
        assert_eq!(granted(&w), 1);
        assert_eq!(b.owner_id(), None);
        assert_eq!(b.arbitrate(&[Candidate { id: WAKE_MOD, eligible: true }]), Some(WAKE_MOD));

        let (mut b, mut w) = wake_broker();
        b.sync_tts(WAKE_MOD, &mut w, true, now).unwrap();
        assert_eq!(b.admit_wake_only(WAKE_MOD, &mut w, now), Ok(true));
        assert_eq!(b.event(WAKE_MOD, &mut w, wake(1, 10), now), Some(wake(1, 10)));
        b.sync_tts(WAKE_MOD, &mut w, false, now).unwrap();
        w.filter = LeaseGate::Acked(1, now);
        assert_eq!(b.event(WAKE_MOD, &mut w, released(1), now), None);
        b.poll(WAKE_MOD, &mut w, now).unwrap();
        assert_eq!(granted(&w), 1);
        assert_eq!(b.acknowledge_wake_handoff(WAKE_MOD, &mut w, 1, 10, now), Ok(false));
        assert_eq!(b.owner_id(), None);
        assert_eq!(b.arbitrate(&[Candidate { id: WAKE_MOD, eligible: true }]), Some(WAKE_MOD));
    }
    #[test]
    fn wake_handoff_invalidate_cycle_cancels_pending_and_active_wake_only_epoch() {
        let (mut b, mut w) = wake_broker();
        let now = Instant::now();
        open_wake_only(&mut b, &mut w, now);
        assert_eq!(b.event(WAKE_MOD, &mut w, wake(1, 10), now), Some(wake(1, 10)));
        assert!(b.wake_stop_notice_current(WAKE_MOD, &w, 1, 10));
        assert!(!b.wake_stop_notice_current(WAKE_MOD, &w, 1, 11));
        assert!(!b.wake_stop_notice_current(WAKE_MOD, &w, 2, 10));
        assert_eq!(b.invalidate_wake_cycle(WAKE_MOD, &mut w, now), Ok(true));
        assert_eq!(w.messages.last(), Some(&tts_revoked(1)));
        assert_eq!(b.wake_only_epoch(WAKE_MOD), None);
        assert!(!b.wake_stop_notice_current(WAKE_MOD, &w, 1, 10));
        assert!(!b.wake_handoff_pending(WAKE_MOD));
        w.filter = LeaseGate::Acked(1, now);
        assert_eq!(b.event(WAKE_MOD, &mut w, released(1), now), None);
        b.poll(WAKE_MOD, &mut w, now).unwrap();
        assert_eq!(b.owner_id(), None);
        assert_eq!(b.admit_wake_only(WAKE_MOD, &mut w, now), Ok(true));
        assert_eq!(b.wake_only_epoch(WAKE_MOD), Some(2));
    }

    #[test]
    fn wake_handoff_invalidate_cycle_clears_suspended_handoff_for_new_playback() {
        let (mut b, mut w) = wake_broker();
        let now = Instant::now();
        open_wake_only(&mut b, &mut w, now);
        assert_eq!(b.event(WAKE_MOD, &mut w, wake(1, 10), now), Some(wake(1, 10)));
        assert_eq!(b.acknowledge_wake_handoff(WAKE_MOD, &mut w, 1, 10, now), Ok(true));
        assert!(b.wake_handoff_pending(WAKE_MOD));
        w.filter = LeaseGate::Acked(1, now);
        assert_eq!(b.event(WAKE_MOD, &mut w, released(1), now), None);
        b.poll(WAKE_MOD, &mut w, now).unwrap();
        assert!(b.wake_handoff_pending(WAKE_MOD));
        assert_eq!(b.handoff_capture_epoch(WAKE_MOD, &mut w, now), None);
        // The accepted handoff sits suspended while playback is still speaking.
        assert_eq!(b.invalidate_wake_cycle(WAKE_MOD, &mut w, now), Ok(false));
        assert!(!b.wake_handoff_pending(WAKE_MOD));
        assert_eq!(b.admit_wake_only(WAKE_MOD, &mut w, now), Ok(true));
        assert_eq!(b.wake_only_epoch(WAKE_MOD), Some(2));
    }

    #[test]
    fn wake_handoff_invalidate_cycle_clears_releasing_handoff_without_second_revoke() {
        let (mut b, mut w) = wake_broker();
        let now = Instant::now();
        open_wake_only(&mut b, &mut w, now);
        assert_eq!(b.event(WAKE_MOD, &mut w, wake(1, 10), now), Some(wake(1, 10)));
        assert_eq!(b.acknowledge_wake_handoff(WAKE_MOD, &mut w, 1, 10, now), Ok(true));
        assert_eq!(
            w.messages
                .iter()
                .filter(|message| matches!(message, HostToMod::LeaseRevoked { .. }))
                .count(),
            1
        );
        assert_eq!(b.invalidate_wake_cycle(WAKE_MOD, &mut w, now), Ok(false));
        assert!(!b.wake_handoff_pending(WAKE_MOD));
        assert_eq!(
            w.messages
                .iter()
                .filter(|message| matches!(message, HostToMod::LeaseRevoked { .. }))
                .count(),
            1,
            "invalidation must not write a second revoke"
        );
        w.filter = LeaseGate::Acked(1, now);
        assert_eq!(b.event(WAKE_MOD, &mut w, released(1), now), None);
        b.poll(WAKE_MOD, &mut w, now).unwrap();
        assert_eq!(b.invalidate_wake_cycle(WAKE_MOD, &mut w, now), Ok(false));
        assert_eq!(b.admit_wake_only(WAKE_MOD, &mut w, now), Ok(true));
        assert_eq!(b.wake_only_epoch(WAKE_MOD), Some(2));
        assert_eq!(b.handoff_capture_epoch(WAKE_MOD, &mut w, now), None);
    }

}
