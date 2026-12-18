use super::protocol::ModToHost;
use serde::Serialize;
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Mutex,
};

/// Process-wide intent id source: unique across runtime recreation while the
/// main window lives, in the existing decimal string shape. Overflow refuses.
static NEXT_INTENT_ID: AtomicU64 = AtomicU64::new(1);

fn next_intent_id() -> Option<u64> {
    let mut current = NEXT_INTENT_ID.load(Ordering::Relaxed);
    while current != u64::MAX {
        match NEXT_INTENT_ID.compare_exchange_weak(
            current,
            current + 1,
            Ordering::Relaxed,
            Ordering::Relaxed,
        ) {
            Ok(_) => return Some(current),
            Err(actual) => current = actual,
        }
    }
    None
}

// I6b attaches a nonblocking mailbox for the owner of the broker and supervisors.
// Implementations enqueue in call order and never call back into this state.
pub(in crate::mod_host) trait ConversationBridge: Send + Sync {
    fn flags_changed(&self, flags: ConversationFlags);
}

#[derive(Default)]
pub(crate) struct ConversationState(Mutex<ConversationControl>);

#[derive(Default)]
struct ConversationControl {
    flags: ConversationFlags,
    bridge: Option<Box<dyn ConversationBridge>>,
}

impl ConversationState {
    pub(in crate::mod_host) fn flags(&self) -> ConversationFlags {
        self.0.lock().unwrap().flags
    }

    pub(in crate::mod_host) fn attach(&self, bridge: Box<dyn ConversationBridge>) {
        let mut control = self.0.lock().unwrap();
        bridge.flags_changed(control.flags);
        control.bridge = Some(bridge);
    }

    pub(in crate::mod_host) fn report(&self, flags: ConversationFlags) {
        let mut control = self.0.lock().unwrap();
        if flags == control.flags {
            return;
        }
        control.flags = flags;
        // I5 has no installed v2 runtime yet: with no bridge, just retain the flags.
        if let Some(bridge) = &control.bridge {
            bridge.flags_changed(flags);
        }
    }
}

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub(in crate::mod_host) struct ConversationFlags {
    pub speaking: bool,
    pub confirmation_pending: bool,
}

impl ConversationFlags {
    pub(in crate::mod_host) fn blocks_intents(self) -> bool {
        self.speaking || self.confirmation_pending
    }
}

/// The only mod id the internal wake-only admission may ever target. Approval,
/// registry identity and capabilities are revalidated by the runtime owner;
/// this constant is the closed identity used by both broker and facade.
pub(in crate::mod_host) const WAKE_BARGE_IN_MOD_ID: &str = "utsuwa.wake";

/// Typed one-shot notice for T3's frontend cancellation wiring. It is not an
/// ordinary transcript `Intent`: it carries no text, is not routed by
/// `ConversationSink`, and never authorizes capture, turns or tools.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(in crate::mod_host) struct WakeBargeInNotice {
    pub mod_id: String,
    pub lease: u64,
    pub ts_ms: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Intent {
    pub id: String,
    pub mod_id: String,
    pub lease: u64,
    pub text: String,
    pub confidence: f64,
}

#[derive(Debug, PartialEq, Eq)]
pub(in crate::mod_host) struct TurnRequested {
    pub mod_id: String,
    pub lease: u64,
}

pub(in crate::mod_host) trait ConversationSink {
    fn accepted(&mut self, intent: Intent);
    // STT hand-off is a notice only. No chat turn or tool approval is created here.
    fn turn_requested(&mut self, request: TurnRequested);
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum DetectionState {
    Detected,
    CaptureRequested,
    Proposed,
    Cancelled,
}

struct Detection {
    mod_id: String,
    lease: u64,
    id: String,
    timestamp: u64,
    state: DetectionState,
}

// One facade per broker. A single exclusive lease needs at most one detection record.
pub(in crate::mod_host) struct Facade<S> {
    sink: S,
    flags: ConversationFlags,
    detection: Option<Detection>,
    capture_invalidation: Option<(String, u64)>,
    /// Single-slot typed notice; never a queue and never an ordinary intent.
    wake_barge_in: Option<WakeBargeInNotice>,
    /// One-shot latch per playback/confirmation phase; cleared on transitions.
    wake_barge_in_consumed: bool,
    dropped: u64,
}

impl<S: ConversationSink> Facade<S> {
    pub(in crate::mod_host) fn new(sink: S) -> Self {
        Self {
            sink,
            flags: ConversationFlags::default(),
            detection: None,
            capture_invalidation: None,
            wake_barge_in: None,
            wake_barge_in_consumed: false,
            dropped: 0,
        }
    }

    pub(in crate::mod_host) fn dropped(&self) -> u64 {
        self.dropped
    }

    pub(in crate::mod_host) fn flags(&self) -> ConversationFlags {
        self.flags
    }

    /// Takes the single pending wake-only notice for T3. Distinct from
    /// `take_intents()` and never replayed after playback/confirmation changes.
    pub(in crate::mod_host) fn take_wake_barge_in(&mut self) -> Option<WakeBargeInNotice> {
        self.wake_barge_in.take()
    }

    /// The epoch whose in-flight capture a guard or cancellation invalidated,
    /// but only for the mod that owns it: another worker's drive in the same
    /// tick must never consume an invalidation that belongs to this one.
    fn take_capture_invalidation_for(&mut self, mod_id: &str) -> Option<u64> {
        match &self.capture_invalidation {
            Some((owner, _)) if owner == mod_id => {
                self.capture_invalidation.take().map(|(_, lease)| lease)
            }
            _ => None,
        }
    }

    /// True while the chosen policy still forbids every new intent, so the
    /// owner can refuse to open a capture the guard would revoke in the same tick.
    pub(in crate::mod_host) fn blocks_intents(&self) -> bool {
        self.flags.blocks_intents()
    }

    pub(in crate::mod_host) fn set_flags(&mut self, flags: ConversationFlags) {
        if flags.blocks_intents() {
            if let Some(detection) = &mut self.detection {
                // A guard that lands while the capture is still owed invalidates it.
                if detection.state == DetectionState::CaptureRequested {
                    self.capture_invalidation = Some((detection.mod_id.clone(), detection.lease));
                }
                // Never let an old proposal through after the guard clears.
                if detection.state != DetectionState::Cancelled {
                    detection.state = DetectionState::Proposed;
                }
            }
        }
        // Playback or confirmation transitions recheck the one-shot slot: an
        // unconsumed notice never replays after the phase ends or blocks, and
        // the next playback starts with a fresh one-shot allowance.
        if !flags.speaking || flags.confirmation_pending {
            self.wake_barge_in = None;
            self.wake_barge_in_consumed = false;
        }
        self.flags = flags;
    }

    /// Accepts at most one eligible current-epoch wake notice during playback.
    /// This path never calls `capture`, never creates a `Detection` and never
    /// reaches the conversation sink; confirmation is a hard block.
    pub(in crate::mod_host) fn handle_wake_only(&mut self, mod_id: &str, event: ModToHost) {
        let ModToHost::WakeDetected { lease, ts_ms, .. } = event else {
            self.drop_intent();
            return;
        };
        if mod_id != WAKE_BARGE_IN_MOD_ID
            || !self.flags.speaking
            || self.flags.confirmation_pending
            || self.wake_barge_in_consumed
            || self.wake_barge_in.is_some()
        {
            self.drop_intent();
            return;
        }
        self.wake_barge_in = Some(WakeBargeInNotice {
            mod_id: mod_id.into(),
            lease,
            ts_ms,
        });
        self.wake_barge_in_consumed = true;
    }

    /// Creates the exact-epoch capture authorization for a platform wake
    /// handoff without a second `WakeDetected`. Platform-only; never IPC.
    pub(in crate::mod_host) fn authorize_handoff_capture(
        &mut self,
        mod_id: &str,
        lease: u64,
    ) -> bool {
        if mod_id != WAKE_BARGE_IN_MOD_ID || self.flags.blocks_intents() {
            return false;
        }
        if self.detection.as_ref().is_some_and(|detection| {
            detection.mod_id == mod_id
                && detection.lease == lease
                && detection.state == DetectionState::CaptureRequested
        }) {
            return false;
        }
        let Some(id) = next_intent_id() else {
            self.drop_intent();
            return false;
        };
        self.detection = Some(Detection {
            mod_id: mod_id.into(),
            lease,
            id: id.to_string(),
            timestamp: 0,
            state: DetectionState::CaptureRequested,
        });
        true
    }

    /// Rolls back a handoff capture authorization whose wire write failed.
    pub(in crate::mod_host) fn clear_handoff_capture(&mut self, mod_id: &str, lease: u64) -> bool {
        if self.detection.as_ref().is_some_and(|detection| {
            detection.mod_id == mod_id
                && detection.lease == lease
                && detection.state == DetectionState::CaptureRequested
        }) {
            self.detection = None;
            true
        } else {
            false
        }
    }

    fn drop_intent(&mut self) {
        self.dropped = self.dropped.saturating_add(1);
    }

    // Accept events only from the broker's guarded output, never directly from an IPC caller.
    pub(in crate::mod_host) fn handle(
        &mut self,
        mod_id: &str,
        event: ModToHost,
        mut capture: impl FnMut() -> bool,
    ) {
        let lease = match &event {
            ModToHost::WakeDetected { lease, .. }
            | ModToHost::ProposeTranscript { lease, .. }
            | ModToHost::RequestTurn { lease }
            | ModToHost::CancelOwnRequest { lease } => *lease,
            _ => return,
        };
        if self.flags.blocks_intents() {
            self.drop_intent();
            return;
        }
        let same_detection = self
            .detection
            .as_mut()
            .filter(|d| d.lease == lease && d.mod_id == mod_id);
        if let ModToHost::WakeDetected { ts_ms, .. } = event {
            if same_detection
                .is_some_and(|d| d.timestamp == ts_ms || d.state != DetectionState::Proposed)
            {
                self.drop_intent();
                return;
            }
            let Some(id) = next_intent_id() else {
                self.drop_intent();
                return;
            };
            let mut detection = Detection {
                mod_id: mod_id.into(),
                lease,
                id: id.to_string(),
                timestamp: ts_ms,
                state: DetectionState::Detected,
            };
            detection.state = if capture() {
                DetectionState::CaptureRequested
            } else {
                DetectionState::Proposed
            };
            self.detection = Some(detection);
            return;
        }
        let Some(detection) =
            same_detection.filter(|d| d.state == DetectionState::CaptureRequested)
        else {
            self.drop_intent();
            return;
        };
        let cancelled = matches!(&event, ModToHost::CancelOwnRequest { .. });
        detection.state = if cancelled {
            DetectionState::Cancelled
        } else {
            DetectionState::Proposed
        };
        match event {
            ModToHost::ProposeTranscript {
                text, confidence, ..
            } => self.sink.accepted(Intent {
                id: detection.id.clone(),
                mod_id: mod_id.into(),
                lease,
                text,
                confidence,
            }),
            ModToHost::RequestTurn { .. } => self.sink.turn_requested(TurnRequested {
                mod_id: mod_id.into(),
                lease,
            }),
            ModToHost::CancelOwnRequest { .. } => {}
            _ => unreachable!("only current conversation intents reach the detection"),
        }
        if cancelled {
            // A cancellation while the capture was in flight rotates the epoch.
            self.capture_invalidation = Some((mod_id.into(), lease));
        }
    }
}

/// Ordered intent collector for the runtime owner's outbox. The main window
/// receives these only after the slot lock is released, in the same order the
/// broker emitted them.
#[derive(Default)]
pub(in crate::mod_host) struct IntentBuffer(Vec<Intent>);

impl ConversationSink for IntentBuffer {
    fn accepted(&mut self, intent: Intent) {
        self.0.push(intent);
    }

    fn turn_requested(&mut self, _: TurnRequested) {}
}

impl Facade<IntentBuffer> {
    pub(in crate::mod_host) fn take_intents(&mut self) -> Vec<Intent> {
        std::mem::take(&mut self.sink.0)
    }
}

#[cfg(target_os = "linux")]
impl<S: ConversationSink> Facade<S> {
    // I6b supplies this event feed and ordered flag changes from ConversationState.
    pub(super) fn drive(
        &mut self,
        broker: &mut super::broker::Broker<'_>,
        worker: &mut super::supervisor::Supervisor<'_>,
        now: std::time::Instant,
    ) -> Result<(), super::broker::Error> {
        let id = worker.broker_id().to_owned();
        // Publish confirmation before syncing voice or admitting revoke acks.
        broker.hold_resume(self.flags.confirmation_pending);
        broker.sync_tts(&id, worker, self.flags.speaking, now)?;
        if let Some(lease) = self.take_capture_invalidation_for(&id) {
            // The guard or cancellation killed the capture: rotate the epoch so a
            // late transcript of the old epoch can never be admitted.
            broker.invalidate_capture(&id, worker, lease, now)?;
        }
        for event in broker.drive(worker, now)? {
            let wake_only = broker.wake_only_epoch(&id).is_some_and(|epoch| {
                matches!(&event, ModToHost::WakeDetected { lease, .. } if *lease == epoch)
            });
            if wake_only {
                self.handle_wake_only(&id, event);
            } else {
                self.handle(&id, event, || broker.capture(&id, worker).is_ok());
            }
        }
        Ok(())
    }
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;

    #[derive(Default)]
    struct Sink {
        accepted: Vec<Intent>,
        requested: Vec<TurnRequested>,
    }
    impl ConversationSink for Sink {
        fn accepted(&mut self, intent: Intent) {
            self.accepted.push(intent);
        }
        fn turn_requested(&mut self, request: TurnRequested) {
            self.requested.push(request);
        }
    }

    fn wake(lease: u64, ts_ms: u64) -> ModToHost {
        ModToHost::WakeDetected {
            lease,
            engine: "fixture".into(),
            score: 0.5,
            ts_ms,
        }
    }

    fn speaking() -> ConversationFlags {
        ConversationFlags {
            speaking: true,
            confirmation_pending: false,
        }
    }

    fn transcript(lease: u64) -> ModToHost {
        ModToHost::ProposeTranscript {
            lease,
            text: "  hola\nqué tal  ".into(),
            confidence: 0.75,
        }
    }

    #[test]
    fn synthetic_worker_capture_tts_and_capabilities_use_the_real_pipe_chain() {
        use super::super::{
            broker::{Broker, Port, RELEASE_TIMEOUT},
            launcher::tests::Fixture,
            protocol::HostToMod,
            supervisor::{State, Supervisor, Timing},
        };
        use std::time::{Duration, Instant};
        for authorized in [true, false] {
            let mut f = Fixture::new();
            f.manifest.capabilities.push("status.publish".into());
            if authorized {
                f.manifest.capabilities.push("conversation.intent".into());
            }
            let mut worker =
                Supervisor::new(&f.manifest, &f.package, &f.data, false, Timing::default());
            worker.launcher = Some(Box::new(|gen, timeout| {
                f.start_generation(
                    if authorized {
                        "conversation"
                    } else {
                        "conversation-denied"
                    },
                    gen,
                    timeout,
                )
            }));
            worker.start().unwrap();
            let id = worker.broker_id().to_owned();
            let mut broker = Broker::new(false, RELEASE_TIMEOUT);
            let mut facade = Facade::new(Sink::default());
            assert_eq!(
                broker
                    .acquire(&id, &mut worker, "default", 16_000, Instant::now())
                    .unwrap(),
                1
            );
            let deadline = Instant::now() + Duration::from_secs(3);
            while Instant::now() < deadline {
                facade
                    .drive(&mut broker, &mut worker, Instant::now())
                    .unwrap();
                if worker.state() == State::Crashed || facade.dropped() == 1 {
                    break;
                }
                std::thread::yield_now();
            }
            if !authorized {
                assert_eq!(worker.last_failure.unwrap().code(), "E_CAPABILITY");
                assert!(facade.sink.accepted.is_empty());
                f.assert_reaped();
                continue;
            }
            assert_eq!(facade.dropped(), 1);
            assert_eq!(facade.sink.accepted.len(), 1);
            facade.set_flags(ConversationFlags {
                speaking: true,
                confirmation_pending: false,
            });
            facade
                .drive(&mut broker, &mut worker, Instant::now())
                .unwrap();
            worker.send(HostToMod::Ping { nonce: 123 }).unwrap(); // Fence the fixture's ack after the revoke write.
            let deadline = Instant::now() + Duration::from_secs(2);
            while broker.state(None) != super::super::broker::AudioState::TtsSuspended {
                assert!(
                    Instant::now() < deadline,
                    "expected TTS revoke acknowledgment"
                );
                facade
                    .drive(&mut broker, &mut worker, Instant::now())
                    .unwrap();
                std::thread::yield_now();
            }
            assert_eq!(facade.sink.accepted.len(), 1);
            assert!(facade.sink.requested.is_empty());
            facade.set_flags(ConversationFlags::default());
            let deadline = Instant::now() + Duration::from_secs(3);
            while facade.sink.accepted.len() == 1 {
                assert!(
                    Instant::now() < deadline,
                    "new epoch did not emit a transcript"
                );
                facade
                    .drive(&mut broker, &mut worker, Instant::now())
                    .unwrap();
                std::thread::yield_now();
            }
            assert_eq!(facade.sink.accepted[0].text, "  synthetic transcript  ");
            assert_eq!(
                facade
                    .sink
                    .accepted
                    .iter()
                    .map(|intent| intent.lease)
                    .collect::<Vec<_>>(),
                [1, 2]
            );
            worker.stop().unwrap();
            f.assert_reaped();
        }
    }

    #[test]
    fn each_wake_captures_and_emits_at_most_one_exact_intent() {
        let mut facade = Facade::new(Sink::default());
        let mut captures = 0;
        let mut capture = || {
            captures += 1;
            true
        };
        for event in [
            wake(7, 1),
            transcript(7),
            transcript(7),
            ModToHost::RequestTurn { lease: 7 },
            wake(7, 2),
            transcript(7),
        ] {
            facade.handle("fixture.worker", event, &mut capture);
        }
        assert_eq!(captures, 2);
        assert_eq!(facade.dropped(), 2);
        let intents = facade.sink.accepted;
        assert_eq!(intents.len(), 2);
        assert_ne!(intents[0].id, intents[1].id);
        assert_eq!(intents[0].mod_id, "fixture.worker");
        assert_eq!(intents[0].lease, 7);
        assert_eq!(intents[0].text, "  hola\nqué tal  ");
        assert_eq!(intents[0].confidence, 0.75);
        assert!(facade.sink.requested.is_empty());
    }

    #[test]
    fn voice_or_confirmation_blocks_capture_and_cannot_replay_a_transcript() {
        for flags in [
            ConversationFlags {
                speaking: true,
                confirmation_pending: false,
            },
            ConversationFlags {
                speaking: false,
                confirmation_pending: true,
            },
        ] {
            let mut facade = Facade::new(Sink::default());
            facade.handle("fixture.worker", wake(7, 1), || true);
            facade.set_flags(flags);
            facade.handle("fixture.worker", wake(7, 2), || panic!("blocked capture"));
            facade.handle("fixture.worker", transcript(7), || {
                panic!("capture from transcript")
            });
            facade.set_flags(ConversationFlags::default());
            facade.handle("fixture.worker", transcript(7), || {
                panic!("capture from transcript")
            });
            assert_eq!(facade.dropped(), 3);
            assert!(facade.sink.accepted.is_empty());
        }
    }

    #[test]
    fn rejected_capture_or_cancellation_does_not_admit_text() {
        let mut facade = Facade::new(Sink::default());
        facade.handle("fixture.worker", wake(7, 1), || false);
        facade.handle("fixture.worker", transcript(7), || {
            panic!("capture from transcript")
        });
        facade.handle("fixture.worker", wake(7, 2), || true);
        facade.handle(
            "fixture.worker",
            ModToHost::CancelOwnRequest { lease: 7 },
            || false,
        );
        facade.handle("fixture.worker", transcript(7), || {
            panic!("capture after cancellation")
        });
        assert!(facade.sink.accepted.is_empty());
    }

    #[test]
    fn a_cancelled_epoch_cannot_reopen_or_deliver_inside_the_same_batch() {
        let mut facade = Facade::new(Sink::default());
        let captures = std::cell::Cell::new(0);
        let mut capture = || {
            captures.set(captures.get() + 1);
            true
        };
        facade.handle("fixture.worker", wake(7, 1), &mut capture);
        // The broker's drained batch can still hand over the rest of the epoch.
        for event in [
            ModToHost::CancelOwnRequest { lease: 7 },
            transcript(7),
            wake(7, 2),
            transcript(7),
            ModToHost::RequestTurn { lease: 7 },
        ] {
            facade.handle("fixture.worker", event, &mut capture);
        }
        assert_eq!(captures.get(), 1, "a cancelled epoch reopened its capture");
        assert!(facade.sink.accepted.is_empty(), "{:?}", facade.sink.accepted);
        assert!(facade.sink.requested.is_empty());
        // A guard after the cancellation must not clear the cancelled epoch.
        facade.set_flags(ConversationFlags {
            speaking: true,
            confirmation_pending: false,
        });
        facade.set_flags(ConversationFlags::default());
        facade.handle("fixture.worker", wake(7, 3), &mut capture);
        facade.handle("fixture.worker", transcript(7), &mut capture);
        assert_eq!(captures.get(), 1);
        assert!(facade.sink.accepted.is_empty());
        // A later granted epoch is not blocked by the cancelled one.
        facade.handle("fixture.worker", wake(8, 4), &mut capture);
        facade.handle("fixture.worker", transcript(8), &mut capture);
        assert_eq!(captures.get(), 2);
        assert_eq!(facade.sink.accepted.len(), 1);
        assert_eq!(facade.sink.accepted[0].lease, 8);
    }

    #[test]
    fn a_turn_request_is_notice_only_and_spends_the_detection() {
        let mut facade = Facade::new(Sink::default());
        facade.handle("fixture.worker", wake(7, 1), || true);
        facade.handle(
            "fixture.worker",
            ModToHost::RequestTurn { lease: 7 },
            || panic!("turn request must not capture"),
        );
        facade.handle("fixture.worker", transcript(7), || false);
        assert!(facade.sink.accepted.is_empty());
        assert_eq!(
            facade.sink.requested,
            [TurnRequested {
                mod_id: "fixture.worker".into(),
                lease: 7
            }]
        );
        assert_eq!(facade.dropped(), 1);
    }

    #[test]
    fn a_new_lease_cannot_reuse_another_leases_detection() {
        let mut facade = Facade::new(Sink::default());
        facade.handle("fixture.worker", wake(7, 1), || true);
        facade.handle("fixture.worker", transcript(8), || false);
        facade.handle("other.worker", transcript(7), || false);
        assert!(facade.sink.accepted.is_empty());
        assert_eq!(facade.dropped(), 2);
    }

    #[test]
    fn a_cancelled_or_guarded_capture_rejects_the_old_epoch_and_admits_a_new_one() {
        use super::super::{
            broker::{AudioState, Broker, Port, RELEASE_TIMEOUT},
            launcher::tests::Fixture,
            protocol::HostToMod,
            supervisor::{Supervisor, Timing},
        };
        use std::time::{Duration, Instant};
        // Acknowledge the STT revoke while the guard is still active. The
        // cancellation case acknowledges at once without a guard.
        for (mode, guard) in [
            ("conversation-cancel", false),
            ("conversation-guard", true),
        ] {
            let mut f = Fixture::new();
            f.manifest.capabilities.push("status.publish".into());
            f.manifest.capabilities.push("conversation.intent".into());
            let mut worker =
                Supervisor::new(&f.manifest, &f.package, &f.data, false, Timing::default());
            let fixture = &f;
            worker.launcher = Some(Box::new(move |generation, timeout| {
                fixture.start_generation(mode, generation, timeout)
            }));
            worker.start().unwrap();
            let id = worker.broker_id().to_owned();
            let mut broker = Broker::new(false, RELEASE_TIMEOUT);
            let mut facade = Facade::new(Sink::default());
            assert_eq!(
                broker.acquire_v0(&id, &mut worker, Instant::now()).unwrap(),
                1,
                "{mode}"
            );
            let deadline = Instant::now() + Duration::from_secs(3);
            while broker.state(None) != AudioState::Capturing {
                assert!(Instant::now() < deadline, "{mode}: capture never started");
                facade
                    .drive(&mut broker, &mut worker, Instant::now())
                    .unwrap();
                std::thread::yield_now();
            }
            if guard {
                facade.set_flags(ConversationFlags {
                    speaking: false,
                    confirmation_pending: true,
                });
                // This tick writes the STT revoke; the old owner keeps the slot.
                facade
                    .drive(&mut broker, &mut worker, Instant::now())
                    .unwrap();
                worker.send(HostToMod::Ping { nonce: 1 }).unwrap();
                let deadline = Instant::now() + Duration::from_secs(3);
                while broker.state(None) == AudioState::Capturing {
                    assert!(Instant::now() < deadline, "the guard revoke was not acknowledged");
                    facade
                        .drive(&mut broker, &mut worker, Instant::now())
                        .unwrap();
                    std::thread::yield_now();
                }
                assert_eq!(broker.state(None), AudioState::Idle);
                assert!(facade.sink.accepted.is_empty());
                assert!(
                    !broker.invalidate_capture(&id, &mut worker, 2, Instant::now()).unwrap(),
                    "the broker granted epoch 2 before the guard cleared"
                );
                facade.set_flags(ConversationFlags::default());
            }
            let deadline = Instant::now() + Duration::from_secs(3);
            while facade.sink.accepted.is_empty() {
                assert!(
                    Instant::now() < deadline,
                    "{mode}: the new epoch emitted no transcript"
                );
                facade
                    .drive(&mut broker, &mut worker, Instant::now())
                    .unwrap();
                std::thread::yield_now();
            }
            assert_eq!(facade.sink.accepted.len(), 1, "{mode}");
            assert_eq!(facade.sink.accepted[0].lease, 2, "{mode}");
            assert!(
                facade.sink.accepted[0].id.parse::<u64>().is_ok_and(|id| id > 1),
                "{mode}: the id keeps its decimal string shape"
            );
            assert_eq!(
                facade.sink.accepted[0].text, "  synthetic transcript  ",
                "{mode}"
            );
            assert!(facade.sink.requested.is_empty(), "{mode}");
            worker.stop().unwrap();
            f.assert_reaped();
        }
    }

    #[test]
    fn an_invalidation_for_one_worker_survives_another_workers_drive() {
        use super::super::{
            broker::{AudioState, Broker, Port, RELEASE_TIMEOUT},
            launcher::tests::Fixture,
            protocol::HostToMod,
            supervisor::{Supervisor, Timing},
        };
        use std::time::{Duration, Instant};
        let mut f = Fixture::new();
        f.manifest.capabilities.push("status.publish".into());
        f.manifest.capabilities.push("conversation.intent".into());
        let mut owner = Supervisor::new(&f.manifest, &f.package, &f.data, false, Timing::default());
        let fixture = &f;
        owner.launcher = Some(Box::new(move |generation, timeout| {
            fixture.start_generation("conversation-guard", generation, timeout)
        }));
        owner.start().unwrap();
        let id = owner.broker_id().to_owned();
        // A second worker rotates through the same broker drive but owns no capture.
        let mut second = Fixture::new();
        second.manifest.id = "other.worker".into();
        let mut other = Supervisor::new(
            &second.manifest,
            &second.package,
            &second.data,
            false,
            Timing::default(),
        );
        let mut broker = Broker::new(false, RELEASE_TIMEOUT);
        let mut facade = Facade::new(Sink::default());
        assert_eq!(broker.acquire_v0(&id, &mut owner, Instant::now()).unwrap(), 1);
        let deadline = Instant::now() + Duration::from_secs(3);
        while broker.state(Some(&id)) != AudioState::Capturing {
            assert!(Instant::now() < deadline, "capture never started");
            facade.drive(&mut broker, &mut owner, Instant::now()).unwrap();
            std::thread::yield_now();
        }
        // The guard is set and cleared before the drive that applies it.
        facade.set_flags(ConversationFlags { speaking: false, confirmation_pending: true });
        facade.set_flags(ConversationFlags::default());
        let deadline = Instant::now() + Duration::from_secs(3);
        while facade.sink.accepted.is_empty() {
            assert!(Instant::now() < deadline, "the capture never rotated");
            // The foreign worker drives first and must not consume the
            // invalidation that belongs to the owner's epoch.
            facade.drive(&mut broker, &mut other, Instant::now()).unwrap();
            facade.drive(&mut broker, &mut owner, Instant::now()).unwrap();
            // The fixture acknowledges the revoke on the next ping, so the ack
            // always follows the revoke write in the pipe.
            owner.send(HostToMod::Ping { nonce: 1 }).unwrap();
            std::thread::sleep(Duration::from_millis(1));
        }
        assert_eq!((facade.sink.accepted.len(), facade.sink.accepted[0].lease), (1, 2));
        assert_eq!(facade.sink.accepted[0].text, "  synthetic transcript  ");
        owner.stop().unwrap();
        f.assert_reaped();
    }

    #[test]
    fn only_an_in_flight_capture_is_invalidated_by_a_guard_or_cancellation() {
        let mut facade = Facade::new(Sink::default());
        facade.handle("fixture.worker", wake(7, 1), || true);
        assert_eq!(facade.take_capture_invalidation_for("fixture.worker"), None);
        facade.set_flags(ConversationFlags {
            speaking: false,
            confirmation_pending: true,
        });
        assert_eq!(facade.take_capture_invalidation_for("fixture.worker"), Some(7));
        assert_eq!(facade.take_capture_invalidation_for("fixture.worker"), None);
        facade.set_flags(ConversationFlags::default());
        facade.handle("fixture.worker", wake(7, 2), || true);
        // A cancellation for another lease never rotates the capture in flight.
        facade.handle(
            "fixture.worker",
            ModToHost::CancelOwnRequest { lease: 8 },
            || false,
        );
        assert_eq!(facade.take_capture_invalidation_for("fixture.worker"), None);
        facade.handle(
            "fixture.worker",
            ModToHost::CancelOwnRequest { lease: 7 },
            || false,
        );
        assert_eq!(facade.take_capture_invalidation_for("fixture.worker"), Some(7));
        // A cancellation retires that epoch; a later granted epoch is normal.
        facade.handle("fixture.worker", wake(8, 3), || true);
        facade.handle("fixture.worker", transcript(8), || {
            panic!("capture from transcript")
        });
        // A guard after the transcript holds nothing in flight.
        facade.set_flags(ConversationFlags {
            speaking: true,
            confirmation_pending: false,
        });
        assert_eq!(facade.take_capture_invalidation_for("fixture.worker"), None);
        assert_eq!(facade.sink.accepted.len(), 1);
    }

    #[test]
    fn wake_only_notice_is_typed_one_shot_and_never_an_intent() {
        let mut facade = Facade::new(Sink::default());
        facade.set_flags(speaking());
        facade.handle_wake_only(WAKE_BARGE_IN_MOD_ID, wake(7, 11));
        assert_eq!(
            facade.take_wake_barge_in(),
            Some(WakeBargeInNotice {
                mod_id: WAKE_BARGE_IN_MOD_ID.into(),
                lease: 7,
                ts_ms: 11,
            })
        );
        assert_eq!(facade.take_wake_barge_in(), None);
        // One-shot for the whole playback: duplicates never create a second notice.
        facade.handle_wake_only(WAKE_BARGE_IN_MOD_ID, wake(7, 12));
        assert_eq!(facade.take_wake_barge_in(), None);
        // Another mod and a non-speaking phase can never fill the slot.
        facade.handle_wake_only("other.worker", wake(8, 13));
        assert_eq!(facade.take_wake_barge_in(), None);
        facade.set_flags(ConversationFlags::default());
        facade.handle_wake_only(WAKE_BARGE_IN_MOD_ID, wake(9, 14));
        assert_eq!(facade.take_wake_barge_in(), None);
        // A new playback begins a fresh one-shot, and leaving playback clears it.
        facade.set_flags(speaking());
        facade.handle_wake_only(WAKE_BARGE_IN_MOD_ID, wake(10, 15));
        assert_eq!(
            facade.take_wake_barge_in().map(|notice| (notice.lease, notice.ts_ms)),
            Some((10, 15))
        );
        facade.handle_wake_only(WAKE_BARGE_IN_MOD_ID, wake(11, 16));
        facade.set_flags(ConversationFlags::default());
        assert_eq!(facade.take_wake_barge_in(), None);
        assert!(facade.sink.accepted.is_empty());
        assert!(facade.sink.requested.is_empty());
    }

    #[test]
    fn wake_only_notice_is_refused_and_cleared_by_confirmation_without_replay() {
        let mut facade = Facade::new(Sink::default());
        facade.set_flags(speaking());
        facade.handle_wake_only(WAKE_BARGE_IN_MOD_ID, wake(7, 11));
        facade.set_flags(ConversationFlags {
            speaking: true,
            confirmation_pending: true,
        });
        assert_eq!(facade.take_wake_barge_in(), None);
        facade.handle_wake_only(WAKE_BARGE_IN_MOD_ID, wake(8, 12));
        assert_eq!(facade.take_wake_barge_in(), None);
        // Clearing the confirmation guard never replays the old notice.
        facade.set_flags(speaking());
        assert_eq!(facade.take_wake_barge_in(), None);
        facade.handle_wake_only(WAKE_BARGE_IN_MOD_ID, wake(9, 13));
        assert_eq!(facade.take_wake_barge_in().map(|notice| notice.lease), Some(9));
        assert!(facade.sink.accepted.is_empty());
        assert!(facade.sink.requested.is_empty());
    }

    #[test]
    fn wake_handoff_authorizes_one_exact_epoch_without_wake_detection() {
        let mut facade = Facade::new(Sink::default());
        assert!(facade.authorize_handoff_capture(WAKE_BARGE_IN_MOD_ID, 2));
        assert!(!facade.authorize_handoff_capture(WAKE_BARGE_IN_MOD_ID, 2));
        facade.handle(WAKE_BARGE_IN_MOD_ID, transcript(9), || {
            panic!("capture from transcript")
        });
        facade.handle(WAKE_BARGE_IN_MOD_ID, transcript(2), || {
            panic!("capture from transcript")
        });
        facade.handle(WAKE_BARGE_IN_MOD_ID, transcript(2), || {
            panic!("capture from transcript")
        });
        assert_eq!(facade.sink.accepted.len(), 1);
        assert_eq!(facade.sink.accepted[0].lease, 2);
        assert_eq!(facade.sink.accepted[0].mod_id, WAKE_BARGE_IN_MOD_ID);
        assert_eq!(facade.dropped(), 2);
        facade.set_flags(speaking());
        assert!(!facade.authorize_handoff_capture(WAKE_BARGE_IN_MOD_ID, 3));
        facade.set_flags(ConversationFlags::default());
        assert!(facade.authorize_handoff_capture(WAKE_BARGE_IN_MOD_ID, 3));
        assert!(facade.clear_handoff_capture(WAKE_BARGE_IN_MOD_ID, 3));
        assert!(!facade.clear_handoff_capture(WAKE_BARGE_IN_MOD_ID, 3));
        assert!(facade.authorize_handoff_capture(WAKE_BARGE_IN_MOD_ID, 3));
        facade.handle(WAKE_BARGE_IN_MOD_ID, transcript(3), || {
            panic!("capture from transcript")
        });
        assert_eq!(facade.sink.accepted.len(), 2);
        assert_eq!(facade.sink.accepted[1].lease, 3);
    }
}
