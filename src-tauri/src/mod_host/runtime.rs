//! Thin authenticated Tauri adapter around the single-writer mod host.
//!
//! The adapter derives the caller from the actual `WebviewWindow` label and its
//! local app origin before any candidate file is opened. Only the main window
//! may administer; every trusted window may read the limited bubble projection.
//! Mutations are serialized by the host mutex and committed revisions are
//! published as revision-only invalidations.

use super::{
    companion::{CompanionStatus, CompanionWarning, RoleValue},
    host::{BubbleView, DocumentChallenge, DocumentGeneration, DocumentReady, Host, RecordWrite, Snapshot, TurnToken, TurnWindow},
    import::Candidate,
    manifest::{CompanionRole, ModKind, Setting, UiSpec},
    process::runtime::{
        ProcessRuntime, ProcessStatus, ProcessView, Reserved, Settled, PROCESS_EVENT,
    },
    records::Record,
    screen::Screen,
    store::RecordsLoad,
    trust,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{BTreeMap, VecDeque},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc, Arc, Mutex,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{Emitter, EventTarget, Manager, Url};

const UNAUTHORIZED: &str = "E_UNAUTHORIZED";
const MOD_UI_ORIGIN: &str = "E_MOD_UI_ORIGIN";
const STORAGE: &str = "E_STORAGE";
const WAKE_STOP: &str = "E_WAKE_STOP";
/// Same bounded lifetime as the broker's T3 wake handoff.
const WAKE_STOP_TIMEOUT: Duration = Duration::from_secs(5);

/// Event delivered only to the one speaking window that owns a trusted wake stop.
pub(crate) const WAKE_STOP_EVENT: &str = "mod-host-wake-stop";

/// Window targeted by a wake-stop notice. It is derived from trusted conversation
/// reports and never from focus.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum WakeStopTarget {
    Main,
    Overlay,
}

impl WakeStopTarget {
    fn label(self) -> &'static str {
        match self {
            Self::Main => "main",
            Self::Overlay => "overlay",
        }
    }

    fn event_target(self) -> EventTarget {
        EventTarget::webview_window(self.label())
    }
}

/// Targeted wake-stop payload. The token is opaque, host-pending and one-shot.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WakeStopEvent {
    pub(crate) token: String,
    pub(crate) playback_generation: u64,
    pub(crate) playback_instance: String,
}

/// Opaque playback identity supplied optionally by trusted conversation reports.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct PlaybackIdentity {
    pub(crate) generation: u64,
    pub(crate) instance: String,
}

const MAX_PLAYBACK_INSTANCE_BYTES: usize = 128;

impl PlaybackIdentity {
    /// Backward-compatible optional identity. Both parts are required while
    /// speaking; zero generation, empty/whitespace/control/non-ASCII or
    /// oversized instances are invalid and never eligible.
    fn parse(generation: Option<u64>, instance: Option<String>) -> Option<Self> {
        let generation = generation?;
        let instance = instance?;
        if generation == 0
            || instance.is_empty()
            || instance.len() > MAX_PLAYBACK_INSTANCE_BYTES
            || !instance.bytes().all(|byte| byte.is_ascii_graphic())
        {
            return None;
        }
        Some(Self {
            generation,
            instance,
        })
    }
}

/// Presence of the optional identity fields on a conversation report. Legacy
/// reports omit both; a partial or malformed pair is invalid, never eligible.
enum ReportedPlayback {
    Missing,
    Invalid,
    Valid(PlaybackIdentity),
}

impl ReportedPlayback {
    fn parse(generation: Option<u64>, instance: Option<String>) -> Self {
        match (generation, instance) {
            (None, None) => Self::Missing,
            (generation, instance) => match PlaybackIdentity::parse(generation, instance) {
                Some(identity) => Self::Valid(identity),
                None => Self::Invalid,
            },
        }
    }
}

static NEXT_WAKE_STOP_TOKEN: AtomicU64 = AtomicU64::new(1);

fn next_wake_stop_token() -> Option<String> {
    let mut current = NEXT_WAKE_STOP_TOKEN.load(Ordering::Relaxed);
    loop {
        if current == u64::MAX {
            return None;
        }
        match NEXT_WAKE_STOP_TOKEN.compare_exchange_weak(
            current,
            current + 1,
            Ordering::Relaxed,
            Ordering::Relaxed,
        ) {
            Ok(_) => return Some(format!("wake-stop-{current}")),
            Err(actual) => current = actual,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct PendingWakeStop {
    token: String,
    window: Role,
    playback: PlaybackIdentity,
    notice: WakeBargeInNotice,
    worker_generation: u64,
    deadline: Instant,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct WakeStopHandoffGuard {
    window: Role,
    playback: PlaybackIdentity,
    notice: WakeBargeInNotice,
    worker_generation: u64,
    deadline: Instant,
}

#[derive(Default)]
struct WakeStopHostState {
    pending: Option<PendingWakeStop>,
    handoff: Option<WakeStopHandoffGuard>,
}

/// Event published after every committed revision. The payload carries only the
/// revision; snapshots are re-read through an authenticated command.
pub(crate) const REVISION_EVENT: &str = "mod-host-revision";

/// Event published when the effective companion revision advances. Its payload
/// carries only the revision; consumers re-read through `mod_host_companion_view`.
pub(crate) const COMPANION_REVISION_EVENT: &str = "mod-host-companion-revision";

/// The real main webview plus the embedded app origins (and the configured dev
/// server in debug builds). A request-supplied label never participates here.
#[derive(Clone, Debug, Default)]
pub(crate) struct OriginPolicy {
    origins: Vec<Origin>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Origin {
    scheme: String,
    host: String,
    port: Option<u16>,
}

impl OriginPolicy {
    pub(crate) fn from_config(config: &tauri::Config) -> Self {
        let mut origins: Vec<Origin> = [
            "tauri://localhost",
            "http://tauri.localhost",
            "https://tauri.localhost",
        ]
        .into_iter()
        .filter_map(Origin::parse)
        .collect();
        if cfg!(debug_assertions) {
            if let Some(dev_url) = config.build.dev_url.as_ref() {
                origins.push(Origin::from_url(dev_url));
            }
        }
        origins.dedup();
        Self { origins }
    }

    #[cfg(test)]
    pub(crate) fn for_tests(origins: &[&str]) -> Self {
        Self {
            origins: origins
                .iter()
                .map(|origin| Origin::parse(origin).expect("valid test origin"))
                .collect(),
        }
    }

    fn allows(&self, url: &Url) -> bool {
        url.username().is_empty()
            && url.password().is_none()
            && self.origins.contains(&Origin::from_url(url))
    }
}

/// Whether `url` belongs to the read-only mod UI custom protocol.
///
/// Tauri exposes custom schemes as `modora-mod://…` on Linux/macOS and as
/// `http://modora-mod.localhost/…` on Windows/Android WebView2. Both forms
/// belong to mod-supplied UI documents, which must never reach mod-host
/// commands. Matches any scheme for the exact `modora-mod.localhost` host
/// (any port, case-insensitive) and the `modora-mod:` scheme itself; lookalike
/// hosts such as `modora-mod.localhost.evil.com` are not matched.
///
/// This is defense in depth. Tauri commands only receive the top-level
/// `WebviewWindow` URL; the frame URL of an invoking iframe is not exposed to
/// command handlers by Tauri 2.12.2 (`InvokeRequest.url` is consumed internally
/// for ACL resolution only). The guard therefore rejects a webview that has
/// navigated to the mod UI scheme and, on WebView2 where subframes may inherit
/// the IPC scripts, any call whose observed top-level URL is the mod UI origin.
/// Primary isolation remains the strict CSP served by the `modora-mod` protocol
/// (`connect-src 'none'`) together with the app's `frame-src` allowlist.
fn is_mod_ui_origin(url: &Url) -> bool {
    url.scheme().eq_ignore_ascii_case("modora-mod")
        || url
            .host_str()
            .is_some_and(|host| host.eq_ignore_ascii_case("modora-mod.localhost"))
}

impl Origin {
    fn parse(value: &str) -> Option<Self> {
        Url::parse(value).ok().map(|url| Self::from_url(&url))
    }

    fn from_url(url: &Url) -> Self {
        Self {
            scheme: url.scheme().to_owned(),
            host: url.host_str().unwrap_or_default().to_ascii_lowercase(),
            port: url.port(),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Role {
    Main,
    Overlay,
    Other,
}

/// Authenticated caller for one command invocation.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Caller {
    role: Role,
}

impl Caller {
    pub(crate) fn authenticate(
        window: &tauri::WebviewWindow,
        policy: &OriginPolicy,
    ) -> Result<Self, &'static str> {
        let url = window.url().map_err(|_| UNAUTHORIZED)?;
        Self::from_parts(window.label(), &url, policy)
    }

    pub(crate) fn from_parts(
        label: &str,
        url: &Url,
        policy: &OriginPolicy,
    ) -> Result<Self, &'static str> {
        if is_mod_ui_origin(url) {
            return Err(MOD_UI_ORIGIN);
        }
        if !policy.allows(url) {
            return Err(UNAUTHORIZED);
        }
        let role = match label {
            "main" => Role::Main,
            "overlay" => Role::Overlay,
            _ => Role::Other,
        };
        Ok(Self { role })
    }

    #[cfg(test)]
    pub(crate) fn role(self) -> Role {
        self.role
    }

    fn require_main(self) -> Result<(), &'static str> {
        if self.role == Role::Main {
            Ok(())
        } else {
            Err(UNAUTHORIZED)
        }
    }
}

fn caller_turn_window(caller: Caller) -> Result<TurnWindow, &'static str> {
    match caller.role {
        Role::Main => Ok(TurnWindow::Main),
        Role::Overlay => Ok(TurnWindow::Overlay),
        Role::Other => Err(UNAUTHORIZED),
    }
}

fn turn_window_for_label(label: &str) -> Option<TurnWindow> {
    match label {
        "main" => Some(TurnWindow::Main),
        "overlay" => Some(TurnWindow::Overlay),
        _ => None,
    }
}

/// Limited read available to overlay and other trusted app webviews.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BubbleProjection {
    pub(crate) revision: u64,
    pub(crate) bubble: BubbleView,
}

/// Minimal effective companion view for trusted windows: overlay receives only
/// `revision`, `roles` and `warnings`; main adds limited `owner`, `status` and
/// `provenance`. Source, digests, capabilities, paths and raw records never serialize here.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CompanionView {
    pub(crate) revision: u64,
    pub(crate) roles: Option<BTreeMap<CompanionRole, Option<RoleValue>>>,
    pub(crate) warnings: Vec<CompanionWarning>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) owner: Option<Option<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) provenance: Option<Option<trust::ApprovalKind>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) status: Option<CompanionStatus>,
}

/// Preview of the exact bytes at an import path, before approval or update.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CandidateView {
    pub(crate) id: String,
    pub(crate) version: String,
    pub(crate) digest: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) kind: Option<ModKind>,
    pub(crate) capabilities: Vec<String>,
    pub(crate) exclusive: bool,
    pub(crate) requires_consent: bool,
    pub(crate) settings_schema: BTreeMap<String, Setting>,
}

/// Declared screen and its stored records. `nextId` is host bookkeeping and
/// never leaves the process, and `draft` carries the declared defaults so the
/// client can seed a new record without inventing one.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ScreenView {
    pub(crate) screen: Screen,
    pub(crate) records: Vec<Record>,
    pub(crate) selection: Option<String>,
    pub(crate) revision: u64,
    pub(crate) draft: BTreeMap<String, Value>,
    /// An incompatible document is reported here instead of failing the read:
    /// refusing it would hide the whole screen, while every write keeps
    /// answering `E_DATA_INCOMPATIBLE`.
    pub(crate) problem: Option<String>,
}

/// Invalidation payload. It must never carry package, settings or provenance data.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Invalidation {
    pub(crate) revision: u64,
}

pub(crate) use super::process::facade::ConversationState;
use super::process::facade::{
    ConversationBridge, ConversationFlags, ConversationSink, Intent, TurnRequested,
    WakeBargeInNotice,
};

pub(crate) trait InvalidationSink: Send + Sync {
    fn publish(&self, revision: u64);
    /// Companion effective revision advance; revision-only payload.
    fn companion_revision(&self, _: u64) {}
    /// Runtime projections never bump the registry revision; they are a separate
    /// main-window event.
    fn process(&self, _: &str, _: ProcessView) {}
    /// One accepted conversation intent. It never bumps the registry revision.
    fn intent(&self, _: Intent) {}
    /// One targeted wake-stop notice; false means the delivery failed.
    fn wake_stop(&self, _: WakeStopTarget, _: WakeStopEvent) -> bool {
        true
    }
}

/// The single webview that receives an accepted conversation intent.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum IntentTarget {
    Main,
    Overlay,
}

impl IntentTarget {
    fn label(self) -> &'static str {
        match self {
            Self::Main => "main",
            Self::Overlay => "overlay",
        }
    }

    fn event_target(self) -> EventTarget {
        EventTarget::webview_window(self.label())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct WindowState {
    present: bool,
    visible: bool,
    minimized: bool,
    focused: bool,
}

impl WindowState {
    fn absent() -> Self {
        Self {
            present: false,
            visible: false,
            minimized: false,
            focused: false,
        }
    }

    fn is_chat_candidate(self) -> bool {
        self.present && self.visible && !self.minimized
    }
}

fn window_state(app: &tauri::AppHandle, label: &str) -> WindowState {
    let Some(window) = app.get_webview_window(label) else {
        return WindowState::absent();
    };
    WindowState {
        present: true,
        visible: window.is_visible().unwrap_or(false),
        minimized: window.is_minimized().unwrap_or(false),
        focused: window.is_focused().unwrap_or(false),
    }
}

/// Chooses one visible, non-minimized chat window. A focused candidate wins
/// when both windows are visible; otherwise a visible overlay remains the
/// deliberate fallback because it may be non-focusable or click-through.
/// An existing hidden/minimized main is the last fallback; an absent main yields none.
fn intent_target(main: WindowState, overlay: WindowState) -> Option<IntentTarget> {
    let main_present = main.present;
    let main = main.is_chat_candidate().then_some(main);
    let overlay = overlay.is_chat_candidate().then_some(overlay);
    if main.is_some_and(|window| window.focused) {
        Some(IntentTarget::Main)
    } else if overlay.is_some_and(|window| window.focused) {
        Some(IntentTarget::Overlay)
    } else if overlay.is_some() {
        Some(IntentTarget::Overlay)
    } else if main_present {
        Some(IntentTarget::Main)
    } else {
        None
    }
}

fn deliver_intent<T>(
    main: WindowState,
    overlay: WindowState,
    intent: T,
    mut emit: impl FnMut(IntentTarget, T),
) {
    if let Some(target) = intent_target(main, overlay) {
        emit(target, intent);
    }
}

pub(crate) struct AppEvents {
    app: tauri::AppHandle,
}

impl AppEvents {
    pub(crate) fn new(app: tauri::AppHandle) -> Self {
        Self { app }
    }
}

impl InvalidationSink for AppEvents {
    fn publish(&self, revision: u64) {
        let _ = self.app.emit(REVISION_EVENT, Invalidation { revision });
    }

    fn companion_revision(&self, revision: u64) {
        let _ = self.app.emit(COMPANION_REVISION_EVENT, Invalidation { revision });
    }

    fn process(&self, id: &str, process: ProcessView) {
        #[derive(Clone, Serialize)]
        struct Payload<'a> {
            id: &'a str,
            process: ProcessView,
        }
        let _ = self.app.emit_to(
            "main",
            PROCESS_EVENT,
            Payload {
                id,
                process,
            },
        );
    }

    // Reached from the slot's outbox after the lock is released.
    fn intent(&self, intent: Intent) {
        let main = window_state(&self.app, "main");
        let overlay = window_state(&self.app, "overlay");
        deliver_intent(main, overlay, intent, |target, intent| {
            let _ = self.app.emit_to(target.event_target(), "mod-host-intent", intent);
        });
    }

    fn wake_stop(&self, target: WakeStopTarget, event: WakeStopEvent) -> bool {
        self.app
            .emit_to(target.event_target(), WAKE_STOP_EVENT, event)
            .is_ok()
    }
}

/// Per-window conversation flags and optional playback identity. Each trusted
/// chat window owns only its own slot, so one window's idle report cannot clear
/// the other window's busy state. Identity is ineligible when missing or invalid.
pub(crate) struct ConversationReports {
    inner: ConversationWindowsHandle,
}

type ConversationWindowsHandle = Arc<Mutex<ConversationWindows>>;

impl Default for ConversationReports {
    fn default() -> Self {
        Self {
            inner: Arc::new(Mutex::new(ConversationWindows::default())),
        }
    }
}

#[derive(Default, Clone, Debug, PartialEq, Eq)]
struct WindowConversationReport {
    flags: ConversationFlags,
    playback: Option<PlaybackIdentity>,
}

#[derive(Default, Clone, Debug)]
struct ConversationWindows {
    main: WindowConversationReport,
    overlay: WindowConversationReport,
}

#[derive(Clone, Debug)]
struct WindowReportTransition {
    role: Role,
    previous: WindowConversationReport,
    current: WindowConversationReport,
    cleared: bool,
}

impl WindowReportTransition {
    fn started_new_playback(&self) -> bool {
        self.current.flags.speaking
            && (!self.previous.flags.speaking || self.previous.playback != self.current.playback)
    }
}

impl ConversationWindows {
    fn aggregate(&self) -> ConversationFlags {
        ConversationFlags {
            speaking: self.main.flags.speaking || self.overlay.flags.speaking,
            confirmation_pending: self.main.flags.confirmation_pending
                || self.overlay.flags.confirmation_pending,
        }
    }

    fn report(&self, role: Role) -> Option<&WindowConversationReport> {
        match role {
            Role::Main => Some(&self.main),
            Role::Overlay => Some(&self.overlay),
            Role::Other => None,
        }
    }

    fn report_mut(&mut self, role: Role) -> Option<&mut WindowConversationReport> {
        match role {
            Role::Main => Some(&mut self.main),
            Role::Overlay => Some(&mut self.overlay),
            Role::Other => None,
        }
    }

    fn update(
        &mut self,
        role: Role,
        flags: ConversationFlags,
        playback: ReportedPlayback,
    ) -> WindowReportTransition {
        let previous = self.report(role).cloned().unwrap_or_default();
        let next_playback = match (flags.speaking, playback) {
            (_, ReportedPlayback::Valid(identity)) => Some(identity),
            (true, ReportedPlayback::Missing | ReportedPlayback::Invalid) => None,
            // A legacy stop report omits both optional fields: retain the last
            // identity so a normal stop is distinguishable from a new mount.
            (false, ReportedPlayback::Missing) => previous.playback.clone(),
            (false, ReportedPlayback::Invalid) => None,
        };
        let slot = self.report_mut(role).expect("trusted chat role");
        slot.flags = flags;
        slot.playback = next_playback;
        WindowReportTransition {
            role,
            previous,
            current: slot.clone(),
            cleared: false,
        }
    }

    fn clear(&mut self, role: Role) -> WindowReportTransition {
        let previous = self.report(role).cloned().unwrap_or_default();
        let slot = self.report_mut(role).expect("trusted chat role");
        *slot = WindowConversationReport::default();
        WindowReportTransition {
            role,
            previous,
            current: slot.clone(),
            cleared: true,
        }
    }

    fn speaking_roles(&self) -> Vec<Role> {
        let mut roles = Vec::new();
        if self.main.flags.speaking {
            roles.push(Role::Main);
        }
        if self.overlay.flags.speaking {
            roles.push(Role::Overlay);
        }
        roles
    }

    /// The single currently speaking window with a valid playback identity.
    /// Ambiguity, confirmation and missing/invalid identity yield none.
    fn wake_stop_target(&self) -> Option<(Role, PlaybackIdentity)> {
        if self.aggregate().confirmation_pending {
            return None;
        }
        let speaking = self.speaking_roles();
        if speaking.len() != 1 {
            return None;
        }
        let role = speaking[0];
        let report = self.report(role)?;
        if report.flags.confirmation_pending {
            return None;
        }
        Some((role, report.playback.clone()?))
    }
}

fn chat_role(role: Role) -> Result<Role, &'static str> {
    match role {
        Role::Main | Role::Overlay => Ok(role),
        Role::Other => Err(UNAUTHORIZED),
    }
}

fn label_role(label: &str) -> Option<Role> {
    match label {
        "main" => Some(Role::Main),
        "overlay" => Some(Role::Overlay),
        _ => None,
    }
}

fn wake_stop_target_for(role: Role) -> Option<WakeStopTarget> {
    match role {
        Role::Main => Some(WakeStopTarget::Main),
        Role::Overlay => Some(WakeStopTarget::Overlay),
        Role::Other => None,
    }
}

impl ConversationReports {
    fn lock(&self) -> Result<std::sync::MutexGuard<'_, ConversationWindows>, &'static str> {
        self.inner.lock().map_err(|_| STORAGE)
    }

    fn report(
        &self,
        caller: Caller,
        conversation: &ConversationState,
        flags: ConversationFlags,
    ) -> Result<(), &'static str> {
        let role = chat_role(caller.role)?;
        let aggregate = {
            let mut windows = self.lock()?;
            windows.update(role, flags, ReportedPlayback::Missing);
            windows.aggregate()
        };
        conversation.report(aggregate);
        Ok(())
    }

    fn clear_window(&self, label: &str, conversation: &ConversationState) {
        let Some(role) = label_role(label) else {
            return;
        };
        let aggregate = match self.lock() {
            Ok(mut windows) => {
                windows.clear(role);
                windows.aggregate()
            }
            Err(_) => return,
        };
        conversation.report(aggregate);
    }
}

pub(crate) fn clear_conversation_window(app: &tauri::AppHandle, label: &str) {
    let Some(reports) = app.try_state::<ConversationReports>() else {
        return;
    };
    let Some(conversation) = app.try_state::<ConversationState>() else {
        return;
    };
    if let Some(state) = app.try_state::<ModHostState>() {
        clear_conversation_window_at(label, &reports, &conversation, &state, Instant::now());
    } else {
        reports.clear_window(label, &conversation);
    }
}

impl ConversationSink for AppEvents {
    fn accepted(&mut self, intent: Intent) {
        // One payload definition; the runtime path reaches it through the outbox.
        self.intent(intent);
    }

    fn turn_requested(&mut self, _: TurnRequested) {
        // The STT hand-off is defined but not executed in v0.
    }
}

/// Ordered, non-blocking hand-off of conversation flags into the runtime owner.
#[derive(Default)]
pub(crate) struct ConversationMailbox(Mutex<VecDeque<ConversationFlags>>);

impl ConversationMailbox {
    /// Every change in call order, including a guard already cleared again.
    fn drain(&self) -> Vec<ConversationFlags> {
        match self.0.lock() {
            Ok(mut pending) => pending.drain(..).collect(),
            Err(_) => Vec::new(),
        }
    }
}

impl ConversationBridge for Arc<ConversationMailbox> {
    fn flags_changed(&self, flags: ConversationFlags) {
        if let Ok(mut pending) = self.0.lock() {
            pending.push_back(flags);
        }
    }
}

/// Connects the Tauri-managed conversation state to the runtime owner. The
/// current flags are seeded into the ordered mailbox before the single enable,
/// so no tick can grant before the first flags are visible. The bridge callback
/// only enqueues and never locks the slot.
pub(crate) fn attach_conversation(state: &ModHostState, conversation: &ConversationState) {
    conversation.attach(Box::new(Arc::clone(&state.conversation)));
    // A poisoned slot stays dormant: without the enable no worker is granted.
    if let Ok(mut slot) = state.inner.lock() {
        slot.process.enable();
    }
}

struct Slot {
    host: Option<Host>,
    process: ProcessRuntime,
    startup_error: Option<&'static str>,
    events: Outbox,
    wake_stop: WakeStopHostState,
    shutting_down: bool,
}

/// Ordered notifications awaiting the one elected drainer. Appending and
/// electing happen under the slot lock to preserve commit and observation order.
#[derive(Default)]
struct Outbox {
    pending: Vec<Notification>,
    draining: bool,
}

enum Notification {
    Revision(u64),
    CompanionRevision(u64),
    Process(String, ProcessView),
    Intent(Intent),
    WakeStop(WakeStopTarget, WakeStopEvent),
}

/// Tick cadence for automatic restarts and health. Tests advance the same path
/// explicitly instead of depending on wall-clock scheduling.
#[cfg(test)]
const TICK_INTERVAL: Duration = Duration::from_secs(3_600);
#[cfg(not(test))]
const TICK_INTERVAL: Duration = Duration::from_millis(100);

/// A launch that left the slot lock settles inside the 5 s supervisor
/// handshake plus its kill and reap; shutdown waits at most this long.
const LAUNCH_SETTLE_BOUND: Duration = Duration::from_secs(10);

struct Ticker {
    cancel: mpsc::Sender<()>,
    handle: JoinHandle<()>,
}

/// Tauri-managed runtime state. A host that cannot open leaves Core usable and
/// reports the startup error from every host command instead of failing setup.
pub(crate) struct ModHostState {
    inner: Arc<Mutex<Slot>>,
    policy: OriginPolicy,
    sink: Arc<dyn InvalidationSink>,
    /// Ordered flag changes waiting for the owner's next tick.
    conversation: Arc<ConversationMailbox>,
    /// Shared per-window conversation reports attached by the registered setup.
    wake_reports: Arc<Mutex<Option<ConversationWindowsHandle>>>,
    ticker: Mutex<Option<Ticker>>,
}

impl ModHostState {
    pub(crate) fn start(
        directory: &Path,
        safe_mode: bool,
        policy: OriginPolicy,
        sink: Arc<dyn InvalidationSink>,
    ) -> Self {
        let opened = if safe_mode {
            Host::open_in_safe_mode(directory, Vec::new())
        } else {
            Host::open(directory, Vec::new())
        };
        let (host, startup_error) = match opened {
            Ok(host) => (Some(host), None),
            Err(error) => (None, Some(error)),
        };
        Self {
            inner: Arc::new(Mutex::new(Slot {
                host,
                process: ProcessRuntime::new(safe_mode),
                startup_error,
                events: Outbox::default(),
                wake_stop: WakeStopHostState::default(),
                shutting_down: false,
            })),
            policy,
            sink,
            conversation: Arc::new(ConversationMailbox::default()),
            wake_reports: Arc::new(Mutex::new(None)),
            ticker: Mutex::new(None),
        }
        .started()
    }

    pub(crate) fn unavailable(
        error: &'static str,
        policy: OriginPolicy,
        sink: Arc<dyn InvalidationSink>,
    ) -> Self {
        Self {
            inner: Arc::new(Mutex::new(Slot {
                host: None,
                process: ProcessRuntime::new(false),
                startup_error: Some(error),
                events: Outbox::default(),
                wake_stop: WakeStopHostState::default(),
                shutting_down: false,
            })),
            policy,
            sink,
            conversation: Arc::new(ConversationMailbox::default()),
            wake_reports: Arc::new(Mutex::new(None)),
            ticker: Mutex::new(None),
        }
        .started()
    }

    fn started(self) -> Self {
        let (cancel, signal) = mpsc::channel();
        let inner = Arc::clone(&self.inner);
        let sink = Arc::clone(&self.sink);
        let conversation = Arc::clone(&self.conversation);
        let wake_reports = Arc::clone(&self.wake_reports);
        let handle = thread::spawn(move || loop {
            if signal.recv_timeout(TICK_INTERVAL).is_ok() {
                break;
            }
            let reports = wake_reports.lock().ok().and_then(|attached| attached.clone());
            tick(
                &inner,
                sink.as_ref(),
                &conversation,
                reports.as_ref(),
                Instant::now(),
            );
        });
        if let Ok(mut ticker) = self.ticker.lock() {
            *ticker = Some(Ticker { cancel, handle });
        }
        self
    }

    /// Publishes every queued observation if this caller owns the drain duty.
    fn flush(&self) {
        drain(&self.inner, self.sink.as_ref());
    }

    #[cfg(test)]
    pub(crate) fn advance_process(&self, now: Instant) {
        let reports = self
            .wake_reports
            .lock()
            .ok()
            .and_then(|attached| attached.clone());
        tick(
            &self.inner,
            self.sink.as_ref(),
            &self.conversation,
            reports.as_ref(),
            now,
        );
    }

    pub(in crate::mod_host) fn set_wake_barge_in(&self, enabled: bool) {
        if let Ok(mut slot) = self.inner.lock() {
            slot.process.set_wake_barge_in(enabled);
            if !enabled {
                slot.wake_stop.pending = None;
                slot.wake_stop.handoff = None;
            } else {
                let Slot { host, process, wake_stop, .. } = &mut *slot;
                prune_wake_stop(host.as_ref(), process, wake_stop, None);
            }
        }
    }

    #[cfg(all(test, target_os = "linux"))]
    pub(in crate::mod_host) fn with_process<R>(
        &self,
        operation: impl FnOnce(&mut ProcessRuntime) -> R,
    ) -> R {
        let mut slot = self.inner.lock().expect("runtime slot");
        operation(&mut slot.process)
    }

    pub(crate) fn policy(&self) -> &OriginPolicy {
        &self.policy
    }

    /// Read-only resolution of one installed active v5 ui bundle under the
    /// slot lock, with the same startup-error semantics as host commands.
    /// Copies the committed validated declaration and package root path only;
    /// no bundle hashing or filesystem I/O happens under this lock. The
    /// protocol reads and hashes the requested file after the guard is dropped.
    pub(crate) fn active_ui_bundle(
        &self,
        id: &str,
        version: &str,
    ) -> Result<Option<(PathBuf, UiSpec)>, &'static str> {
        let guard = self.inner.lock().map_err(|_| STORAGE)?;
        let startup_error = guard.startup_error.unwrap_or(STORAGE);
        let host = guard.host.as_ref().ok_or(startup_error)?;
        host.active_ui_bundle(id, version)
    }

    #[cfg(test)]
    pub(crate) fn slot_lock_is_free(&self) -> bool {
        self.inner.try_lock().is_ok()
    }

    fn read<R>(
        &self,
        operation: impl FnOnce(&Host, &ProcessRuntime) -> Result<R, &'static str>,
    ) -> Result<R, &'static str> {
        let guard = self.inner.lock().map_err(|_| STORAGE)?;
        let startup_error = guard.startup_error.unwrap_or(STORAGE);
        let host = guard.host.as_ref().ok_or(startup_error)?;
        operation(host, &guard.process)
    }

    fn mutate(
        &self,
        operation: impl FnOnce(&mut Host, &mut ProcessRuntime) -> Result<Snapshot, &'static str>,
    ) -> Result<Snapshot, &'static str> {
        let mut guard = self.inner.lock().map_err(|_| STORAGE)?;
        let startup_error = guard.startup_error.unwrap_or(STORAGE);
        let Slot { host, process, wake_stop, events, .. } = &mut *guard;
        let host = host.as_mut().ok_or(startup_error)?;
        let before = host.get_snapshot().revision;
        let companion_before = host.effective_companion_revision().ok();
        let mut result = operation(host, process);
        if let Ok(snapshot) = &mut result {
            process.attach(snapshot);
        }
        // A failed post-rename durability sync still leaves the new revision
        // visible, so it must be published even when the command reports an error.
        let after = host.get_snapshot().revision;
        let companion = advanced_companion_revision(
            companion_before,
            host.effective_companion_revision().ok(),
        );
        prune_wake_stop(Some(host), process, wake_stop, None);
        let queued = process.take_pending();
        let intents = process.take_intents();
        let elected = enqueue(
            events,
            (after > before).then_some(after),
            companion,
            queued,
            intents,
            Vec::new(),
        );
        drop(guard);
        if elected {
            self.flush();
        }
        result
    }

    fn mutate_host<R>(
        &self,
        operation: impl FnOnce(&mut Host) -> Result<R, &'static str>,
    ) -> Result<R, &'static str> {
        let mut guard = self.inner.lock().map_err(|_| STORAGE)?;
        let startup_error = guard.startup_error.unwrap_or(STORAGE);
        let Slot { host, events, .. } = &mut *guard;
        let host = host.as_mut().ok_or(startup_error)?;
        let before = host.effective_companion_revision().ok();
        let result = operation(host);
        let companion = advanced_companion_revision(
            before,
            host.effective_companion_revision().ok(),
        );
        let elected = companion.is_some_and(|revision| {
            enqueue(events, None, Some(revision), Vec::new(), Vec::new(), Vec::new())
        });
        drop(guard);
        if elected {
            self.flush();
        }
        result
    }

    fn process_mutate<R>(
        &self,
        operation: impl FnOnce(&Host, &mut ProcessRuntime, bool) -> Result<R, &'static str>,
    ) -> Result<R, &'static str> {
        let mut guard = self.inner.lock().map_err(|_| STORAGE)?;
        let startup_error = guard.startup_error.unwrap_or(STORAGE);
        let Slot { host, process, wake_stop, events, shutting_down, .. } = &mut *guard;
        let host = host.as_ref().ok_or(startup_error)?;
        let result = operation(host, process, *shutting_down);
        prune_wake_stop(Some(host), process, wake_stop, None);
        let queued = process.take_pending();
        let intents = process.take_intents();
        let elected = enqueue(events, None, None, queued, intents, Vec::new());
        drop(guard);
        if elected {
            self.flush();
        }
        result
    }

    pub(crate) fn snapshot(&self, caller: &Caller) -> Result<Snapshot, &'static str> {
        caller.require_main()?;
        self.read(|host, process| {
            let mut snapshot = host.get_snapshot();
            process.attach(&mut snapshot);
            Ok(snapshot)
        })
    }

    pub(crate) fn list(&self, caller: &Caller) -> Result<Snapshot, &'static str> {
        caller.require_main()?;
        self.read(|host, process| {
            let mut snapshot = host.list();
            process.attach(&mut snapshot);
            Ok(snapshot)
        })
    }

    pub(crate) fn process_start(
        &self,
        caller: &Caller,
        id: &str,
    ) -> Result<ProcessView, &'static str> {
        caller.require_main()?;
        // Phase one: the gate, the settings write and the reservation, one hold.
        let planned = self.process_mutate(|host, process, shutting_down| {
            (!shutting_down).ok_or("E_BUSY")?;
            process.reserve_start(host, id)
        })?;
        let ticket = match planned {
            Reserved::Current(view) => return Ok(view),
            Reserved::Launch(ticket) => ticket,
        };
        // Phase two: the spawn and the handshake run with no slot lock held, so
        // reads and the stop path keep answering for that whole window.
        let (generation, launched) = super::process::runtime::launch_ticket(ticket);
        let settled = self.process_mutate(|host, process, shutting_down| {
            Ok(process.settle_start(Some(host), id, generation, launched, shutting_down))
        })?;
        match settled {
            Settled::Done(result) => result,
            Settled::Discard(reap) => {
                // A cancelled child is killed and confirmed reaped with no lock.
                let reaped = reap.map_or(true, |reap| reap());
                self.process_mutate(|_, process, _| process.discarded(id, reaped))
            }
        }
    }

    pub(crate) fn process_stop(
        &self,
        caller: &Caller,
        id: &str,
    ) -> Result<ProcessView, &'static str> {
        caller.require_main()?;
        self.process_mutate(|host, process, _| process.stop(host, id))
    }

    pub(crate) fn process_status(&self, caller: &Caller) -> Result<ProcessStatus, &'static str> {
        caller.require_main()?;
        self.read(|host, process| Ok(process.status(host)))
    }

    pub(crate) fn process_pause(&self, caller: &Caller, id: &str) -> Result<ProcessView, &'static str> {
        caller.require_main()?;
        self.process_mutate(|host, process, shutting_down| {
            (!shutting_down).ok_or("E_BUSY").and_then(|_| process.pause(host, id))
        })
    }

    pub(crate) fn process_resume(&self, caller: &Caller, id: &str) -> Result<ProcessView, &'static str> {
        caller.require_main()?;
        self.process_mutate(|host, process, shutting_down| {
            (!shutting_down).ok_or("E_BUSY").and_then(|_| process.resume(host, id))
        })
    }

    pub(crate) fn projection(&self, _caller: &Caller) -> Result<BubbleProjection, &'static str> {
        self.read(|host, _| {
            let snapshot = host.get_snapshot();
            Ok(BubbleProjection {
                revision: snapshot.revision,
                bubble: snapshot.bubble,
            })
        })
    }

    /// Minimal effective companion view for authorized main and overlay
    /// callers; other windows are refused. View and revision are sampled under
    /// one slot lock and reads publish no event.
    pub(crate) fn companion_view(&self, caller: &Caller) -> Result<CompanionView, &'static str> {
        let include_main = match caller.role {
            Role::Main => true,
            Role::Overlay => false,
            Role::Other => return Err(UNAUTHORIZED),
        };
        self.read(|host, _| {
            let read = host.companion_read()?;
            let roles = read.applied.as_ref().map(|snapshot| snapshot.roles.clone());
            let warnings = read.warning.into_iter().collect();
            let (owner, provenance, status) = if include_main {
                let applied = read.applied.as_ref();
                (
                    Some(applied.map(|snapshot| snapshot.owner.id.clone())),
                    Some(applied.map(|snapshot| snapshot.owner.provenance)),
                    Some(CompanionStatus { applied: applied.is_some(), pending: read.pending }),
                )
            } else {
                (None, None, None)
            };
            Ok(CompanionView { revision: read.revision, roles, warnings, owner, provenance, status })
        })
    }

    /// The declared screen, its stored records and the seed of a new record. A
    /// read publishes no event and never moves the registry revision. An absent
    /// `screen_id` resolves the package's single declared screen.
    pub(crate) fn screen_load(
        &self,
        caller: &Caller,
        id: &str,
        screen_id: Option<&str>,
    ) -> Result<ScreenView, &'static str> {
        caller.require_main()?;
        self.read(|host, _| {
            let (screen, load) = host.load_records_with_screen(id, screen_id)?;
            let (records, selection, revision, problem) = match load {
                RecordsLoad::Missing => (Vec::new(), None, 0, None),
                RecordsLoad::Loaded(document) => (
                    document.records,
                    document.selection,
                    document.revision,
                    None,
                ),
                RecordsLoad::Incompatible(reason) => {
                    (Vec::new(), None, 0, Some(reason.to_owned()))
                }
            };
            Ok(ScreenView {
                draft: screen.defaults(),
                screen,
                records,
                selection,
                revision,
                problem,
            })
        })
    }

    pub(crate) fn screen_create(
        &self,
        caller: &Caller,
        id: &str,
        screen_id: &str,
        expected_revision: u64,
        values: serde_json::Map<String, Value>,
    ) -> Result<RecordWrite, &'static str> {
        caller.require_main()?;
        let values: BTreeMap<String, Value> = values.into_iter().collect();
        self.mutate_host(|host| host.create_record(id, screen_id, expected_revision, values))
    }

    pub(crate) fn screen_edit(
        &self,
        caller: &Caller,
        id: &str,
        screen_id: &str,
        expected_revision: u64,
        record_id: &str,
        values: serde_json::Map<String, Value>,
    ) -> Result<RecordWrite, &'static str> {
        caller.require_main()?;
        let values: BTreeMap<String, Value> = values.into_iter().collect();
        self.mutate_host(|host| {
            host.edit_record(id, screen_id, expected_revision, record_id, values)
        })
    }

    pub(crate) fn screen_delete(
        &self,
        caller: &Caller,
        id: &str,
        screen_id: &str,
        expected_revision: u64,
        record_id: &str,
    ) -> Result<RecordWrite, &'static str> {
        caller.require_main()?;
        self.mutate_host(|host| host.delete_record(id, screen_id, expected_revision, record_id))
    }

    pub(crate) fn screen_select(
        &self,
        caller: &Caller,
        id: &str,
        screen_id: &str,
        expected_revision: u64,
        record_id: &str,
    ) -> Result<RecordWrite, &'static str> {
        caller.require_main()?;
        self.mutate_host(|host| host.select_record(id, screen_id, expected_revision, record_id))
    }

    pub(crate) fn companion_apply(
        &self,
        caller: &Caller,
        id: &str,
        screen_id: &str,
        expected_revision: u64,
        record_id: &str,
        takeover: bool,
        expected_owner: Option<&str>,
        expected_applied_revision: Option<u64>,
    ) -> Result<(), &'static str> {
        caller.require_main()?;
        self.mutate_host(|host| {
            host.apply_companion_snapshot_with_takeover(
                id,
                screen_id,
                expected_revision,
                record_id,
                takeover,
                expected_owner,
                expected_applied_revision,
            )
        })
    }

    pub(crate) fn companion_clear(&self, caller: &Caller) -> Result<(), &'static str> {
        caller.require_main()?;
        self.mutate_host(|host| host.clear_companion_snapshot())
    }

    pub(crate) fn companion_document_started(&self, label: &str) -> Result<DocumentGeneration, &'static str> {
        let window = turn_window_for_label(label).ok_or(UNAUTHORIZED)?;
        self.mutate_host(|host| host.start_document(window))
    }

    pub(crate) fn companion_document_finished(&self, label: &str, url: &Url, ticket: DocumentGeneration) -> Result<DocumentReady, &'static str> {
        let window = turn_window_for_label(label).ok_or(UNAUTHORIZED)?;
        let trusted = self.policy.allows(url);
        self.mutate_host(|host| host.finish_document(window, ticket, trusted))
    }

    pub(crate) fn companion_document_failed(&self, label: &str, generation: DocumentGeneration) -> Result<bool, &'static str> {
        let window = turn_window_for_label(label).ok_or(UNAUTHORIZED)?;
        self.mutate_host(|host| host.fail_document(window, generation))
    }

    pub(crate) fn companion_document_destroyed(&self, label: &str) {
        if let Some(window) = turn_window_for_label(label) {
            let _ = self.mutate_host(|host| host.destroy_document(window));
        }
    }

    pub(crate) fn companion_document_challenge(&self, caller: &Caller, now: Instant) -> Result<DocumentChallenge, &'static str> {
        let window = caller_turn_window(*caller)?;
        self.mutate_host(|host| host.challenge_document(window, now))
    }

    pub(crate) fn companion_document_confirm(&self, caller: &Caller, proof: &str, now: Instant) -> Result<DocumentReady, &'static str> {
        let window = caller_turn_window(*caller)?;
        if proof.len() != 32 { return Err(UNAUTHORIZED); }
        self.mutate_host(|host| host.confirm_document(window, proof, now))
    }

    fn companion_document_challenge_in_lock<F: Fn() -> Instant>(&self, caller: &Caller, clock: &F) -> Result<DocumentChallenge, &'static str> {
        let window = caller_turn_window(*caller)?;
        self.mutate_host(|host| host.challenge_document(window, clock()))
    }

    fn companion_document_confirm_in_lock<F: Fn() -> Instant>(&self, caller: &Caller, proof: &str, clock: &F) -> Result<DocumentReady, &'static str> {
        let window = caller_turn_window(*caller)?;
        if proof.len() != 32 { return Err(UNAUTHORIZED); }
        self.mutate_host(|host| host.confirm_document(window, proof, clock()))
    }

    pub(crate) fn companion_turn_start(&self, caller: &Caller, credential: &str) -> Result<String, &'static str> {
        let window = caller_turn_window(*caller)?;
        if credential.len() > 128 {
            return Err(UNAUTHORIZED);
        }
        self.mutate_host(|host| host.start_turn_authenticated(window, credential).map(TurnToken::encode))
    }

    pub(crate) fn companion_turn_end(&self, caller: &Caller, credential: &str, token: &str) -> Result<(), &'static str> {
        let window = caller_turn_window(*caller)?;
        if credential.len() > 128 || token.len() > 20 {
            return Err(UNAUTHORIZED);
        }
        self.mutate_host(|host| host.end_turn_authenticated(window, credential, token))
    }

    pub(crate) fn inspect_import(
        &self,
        caller: &Caller,
        path: &str,
    ) -> Result<CandidateView, &'static str> {
        caller.require_main()?;
        self.read(|host, _| {
            let candidate = Candidate::read(Path::new(path))?;
            let requires_consent = host
                .current_capabilities(candidate.manifest.id())
                .as_ref()
                .is_some_and(|prior| {
                    trust::capabilities_changed(prior, candidate.manifest.capabilities())
                });
            Ok(CandidateView {
                id: candidate.manifest.id().to_owned(),
                version: candidate.manifest.version().to_string(),
                digest: candidate.digest.clone(),
                kind: candidate.manifest.process().map(|_| ModKind::Process),
                capabilities: candidate.manifest.capabilities().to_vec(),
                exclusive: candidate
                    .manifest
                    .contribution()
                    .is_some_and(|manifest| !manifest.exclusive.is_empty()),
                requires_consent,
                settings_schema: candidate.manifest.settings().clone(),
            })
        })
    }

    pub(crate) fn approve_import(
        &self,
        caller: &Caller,
        path: &str,
        expected_revision: u64,
        expected_digest: &str,
    ) -> Result<Snapshot, &'static str> {
        caller.require_main()?;
        self.mutate(|host, _| {
            host.approve_import_checked(
                Path::new(path),
                now(),
                expected_revision,
                Some(expected_digest),
            )
        })
    }

    pub(crate) fn install(
        &self,
        caller: &Caller,
        path: &str,
        expected_revision: u64,
        expected_digest: &str,
    ) -> Result<Snapshot, &'static str> {
        caller.require_main()?;
        self.mutate(|host, _| {
            host.install_checked(
                Path::new(path),
                now(),
                expected_revision,
                Some(expected_digest),
            )
        })
    }

    pub(crate) fn update(
        &self,
        caller: &Caller,
        path: &str,
        expected_revision: u64,
        expected_digest: &str,
        capability_consent: bool,
    ) -> Result<Snapshot, &'static str> {
        caller.require_main()?;
        self.mutate(|host, process| {
            host.update_checked(
                Path::new(path),
                now(),
                expected_revision,
                Some(expected_digest),
                capability_consent,
                |id| process.stop_for_registry(id),
            )
        })
    }

    pub(crate) fn activate(
        &self,
        caller: &Caller,
        id: &str,
        expected_revision: u64,
    ) -> Result<Snapshot, &'static str> {
        caller.require_main()?;
        self.mutate(|host, _| host.activate(id, expected_revision))
    }

    pub(crate) fn deactivate(
        &self,
        caller: &Caller,
        id: &str,
        expected_revision: u64,
    ) -> Result<Snapshot, &'static str> {
        caller.require_main()?;
        self.mutate(|host, process| {
            host.deactivate_checked(id, expected_revision, || process.stop_for_registry(id))
        })
    }

    pub(crate) fn rollback(
        &self,
        caller: &Caller,
        id: &str,
        expected_revision: u64,
    ) -> Result<Snapshot, &'static str> {
        caller.require_main()?;
        self.mutate(|host, process| {
            host.rollback_checked(id, expected_revision, || process.stop_for_registry(id))
        })
    }

    pub(crate) fn uninstall(
        &self,
        caller: &Caller,
        id: &str,
        expected_revision: u64,
    ) -> Result<Snapshot, &'static str> {
        caller.require_main()?;
        self.mutate(|host, process| {
            let result = host.uninstall_checked(id, expected_revision, || {
                process.stop_for_registry(id)
            });
            if host.installed_kind(id).is_err() {
                process.remove(id);
            }
            result
        })
    }

    pub(crate) fn set_settings(
        &self,
        caller: &Caller,
        id: &str,
        settings: BTreeMap<String, Value>,
        expected_revision: u64,
    ) -> Result<Snapshot, &'static str> {
        caller.require_main()?;
        self.mutate(|host, _| host.set_settings(id, settings, expected_revision))
    }

    pub(crate) fn purge(
        &self,
        caller: &Caller,
        id: &str,
        expected_revision: u64,
        confirmed: bool,
    ) -> Result<Snapshot, &'static str> {
        caller.require_main()?;
        self.mutate(|host, _| host.purge(id, expected_revision, confirmed))
    }

    pub(crate) fn revoke(
        &self,
        caller: &Caller,
        id: &str,
        expected_revision: u64,
    ) -> Result<Snapshot, &'static str> {
        caller.require_main()?;
        self.mutate(|host, process| {
            host.revoke_checked(id, expected_revision, || process.stop_for_registry(id))
        })
    }

    /// Fence launches before cancelling the ticker or waiting for reaps. A
    /// start already holding Slot finishes first and is included in the sweep,
    /// and one that left the lock settles under the fence: its confirmed reap
    /// is part of a clean close, as at base.
    pub(crate) fn shutdown(&self) {
        if let Ok(mut slot) = self.inner.lock() {
            slot.shutting_down = true;
        }
        if let Ok(mut ticker) = self.ticker.lock() {
            if let Some(ticker) = ticker.take() {
                let _ = ticker.cancel.send(());
                let _ = ticker.handle.join();
            }
        }
        // Settling such a launch needs the slot lock, so the wait holds none:
        // a launch that never settles inside the bound keeps the marker.
        let deadline = Instant::now() + LAUNCH_SETTLE_BOUND;
        while self.launching() > 0 && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(10));
        }
        if let Ok(mut guard) = self.inner.lock() {
            guard.wake_stop.pending = None;
            guard.wake_stop.handoff = None;
            let confirmed = guard.process.shutdown();
            if let Some(host) = guard.host.as_mut() {
                host.finish(confirmed);
                host.abandon_all_documents();
            }
        }
    }

    /// Launches still out of the slot lock. Reads the lock and releases it.
    fn launching(&self) -> usize {
        self.inner.lock().map_or(0, |slot| slot.process.in_flight())
    }

    #[cfg(test)]
    fn leave_run_marker(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            if let Some(host) = guard.host.as_mut() {
                host.leave_run_marker();
            }
        }
    }

    #[cfg(test)]
    fn fail_next_commit_after_rename(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            if let Some(host) = guard.host.as_mut() {
                host.fail_after_rename();
            }
        }
    }

    #[cfg(test)]
    fn fail_next_companion_write_after_rename(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            if let Some(host) = guard.host.as_mut() { host.fail_companion_snapshot_after_rename(); }
        }
    }

    #[cfg(test)]
    fn fail_next_companion_clear_sync(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            if let Some(host) = guard.host.as_mut() { host.fail_companion_snapshot_clear_sync(); }
        }
    }
}

impl Drop for ModHostState {
    fn drop(&mut self) {
        self.shutdown();
    }
}

/// Runs one bounded tick, queues its observations under the slot lock and
/// publishes them only if this caller was elected as the drainer. Every restart
/// is reserved under that hold and settles through the same locked adoption as
/// an explicit start, after a handshake that holds no slot lock.
fn tick(
    inner: &Mutex<Slot>,
    sink: &dyn InvalidationSink,
    conversation: &ConversationMailbox,
    reports: Option<&ConversationWindowsHandle>,
    now: Instant,
) {
    // Phase one: the reservation, published as `starting` and left to this caller.
    let (elected, restarts, wake_notice) = match inner.lock() {
        Ok(mut slot) if !slot.shutting_down => {
            let Slot { host, process, wake_stop, events, .. } = &mut *slot;
            // Every flag change is applied in call order before the drive, and
            // its authorisation fence reads the same committed registry state.
            for flags in conversation.drain() {
                process.apply_flags(host.as_ref(), flags, now);
            }
            if let Some(host) = host.as_ref() {
                process.tick_reserved(host, now);
            }
            let restarts = process.take_restarts();
            let queued = process.take_pending();
            let intents = process.take_intents();
            prune_wake_stop(host.as_ref(), process, wake_stop, Some(now));
            let wake_notice = process.take_wake_barge_in();
            let elected = enqueue(events, None, None, queued, intents, Vec::new());
            (elected, restarts, wake_notice)
        }
        _ => return,
    };
    if elected {
        drain(inner, sink);
    }
    // Phases two and three: the spawn and the handshake run with no slot lock
    // held, so reads and the stop path keep answering for that whole window.
    for (id, ticket) in restarts {
        // A ticket can wait here behind another handshake, and a stop cancels it
        // in the meantime: relaunch only a reservation that is still current.
        let generation = ticket.generation();
        let current = mutate_process(inner, sink, |_, process, shutting_down| {
            !shutting_down && process.still_reserved(&id, generation)
        });
        if current != Some(true) {
            // The stop published the cancellation and left no child to reap, so
            // dropping the ticket balances the launch and the supervisor once.
            mutate_process(inner, sink, |_, process, _| process.discarded(&id, true));
            continue;
        }
        let (generation, launched) = super::process::runtime::launch_ticket(ticket);
        let settled = mutate_process(inner, sink, |host, process, shutting_down| {
            process.settle_start(host, &id, generation, launched, shutting_down)
        });
        if let Some(Settled::Discard(reap)) = settled {
            // A cancelled child is killed and confirmed reaped with no lock.
            let reaped = reap.map_or(true, |reap| reap());
            mutate_process(inner, sink, |_, process, _| process.discarded(&id, reaped));
        }
    }
    if let Some(notice) = wake_notice {
        if let Some(reports) = reports {
            route_wake_stop(inner, sink, reports, notice, now);
        }
    }
}

/// Prunes host wake-stop state whose worker or handoff is no longer current;
/// `now` additionally enforces both bounded deadlines when present.
fn prune_wake_stop(
    host: Option<&Host>,
    process: &mut ProcessRuntime,
    wake_stop: &mut WakeStopHostState,
    now: Option<Instant>,
) {
    if let Some(pending) = wake_stop.pending.take() {
        let live = now.is_none_or(|now| now < pending.deadline)
            && process.wake_stop_worker_generation(host, &pending.notice)
                == Some(pending.worker_generation);
        if live {
            wake_stop.pending = Some(pending);
        }
    }
    if let Some(guard) = wake_stop.handoff.take() {
        let process_pending = process.wake_handoff_pending();
        let live = now.is_none_or(|now| now < guard.deadline)
            && process_pending
            && process.wake_barge_in_authorized(host);
        if live {
            wake_stop.handoff = Some(guard);
        } else if process_pending {
            process.cancel_wake_handoff();
        }
    }
}

fn reconcile_wake_stop_report(
    slot: &mut Slot,
    windows: &ConversationWindows,
    transition: WindowReportTransition,
    now: Instant,
) {
    let Slot { host, process, wake_stop, .. } = slot;
    let host = host.as_ref();
    let confirmation = windows.aggregate().confirmation_pending;
    let speaking = windows.speaking_roles();
    let conflict = speaking.len() > 1;

    if transition.cleared {
        let role = transition.role;
        let bound = wake_stop.pending.as_ref().is_some_and(|pending| pending.window == role)
            || wake_stop
                .handoff
                .as_ref()
                .is_some_and(|guard| guard.window == role);
        if bound {
            wake_stop.pending = None;
            wake_stop.handoff = None;
            process.invalidate_wake_playback(now);
        }
    } else if transition.started_new_playback() {
        wake_stop.pending = None;
        wake_stop.handoff = None;
        process.invalidate_wake_playback(now);
    }

    if let Some(pending) = wake_stop.pending.take() {
        let target_ok = windows
            .wake_stop_target()
            .is_some_and(|(role, identity)| role == pending.window && identity == pending.playback);
        let valid = !confirmation
            && !conflict
            && now < pending.deadline
            && target_ok
            && process.wake_stop_worker_generation(host, &pending.notice)
                == Some(pending.worker_generation);
        if valid {
            wake_stop.pending = Some(pending);
        }
    }

    if let Some(guard) = wake_stop.handoff.take() {
        let process_pending = process.wake_handoff_pending();
        let report = windows.report(guard.window);
        let identity_matches = report.is_some_and(|report| {
            report.playback.as_ref() == Some(&guard.playback)
        });
        let phase_matches = match speaking.as_slice() {
            [] => report.is_some_and(|report| !report.flags.speaking),
            [role] => {
                *role == guard.window
                    && report.is_some_and(|report| {
                        report.flags.speaking && !report.flags.confirmation_pending
                    })
            }
            _ => false,
        };
        let valid = process_pending
            && process.wake_barge_in_authorized(host)
            && now < guard.deadline
            && !confirmation
            && !conflict
            && identity_matches
            && phase_matches;
        if valid {
            wake_stop.handoff = Some(guard);
        } else if process_pending {
            process.cancel_wake_handoff();
        }
    }
}

fn apply_report_reconcile(
    state: &ModHostState,
    windows: &ConversationWindows,
    transition: WindowReportTransition,
    now: Instant,
) -> Result<bool, &'static str> {
    let mut slot = state.inner.lock().map_err(|_| STORAGE)?;
    reconcile_wake_stop_report(&mut slot, windows, transition, now);
    let queued = slot.process.take_pending();
    let intents = slot.process.take_intents();
    Ok(enqueue(
        &mut slot.events,
        None,
        None,
        queued,
        intents,
        Vec::new(),
    ))
}

fn route_wake_stop(
    inner: &Mutex<Slot>,
    sink: &dyn InvalidationSink,
    reports: &ConversationWindowsHandle,
    notice: WakeBargeInNotice,
    now: Instant,
) {
    let elected = {
        let windows = match reports.lock() {
            Ok(windows) => windows,
            Err(_) => return,
        };
        let Some((role, playback)) = windows.wake_stop_target() else {
            return;
        };
        let Some(target) = wake_stop_target_for(role) else {
            return;
        };
        let mut guard = match inner.lock() {
            Ok(slot) => slot,
            Err(_) => return,
        };
        let Slot { host, process, wake_stop, events, .. } = &mut *guard;
        prune_wake_stop(host.as_ref(), process, wake_stop, Some(now));
        if wake_stop.pending.is_some() {
            return;
        }
        let Some(worker_generation) =
            process.wake_stop_worker_generation(host.as_ref(), &notice)
        else {
            return;
        };
        let Some(token) = next_wake_stop_token() else {
            return;
        };
        let Some(deadline) = now.checked_add(WAKE_STOP_TIMEOUT) else {
            return;
        };
        let event = WakeStopEvent {
            token: token.clone(),
            playback_generation: playback.generation,
            playback_instance: playback.instance.clone(),
        };
        wake_stop.pending = Some(PendingWakeStop {
            token,
            window: role,
            playback,
            notice,
            worker_generation,
            deadline,
        });
        enqueue(
            events,
            None,
            None,
            Vec::new(),
            Vec::new(),
            vec![(target, event)],
        )
    };
    if elected {
        drain(inner, sink);
    }
}

/// One process operation under the slot lock, published only after the lock is
/// released. The caller must not already hold it.
fn mutate_process<R>(
    inner: &Mutex<Slot>,
    sink: &dyn InvalidationSink,
    operation: impl FnOnce(Option<&Host>, &mut ProcessRuntime, bool) -> R,
) -> Option<R> {
    let mut guard = inner.lock().ok()?;
    let Slot { host, process, wake_stop, events, shutting_down, .. } = &mut *guard;
    let shutting_down = *shutting_down;
    let result = operation(host.as_ref(), process, shutting_down);
    prune_wake_stop(host.as_ref(), process, wake_stop, None);
    let queued = process.take_pending();
    let intents = process.take_intents();
    let elected = enqueue(events, None, None, queued, intents, Vec::new());
    drop(guard);
    if elected {
        drain(inner, sink);
    }
    Some(result)
}

fn advanced_companion_revision(before: Option<u64>, after: Option<u64>) -> Option<u64> {
    match (before, after) {
        (Some(before), Some(after)) if after > before => Some(after),
        _ => None,
    }
}

/// Appends observations and elects the caller as the only drainer. The caller
/// must hold the slot lock: a producer that finds an active drainer only queues,
/// so both revisions and per-mod sequences keep their order.
fn enqueue(
    events: &mut Outbox,
    revision: Option<u64>,
    companion: Option<u64>,
    queued: Vec<(String, ProcessView)>,
    intents: Vec<Intent>,
    wake_stops: Vec<(WakeStopTarget, WakeStopEvent)>,
) -> bool {
    events.pending.extend(revision.map(Notification::Revision));
    events.pending.extend(companion.map(Notification::CompanionRevision));
    events.pending.extend(queued.into_iter().map(|(id, view)| Notification::Process(id, view)));
    events.pending.extend(intents.into_iter().map(Notification::Intent));
    events.pending.extend(
        wake_stops
            .into_iter()
            .map(|(target, event)| Notification::WakeStop(target, event)),
    );
    if events.draining {
        return false;
    }
    events.draining = true;
    true
}

/// Publishes queued observations after releasing the slot lock, then releases
/// the duty in the same lock acquisition that observes the outbox empty, so a
/// producer that queues next cannot be left behind.
fn drain(inner: &Mutex<Slot>, sink: &dyn InvalidationSink) {
    loop {
        let batch = match inner.lock() {
            Ok(mut slot) => {
                if slot.events.pending.is_empty() {
                    slot.events.draining = false;
                    return;
                }
                std::mem::take(&mut slot.events.pending)
            }
            Err(_) => return,
        };
        for event in batch {
            match event {
                Notification::Revision(revision) => sink.publish(revision),
                Notification::CompanionRevision(revision) => sink.companion_revision(revision),
                Notification::Process(id, view) => sink.process(&id, view),
                Notification::Intent(intent) => sink.intent(intent),
                Notification::WakeStop(target, event) => {
                    let token = event.token.clone();
                    if !sink.wake_stop(target, event) {
                        if let Ok(mut slot) = inner.lock() {
                            if slot
                                .wake_stop
                                .pending
                                .as_ref()
                                .is_some_and(|pending| pending.token == token)
                            {
                                slot.wake_stop.pending = None;
                            }
                        }
                    }
                }
            }
        }
    }
}

/// Host storage root under the per-user app data directory.
pub(crate) fn mods_dir(app_data: &Path) -> PathBuf {
    app_data.join("mods").join("v1")
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or(0)
}

fn caller_for(window: &tauri::WebviewWindow, state: &ModHostState) -> Result<Caller, String> {
    Caller::authenticate(window, state.policy()).map_err(|error| error.to_owned())
}

pub(crate) enum CompanionTurnBoundaryRequest {
    Challenge,
    Confirm { proof: String },
    Start { credential: String },
    End { credential: String, token: String },
}

impl<'de> Deserialize<'de> for CompanionTurnBoundaryRequest {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        struct RequestVisitor;
        impl<'de> serde::de::Visitor<'de> for RequestVisitor {
            type Value = CompanionTurnBoundaryRequest;
            fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                formatter.write_str("companion turn boundary request")
            }
            fn visit_map<A>(self, mut map: A) -> Result<Self::Value, A::Error>
            where
                A: serde::de::MapAccess<'de>,
            {
                use serde::de::Error as _;
                let mut action: Option<String> = None;
                let mut proof: Option<String> = None;
                let mut credential: Option<String> = None;
                let mut token: Option<String> = None;
                while let Some(key) = map.next_key::<String>()? {
                    match key.as_str() {
                        "action" => {
                            if action.is_some() { return Err(A::Error::duplicate_field("action")); }
                            action = Some(map.next_value()?);
                        }
                        "proof" => {
                            if proof.is_some() { return Err(A::Error::duplicate_field("proof")); }
                            proof = Some(map.next_value()?);
                        }
                        "credential" => {
                            if credential.is_some() { return Err(A::Error::duplicate_field("credential")); }
                            credential = Some(map.next_value()?);
                        }
                        "token" => {
                            if token.is_some() { return Err(A::Error::duplicate_field("token")); }
                            token = Some(map.next_value()?);
                        }
                        _ => return Err(A::Error::custom("invalid field")),
                    }
                }
                let action = action.ok_or_else(|| A::Error::missing_field("action"))?;
                match (action.as_str(), proof, credential, token) {
                    ("challenge", None, None, None) => Ok(CompanionTurnBoundaryRequest::Challenge),
                    ("confirm", Some(proof), None, None) => Ok(CompanionTurnBoundaryRequest::Confirm { proof }),
                    ("start", None, Some(credential), None) => Ok(CompanionTurnBoundaryRequest::Start { credential }),
                    ("end", None, Some(credential), Some(token)) => Ok(CompanionTurnBoundaryRequest::End { credential, token }),
                    ("confirm", None, None, None) => Err(A::Error::missing_field("proof")),
                    ("start", None, None, None) => Err(A::Error::missing_field("credential")),
                    ("end", None, None, None) => Err(A::Error::missing_field("credential")),
                    ("end", None, Some(_), None) => Err(A::Error::missing_field("token")),
                    _ => Err(A::Error::custom("invalid request")),
                }
            }
        }
        deserializer.deserialize_map(RequestVisitor)
    }
}

#[derive(Serialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub(crate) enum CompanionTurnBoundaryResponse {
    Challenge { sequence: String, proof: String },
    Confirm { credential: String },
    Start { token: String },
    End {},
}

fn dispatch_companion_turn_boundary_with_clock<F: Fn() -> Instant>(
    state: &ModHostState,
    caller: Caller,
    request: CompanionTurnBoundaryRequest,
    clock: F,
) -> Result<CompanionTurnBoundaryResponse, &'static str> {
    match request {
        CompanionTurnBoundaryRequest::Challenge => state
            .companion_document_challenge_in_lock(&caller, &clock)
            .map(|challenge| CompanionTurnBoundaryResponse::Challenge {
                sequence: challenge.sequence,
                proof: challenge.proof,
            }),
        CompanionTurnBoundaryRequest::Confirm { proof } => state
            .companion_document_confirm_in_lock(&caller, &proof, &clock)
            .map(|ready| CompanionTurnBoundaryResponse::Confirm {
                credential: ready.credential,
            }),
        CompanionTurnBoundaryRequest::Start { credential } => state
            .companion_turn_start(&caller, &credential)
            .map(|token| CompanionTurnBoundaryResponse::Start { token }),
        CompanionTurnBoundaryRequest::End { credential, token } => state
            .companion_turn_end(&caller, &credential, &token)
            .map(|()| CompanionTurnBoundaryResponse::End {}),
    }
}

#[tauri::command]
pub(crate) fn companion_turn_boundary(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ModHostState>,
    request: CompanionTurnBoundaryRequest,
) -> Result<CompanionTurnBoundaryResponse, String> {
    let caller = caller_for(&window, &state)?;
    dispatch_companion_turn_boundary_with_clock(&state, caller, request, Instant::now)
        .map_err(str::to_owned)
}

fn set_wake_barge_in_for(
    caller: Caller,
    state: &ModHostState,
    enabled: bool,
) -> Result<(), &'static str> {
    caller.require_main()?;
    state.set_wake_barge_in(enabled);
    Ok(())
}

fn report_conversation_state(
    caller: Caller,
    reports: &ConversationReports,
    conversation: &ConversationState,
    flags: ConversationFlags,
) -> Result<(), &'static str> {
    reports.report(caller, conversation, flags)
}

pub(crate) fn attach_reports(state: &ModHostState, reports: &ConversationReports) {
    if let Ok(mut attached) = state.wake_reports.lock() {
        *attached = Some(Arc::clone(&reports.inner));
    }
}

fn report_conversation_state_tracked(
    caller: Caller,
    reports: &ConversationReports,
    conversation: &ConversationState,
    state: &ModHostState,
    flags: ConversationFlags,
    generation: Option<u64>,
    instance: Option<String>,
    now: Instant,
) -> Result<(), &'static str> {
    let role = chat_role(caller.role)?;
    let playback = ReportedPlayback::parse(generation, instance);
    let (aggregate, drain) = {
        let mut windows = reports.lock()?;
        let transition = windows.update(role, flags, playback);
        let drain = apply_report_reconcile(state, &windows, transition, now)?;
        (windows.aggregate(), drain)
    };
    conversation.report(aggregate);
    if drain {
        state.flush();
    }
    Ok(())
}

fn acknowledge_wake_stop_at(
    caller: &Caller,
    reports: &ConversationReports,
    state: &ModHostState,
    token: &str,
    now: Instant,
) -> Result<(), &'static str> {
    let role = chat_role(caller.role)?;
    if token.is_empty() {
        return Err(WAKE_STOP);
    }
    let (result, elected) = {
        let windows = reports.lock()?;
        let mut slot = state.inner.lock().map_err(|_| STORAGE)?;
        let (pending_window, pending_playback, pending_notice, pending_generation, pending_deadline) = {
            let Some(pending) = slot.wake_stop.pending.as_ref() else {
                return Err(WAKE_STOP);
            };
            if pending.window != role {
                return Err(UNAUTHORIZED);
            }
            if pending.token != token {
                return Err(WAKE_STOP);
            }
            (
                pending.window,
                pending.playback.clone(),
                pending.notice.clone(),
                pending.worker_generation,
                pending.deadline,
            )
        };
        let report_ok = now < pending_deadline
            && !windows.aggregate().confirmation_pending
            && windows.wake_stop_target().is_some_and(|(target_role, identity)| {
                target_role == pending_window && identity == pending_playback
            })
            && windows.report(role).is_some_and(|report| {
                report.flags.speaking
                    && !report.flags.confirmation_pending
                    && report.playback.as_ref() == Some(&pending_playback)
            });
        let Slot { host, process, wake_stop, events, .. } = &mut *slot;
        let worker_ok = report_ok
            && process.wake_stop_worker_generation(host.as_ref(), &pending_notice)
                == Some(pending_generation);
        if !worker_ok {
            wake_stop.pending = None;
            return Err(WAKE_STOP);
        }
        let Some(deadline) = now.checked_add(WAKE_STOP_TIMEOUT) else {
            wake_stop.pending = None;
            return Err(WAKE_STOP);
        };
        let Some(pending) = wake_stop.pending.take() else {
            return Err(WAKE_STOP);
        };
        let accepted = process.acknowledge_wake_barge_in(host.as_ref(), &pending.notice, now);
        if accepted {
            wake_stop.handoff = Some(WakeStopHandoffGuard {
                window: pending.window,
                playback: pending.playback,
                notice: pending.notice,
                worker_generation: pending.worker_generation,
                deadline,
            });
        }
        let queued = process.take_pending();
        let intents = process.take_intents();
        let elected = enqueue(events, None, None, queued, intents, Vec::new());
        let result = if accepted { Ok(()) } else { Err(WAKE_STOP) };
        (result, elected)
    };
    if elected {
        state.flush();
    }
    result
}

fn clear_conversation_window_at(
    label: &str,
    reports: &ConversationReports,
    conversation: &ConversationState,
    state: &ModHostState,
    now: Instant,
) {
    let Some(role) = label_role(label) else {
        return;
    };
    let mut drain = false;
    let aggregate = {
        let mut windows = match reports.lock() {
            Ok(windows) => windows,
            Err(_) => return,
        };
        let transition = windows.clear(role);
        if let Ok(elected) = apply_report_reconcile(state, &windows, transition, now) {
            drain = elected;
        }
        windows.aggregate()
    };
    conversation.report(aggregate);
    if drain {
        state.flush();
    }
}

#[tauri::command]
pub(crate) fn mod_host_conversation_state(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ModHostState>,
    conversation: tauri::State<'_, ConversationState>,
    reports: tauri::State<'_, ConversationReports>,
    speaking: bool,
    confirmation_pending: bool,
    playback_generation: Option<u64>,
    playback_instance: Option<String>,
) -> Result<(), String> {
    let caller = caller_for(&window, &state)?;
    report_conversation_state_tracked(
        caller,
        &reports,
        &conversation,
        &state,
        ConversationFlags {
            speaking,
            confirmation_pending,
        },
        playback_generation,
        playback_instance,
        Instant::now(),
    )
    .map_err(str::to_owned)
}

#[tauri::command]
pub(crate) fn mod_host_wake_stop_ack(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ModHostState>,
    reports: tauri::State<'_, ConversationReports>,
    token: String,
) -> Result<(), String> {
    let caller = caller_for(&window, &state)?;
    acknowledge_wake_stop_at(&caller, &reports, &state, &token, Instant::now())
        .map_err(str::to_owned)
}

#[tauri::command]
pub(crate) fn mod_host_set_wake_barge_in(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ModHostState>,
    enabled: bool,
) -> Result<(), String> {
    let caller = caller_for(&window, &state)?;
    set_wake_barge_in_for(caller, &state, enabled).map_err(str::to_owned)
}

#[cfg(test)]
mod conversation_access_tests {
    use super::*;

    fn local_caller(label: &str) -> Caller {
        let policy = OriginPolicy::for_tests(&["tauri://localhost"]);
        let local = Url::parse("tauri://localhost/app").unwrap();
        Caller::from_parts(label, &local, &policy).unwrap()
    }

    fn flags(speaking: bool, confirmation_pending: bool) -> ConversationFlags {
        ConversationFlags {
            speaking,
            confirmation_pending,
        }
    }

    #[test]
    fn main_and_overlay_can_report_authenticated_flags_while_others_are_denied() {
        let policy = OriginPolicy::for_tests(&["tauri://localhost"]);
        let external = Url::parse("https://example.invalid/app").unwrap();
        let busy = flags(true, true);
        let state = ConversationState::default();
        let reports = ConversationReports::default();
        for label in ["other", "popup"] {
            assert_eq!(
                report_conversation_state(local_caller(label), &reports, &state, busy),
                Err("E_UNAUTHORIZED")
            );
            assert_eq!(state.flags(), ConversationFlags::default());
        }
        for label in ["main", "overlay"] {
            assert_eq!(
                Caller::from_parts(label, &external, &policy).err(),
                Some("E_UNAUTHORIZED")
            );
        }
        assert_eq!(
            report_conversation_state(local_caller("main"), &reports, &state, busy),
            Ok(())
        );
        assert_eq!(state.flags(), busy);
        assert_eq!(
            report_conversation_state(local_caller("overlay"), &reports, &state, busy),
            Ok(())
        );
        assert_eq!(state.flags(), busy);
    }

    #[test]
    fn reports_aggregate_across_windows_without_one_clearing_the_other() {
        let state = ConversationState::default();
        let reports = ConversationReports::default();
        report_conversation_state(local_caller("main"), &reports, &state, flags(true, false)).unwrap();
        assert_eq!(state.flags(), flags(true, false));
        report_conversation_state(local_caller("overlay"), &reports, &state, flags(false, false)).unwrap();
        assert_eq!(state.flags(), flags(true, false), "overlay idle must not clear main speaking");
        report_conversation_state(local_caller("overlay"), &reports, &state, flags(false, true)).unwrap();
        assert_eq!(state.flags(), flags(true, true));
        report_conversation_state(local_caller("main"), &reports, &state, flags(false, false)).unwrap();
        assert_eq!(state.flags(), flags(false, true), "main idle must not clear overlay confirmation");
        report_conversation_state(local_caller("overlay"), &reports, &state, flags(false, false)).unwrap();
        assert_eq!(state.flags(), flags(false, false));
    }

    #[test]
    fn clearing_a_destroyed_window_only_removes_its_own_busy_state() {
        let state = ConversationState::default();
        let reports = ConversationReports::default();
        report_conversation_state(local_caller("main"), &reports, &state, flags(true, false)).unwrap();
        report_conversation_state(local_caller("overlay"), &reports, &state, flags(false, true)).unwrap();
        assert_eq!(state.flags(), flags(true, true));
        reports.clear_window("overlay", &state);
        assert_eq!(state.flags(), flags(true, false), "overlay cleanup keeps main busy");
        reports.clear_window("main", &state);
        assert_eq!(state.flags(), flags(false, false));
        report_conversation_state(local_caller("overlay"), &reports, &state, flags(true, false)).unwrap();
        reports.clear_window("main", &state);
        assert_eq!(state.flags(), flags(true, false), "clearing main keeps overlay busy");
        reports.clear_window("other", &state);
        assert_eq!(state.flags(), flags(true, false), "unknown labels cannot clear tracked windows");
        reports.clear_window("overlay", &state);
        assert_eq!(state.flags(), flags(false, false));
    }
}

#[cfg(test)]
mod intent_routing_tests {
    use super::{deliver_intent, intent_target, EventTarget, IntentTarget, WindowState};

    fn window(visible: bool, minimized: bool, focused: bool) -> WindowState {
        WindowState {
            present: true,
            visible,
            minimized,
            focused,
        }
    }

    fn unavailable() -> WindowState {
        WindowState::absent()
    }

    fn delivered(states: &[(WindowState, WindowState)]) -> Vec<(usize, IntentTarget)> {
        let mut deliveries = Vec::new();
        for (index, &(main, overlay)) in states.iter().enumerate() {
            deliver_intent(main, overlay, index, |target, intent| {
                deliveries.push((intent, target));
            });
        }
        deliveries
    }

    #[test]
    fn focused_visible_main_wins_when_both_windows_are_shown() {
        assert_eq!(
            intent_target(window(true, false, true), window(true, false, false)),
            Some(IntentTarget::Main)
        );
        assert_eq!(
            intent_target(window(true, false, false), window(true, false, true)),
            Some(IntentTarget::Overlay)
        );
    }

    #[test]
    fn visible_overlay_without_focus_is_the_deliberate_fallback() {
        assert_eq!(
            intent_target(window(true, false, false), window(true, false, false)),
            Some(IntentTarget::Overlay)
        );
        assert_eq!(
            intent_target(window(false, false, false), window(true, false, false)),
            Some(IntentTarget::Overlay)
        );
        assert_eq!(
            intent_target(unavailable(), window(true, false, false)),
            Some(IntentTarget::Overlay)
        );
    }

    #[test]
    fn visible_main_receives_when_the_overlay_is_hidden_minimized_or_unavailable() {
        for overlay in [
            window(false, false, false),
            window(true, true, false),
            unavailable(),
        ] {
            assert_eq!(
                intent_target(window(true, false, false), overlay),
                Some(IntentTarget::Main)
            );
        }
    }

    #[test]
    fn hidden_or_minimized_main_is_the_single_delivery_fallback_without_an_eligible_overlay() {
        assert_eq!(
            intent_target(window(true, true, true), window(false, false, true)),
            Some(IntentTarget::Main)
        );
        assert_eq!(
            intent_target(window(false, false, true), window(true, true, true)),
            Some(IntentTarget::Main)
        );
        assert_eq!(intent_target(unavailable(), unavailable()), None);
        assert_eq!(
            delivered(&[(window(false, false, false), window(false, false, false))]),
            [(0, IntentTarget::Main)]
        );
        assert_eq!(
            intent_target(window(true, false, false), window(true, true, true)),
            Some(IntentTarget::Main)
        );
        assert_eq!(
            intent_target(window(true, true, true), window(true, false, false)),
            Some(IntentTarget::Overlay)
        );
    }

    #[test]
    fn switching_to_the_overlay_and_back_delivers_each_intent_exactly_once() {
        let deliveries = delivered(&[
            (window(true, false, true), window(false, false, false)),
            (window(true, false, false), window(true, false, true)),
            (window(true, false, false), window(true, false, true)),
            (window(true, false, true), window(false, false, false)),
        ]);
        assert_eq!(
            deliveries,
            [
                (0, IntentTarget::Main),
                (1, IntentTarget::Overlay),
                (2, IntentTarget::Overlay),
                (3, IntentTarget::Main),
            ]
        );
    }

    #[test]
    fn hidden_main_fallback_is_single_and_absent_main_receives_nothing() {
        assert_eq!(intent_target(window(false, false, false), unavailable()), Some(IntentTarget::Main));
        assert_eq!(intent_target(unavailable(), window(true, true, false)), None);
        assert_eq!(
            delivered(&[
                (window(false, false, false), unavailable()),
                (unavailable(), window(true, true, false)),
            ]),
            [(0, IntentTarget::Main)]
        );
        assert_eq!(IntentTarget::Main.label(), "main");
        assert_eq!(IntentTarget::Overlay.label(), "overlay");
        assert_eq!(
            IntentTarget::Main.event_target(),
            EventTarget::webview_window("main")
        );
        assert_eq!(
            IntentTarget::Overlay.event_target(),
            EventTarget::webview_window("overlay")
        );
    }
}

#[tauri::command]
pub(crate) fn mod_host_get_snapshot(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ModHostState>,
) -> Result<Snapshot, String> {
    let caller = caller_for(&window, &state)?;
    state.snapshot(&caller).map_err(|error| error.to_owned())
}

#[tauri::command]
pub(crate) fn mod_host_list(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ModHostState>,
) -> Result<Snapshot, String> {
    let caller = caller_for(&window, &state)?;
    state.list(&caller).map_err(|error| error.to_owned())
}

#[tauri::command]
pub(crate) fn mod_host_projection(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ModHostState>,
) -> Result<BubbleProjection, String> {
    let caller = caller_for(&window, &state)?;
    state.projection(&caller).map_err(|error| error.to_owned())
}

#[tauri::command]
pub(crate) fn mod_host_companion_view(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ModHostState>,
) -> Result<CompanionView, String> {
    let caller = caller_for(&window, &state)?;
    state.companion_view(&caller).map_err(|error| error.to_owned())
}

/// The one read of a screens mod: main-window only, and it publishes nothing.
/// An absent `screenId` resolves the package's single declared screen.
#[tauri::command]
pub(crate) fn mod_host_screen_load(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ModHostState>,
    id: String,
    screen_id: Option<String>,
) -> Result<ScreenView, String> {
    let caller = caller_for(&window, &state)?;
    state
        .screen_load(&caller, &id, screen_id.as_deref())
        .map_err(|error| error.to_owned())
}

#[tauri::command]
pub(crate) fn mod_host_screen_create(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ModHostState>,
    id: String,
    screen_id: String,
    expected_revision: u64,
    values: serde_json::Map<String, Value>,
) -> Result<RecordWrite, String> {
    let caller = caller_for(&window, &state)?;
    state
        .screen_create(&caller, &id, &screen_id, expected_revision, values)
        .map_err(|error| error.to_owned())
}

#[tauri::command]
pub(crate) fn mod_host_screen_edit(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ModHostState>,
    id: String,
    screen_id: String,
    expected_revision: u64,
    record_id: String,
    values: serde_json::Map<String, Value>,
) -> Result<RecordWrite, String> {
    let caller = caller_for(&window, &state)?;
    let record = record_id.as_str();
    state
        .screen_edit(&caller, &id, &screen_id, expected_revision, record, values)
        .map_err(|error| error.to_owned())
}

#[tauri::command]
pub(crate) fn mod_host_screen_delete(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ModHostState>,
    id: String,
    screen_id: String,
    expected_revision: u64,
    record_id: String,
) -> Result<RecordWrite, String> {
    let caller = caller_for(&window, &state)?;
    state
        .screen_delete(&caller, &id, &screen_id, expected_revision, &record_id)
        .map_err(|error| error.to_owned())
}

#[tauri::command]
pub(crate) fn mod_host_screen_select(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ModHostState>,
    id: String,
    screen_id: String,
    expected_revision: u64,
    record_id: String,
) -> Result<RecordWrite, String> {
    let caller = caller_for(&window, &state)?;
    state
        .screen_select(&caller, &id, &screen_id, expected_revision, &record_id)
        .map_err(|error| error.to_owned())
}

#[tauri::command]
pub(crate) fn mod_host_companion_apply(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ModHostState>,
    id: String,
    screen_id: String,
    expected_revision: u64,
    record_id: String,
    takeover: bool,
    expected_owner: Option<String>,
    expected_applied_revision: Option<u64>,
) -> Result<(), String> {
    let caller = caller_for(&window, &state)?;
    state
        .companion_apply(
            &caller,
            &id,
            &screen_id,
            expected_revision,
            &record_id,
            takeover,
            expected_owner.as_deref(),
            expected_applied_revision,
        )
        .map_err(|error| error.to_owned())
}

#[tauri::command]
pub(crate) fn mod_host_companion_clear(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ModHostState>,
) -> Result<(), String> {
    let caller = caller_for(&window, &state)?;
    state.companion_clear(&caller).map_err(|error| error.to_owned())
}

#[tauri::command]
pub(crate) fn mod_host_inspect_import(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ModHostState>,
    path: String,
) -> Result<CandidateView, String> {
    let caller = caller_for(&window, &state)?;
    state
        .inspect_import(&caller, &path)
        .map_err(|error| error.to_owned())
}

#[tauri::command]
pub(crate) fn mod_host_approve_import(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ModHostState>,
    path: String,
    expected_revision: u64,
    expected_digest: String,
) -> Result<Snapshot, String> {
    let caller = caller_for(&window, &state)?;
    state
        .approve_import(&caller, &path, expected_revision, &expected_digest)
        .map_err(|error| error.to_owned())
}

#[tauri::command]
pub(crate) fn mod_host_install(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ModHostState>,
    path: String,
    expected_revision: u64,
    expected_digest: String,
) -> Result<Snapshot, String> {
    let caller = caller_for(&window, &state)?;
    state
        .install(&caller, &path, expected_revision, &expected_digest)
        .map_err(|error| error.to_owned())
}

#[tauri::command]
pub(crate) fn mod_host_update(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ModHostState>,
    path: String,
    expected_revision: u64,
    expected_digest: String,
    capability_consent: bool,
) -> Result<Snapshot, String> {
    let caller = caller_for(&window, &state)?;
    state
        .update(
            &caller,
            &path,
            expected_revision,
            &expected_digest,
            capability_consent,
        )
        .map_err(|error| error.to_owned())
}

#[tauri::command]
pub(crate) fn mod_host_activate(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ModHostState>,
    id: String,
    expected_revision: u64,
) -> Result<Snapshot, String> {
    let caller = caller_for(&window, &state)?;
    state
        .activate(&caller, &id, expected_revision)
        .map_err(|error| error.to_owned())
}

#[tauri::command]
pub(crate) fn mod_host_deactivate(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ModHostState>,
    id: String,
    expected_revision: u64,
) -> Result<Snapshot, String> {
    let caller = caller_for(&window, &state)?;
    state
        .deactivate(&caller, &id, expected_revision)
        .map_err(|error| error.to_owned())
}

#[tauri::command]
pub(crate) fn mod_host_rollback(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ModHostState>,
    id: String,
    expected_revision: u64,
) -> Result<Snapshot, String> {
    let caller = caller_for(&window, &state)?;
    state
        .rollback(&caller, &id, expected_revision)
        .map_err(|error| error.to_owned())
}

#[tauri::command]
pub(crate) fn mod_host_uninstall(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ModHostState>,
    id: String,
    expected_revision: u64,
) -> Result<Snapshot, String> {
    let caller = caller_for(&window, &state)?;
    state
        .uninstall(&caller, &id, expected_revision)
        .map_err(|error| error.to_owned())
}

#[tauri::command]
pub(crate) fn mod_host_set_settings(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ModHostState>,
    id: String,
    settings: BTreeMap<String, Value>,
    expected_revision: u64,
) -> Result<Snapshot, String> {
    let caller = caller_for(&window, &state)?;
    state
        .set_settings(&caller, &id, settings, expected_revision)
        .map_err(|error| error.to_owned())
}

#[tauri::command]
pub(crate) fn mod_host_purge(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ModHostState>,
    id: String,
    expected_revision: u64,
    confirmed: bool,
) -> Result<Snapshot, String> {
    let caller = caller_for(&window, &state)?;
    state
        .purge(&caller, &id, expected_revision, confirmed)
        .map_err(|error| error.to_owned())
}

#[tauri::command]
pub(crate) fn mod_host_revoke(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ModHostState>,
    id: String,
    expected_revision: u64,
) -> Result<Snapshot, String> {
    let caller = caller_for(&window, &state)?;
    state
        .revoke(&caller, &id, expected_revision)
        .map_err(|error| error.to_owned())
}

#[tauri::command(async)]
pub(crate) fn mod_host_process_start(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ModHostState>,
    id: String,
) -> Result<ProcessView, String> {
    let caller = caller_for(&window, &state)?;
    state
        .process_start(&caller, &id)
        .map_err(|error| error.to_owned())
}

#[tauri::command(async)]
pub(crate) fn mod_host_process_stop(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ModHostState>,
    id: String,
) -> Result<ProcessView, String> {
    let caller = caller_for(&window, &state)?;
    state
        .process_stop(&caller, &id)
        .map_err(|error| error.to_owned())
}

#[tauri::command(async)]
pub(crate) fn mod_host_process_pause(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ModHostState>,
    id: String,
) -> Result<ProcessView, String> {
    let caller = caller_for(&window, &state)?;
    state
        .process_pause(&caller, &id)
        .map_err(|error| error.to_owned())
}

#[tauri::command(async)]
pub(crate) fn mod_host_process_resume(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ModHostState>,
    id: String,
) -> Result<ProcessView, String> {
    let caller = caller_for(&window, &state)?;
    state
        .process_resume(&caller, &id)
        .map_err(|error| error.to_owned())
}

// The projection needs no I/O, but Slot can be held by a handshake or reap.
// Dispatch away from the main window's thread, like start and stop.
#[tauri::command(async)]
pub(crate) fn mod_host_process_status(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ModHostState>,
) -> Result<ProcessStatus, String> {
    let caller = caller_for(&window, &state)?;
    state
        .process_status(&caller)
        .map_err(|error| error.to_owned())
}

#[cfg(test)]
mod tests {
    use super::super::companion::{PendingCompanionChoice, MAX_BYTES};
    use super::super::host::{DocumentGeneration, DocumentReady, TurnEndOutcome, TurnToken, TurnWindow, LOCAL_SOURCE};
    use super::super::import::sha256;
    use super::super::store::{retry_reopen_while_busy, REOPEN_BUSY_DEADLINE};
    use super::*;
    use serde_json::{json, Value};
    use std::{
        fs,
        path::{Path, PathBuf},
        sync::{Arc, Barrier, Condvar},
    };
    use tauri::Url;

    fn policy() -> OriginPolicy {
        OriginPolicy::for_tests(&["tauri://localhost"])
    }

    fn trusted_url() -> Url {
        Url::parse("tauri://localhost/app").unwrap()
    }

    fn caller(label: &str) -> Caller {
        Caller::from_parts(label, &trusted_url(), &policy()).unwrap()
    }

    fn main_caller() -> Caller {
        caller("main")
    }

    struct RecordingSink {
        revisions: std::sync::Mutex<Vec<u64>>,
        companion_revisions: std::sync::Mutex<Vec<u64>>,
        process: std::sync::Mutex<Vec<(String, ProcessView)>>,
        intents: std::sync::Mutex<Vec<Intent>>,
        wake_stops: std::sync::Mutex<Vec<(WakeStopTarget, WakeStopEvent)>>,
        /// Pauses the next process publish until the test releases it, proving
        /// that no slot lock is held while a sink runs. `skip_next` lets one
        /// publish through first, so a test can park on a later event.
        pause: std::sync::atomic::AtomicBool,
        skip_next: std::sync::atomic::AtomicBool,
        pause_revision: std::sync::atomic::AtomicBool,
        entered: Barrier,
        release: Barrier,
    }

    impl Default for RecordingSink {
        fn default() -> Self {
            Self {
                revisions: std::sync::Mutex::new(Vec::new()),
                companion_revisions: std::sync::Mutex::new(Vec::new()),
                process: std::sync::Mutex::new(Vec::new()),
                intents: std::sync::Mutex::new(Vec::new()),
                wake_stops: std::sync::Mutex::new(Vec::new()),
                pause: std::sync::atomic::AtomicBool::new(false),
                skip_next: std::sync::atomic::AtomicBool::new(false),
                pause_revision: std::sync::atomic::AtomicBool::new(false),
                entered: Barrier::new(2),
                release: Barrier::new(2),
            }
        }
    }

    impl RecordingSink {
        fn revisions(&self) -> Vec<u64> {
            self.revisions.lock().unwrap().clone()
        }

        fn companion_revisions(&self) -> Vec<u64> {
            self.companion_revisions.lock().unwrap().clone()
        }

        /// The observable process stream in publish order.
        fn phases(&self) -> Vec<(&'static str, u64)> {
            self.process
                .lock()
                .unwrap()
                .iter()
                .map(|(_, view)| (view.state, view.sequence))
                .collect()
        }

        /// The accepted intents in publish order.
        fn intents(&self) -> Vec<Intent> {
            self.intents.lock().unwrap().clone()
        }

        fn wake_stops(&self) -> Vec<(WakeStopTarget, WakeStopEvent)> {
            self.wake_stops.lock().unwrap().clone()
        }

        fn clear(&self) {
            self.revisions.lock().unwrap().clear();
            self.companion_revisions.lock().unwrap().clear();
            self.process.lock().unwrap().clear();
            self.intents.lock().unwrap().clear();
            self.wake_stops.lock().unwrap().clear();
        }
    }

    impl InvalidationSink for RecordingSink {
        fn publish(&self, revision: u64) {
            if self.pause_revision.swap(false, std::sync::atomic::Ordering::SeqCst) {
                self.entered.wait();
                self.release.wait();
            }
            self.revisions.lock().unwrap().push(revision);
        }

        fn companion_revision(&self, revision: u64) {
            self.companion_revisions.lock().unwrap().push(revision);
        }

        fn process(&self, id: &str, view: ProcessView) {
            let skipped = self
                .skip_next
                .swap(false, std::sync::atomic::Ordering::SeqCst);
            if !skipped && self.pause.swap(false, std::sync::atomic::Ordering::SeqCst) {
                self.entered.wait();
                self.release.wait();
            }
            self.process.lock().unwrap().push((id.to_owned(), view));
        }

        fn intent(&self, intent: Intent) {
            self.intents.lock().unwrap().push(intent);
        }

        fn wake_stop(&self, target: WakeStopTarget, event: WakeStopEvent) -> bool {
            self.wake_stops.lock().unwrap().push((target, event));
            true
        }
    }

    fn start_at(root: &Path, safe_mode: bool) -> (Arc<ModHostState>, Arc<RecordingSink>) {
        let sink = Arc::new(RecordingSink::default());
        let state = Arc::new(ModHostState::start(root, safe_mode, policy(), sink.clone()));
        (state, sink)
    }

    fn start(root: &Path) -> (Arc<ModHostState>, Arc<RecordingSink>) {
        start_at(root, false)
    }

    /// Reopens the host whose store this test just dropped or shut down. Tests
    /// fork worker children in one process, and a forked child keeps the
    /// inherited `registry.lock` duplicate until it execs, so an immediate
    /// reopen can be refused with `E_BUSY`; `retry_reopen_while_busy` documents
    /// the deadline and reports the real holders if it expires. Test-only:
    /// production opens the store once (`lib.rs`) and never reopens it, and the
    /// by-design busy assertions keep calling `start` directly while the first
    /// state is still alive.
    fn reopen_at(root: &Path, safe_mode: bool) -> (Arc<ModHostState>, Arc<RecordingSink>) {
        retry_reopen_while_busy(root, REOPEN_BUSY_DEADLINE, || {
            let sink = Arc::new(RecordingSink::default());
            let state = Arc::new(ModHostState::start(root, safe_mode, policy(), sink.clone()));
            match state.snapshot(&main_caller()) {
                Err("E_BUSY") => Err("E_BUSY"),
                _ => Ok((state, sink)),
            }
        })
    }

    fn reopen(root: &Path) -> (Arc<ModHostState>, Arc<RecordingSink>) {
        reopen_at(root, false)
    }

    fn data_manifest(id: &str, version: &str, capabilities: &[&str], settings: Value) -> Vec<u8> {
        serde_json::to_vec(&json!({
            "schemaVersion": 1,
            "id": id,
            "version": version,
            "hostApi": {"min": "1.0.0", "max": "1.0.0"},
            "capabilities": capabilities,
            "exclusive": [],
            "settings": settings,
        }))
        .unwrap()
    }

    fn bubble_manifest(id: &str, version: &str, default_mode: &str) -> Vec<u8> {
        serde_json::to_vec(&json!({
            "schemaVersion": 1,
            "id": id,
            "version": version,
            "hostApi": {"min": "1.0.0", "max": "1.0.0"},
            "capabilities": ["bubble.visibility"],
            "exclusive": ["ui.bubble.visibility"],
            "settings": {
                "mode": {
                    "type": "enum",
                    "values": ["observe", "hide-when-present", "show-normal"],
                    "default": default_mode
                }
            },
            "contribution": {
                "kind": "speech-bubble",
                "windows": ["main", "overlay"],
                "modeSetting": "mode"
            }
        }))
        .unwrap()
    }

    fn input(directory: &Path, name: &str, bytes: &[u8]) -> PathBuf {
        let path = directory.join(name);
        fs::write(&path, bytes).unwrap();
        path
    }

    fn path_string(path: &Path) -> &str {
        path.to_str().unwrap()
    }

    fn install_fixture(
        state: &ModHostState,
        path: &Path,
        bytes: &[u8],
        expected_revision: u64,
    ) -> u64 {
        let digest = sha256(bytes);
        let approved = state
            .approve_import(
                &main_caller(),
                path_string(path),
                expected_revision,
                &digest,
            )
            .unwrap();
        state
            .install(
                &main_caller(),
                path_string(path),
                approved.revision,
                &digest,
            )
            .unwrap()
            .revision
    }

    #[test]
    fn caller_identity_comes_from_the_window_and_trusted_origin() {
        assert_eq!(
            Caller::from_parts("main", &trusted_url(), &policy())
                .unwrap()
                .role(),
            Role::Main
        );
        assert_eq!(
            Caller::from_parts("overlay", &trusted_url(), &policy())
                .unwrap()
                .role(),
            Role::Overlay
        );
        assert_eq!(
            Caller::from_parts("popup", &trusted_url(), &policy())
                .unwrap()
                .role(),
            Role::Other
        );

        // A supplied label is not trusted when the real webview origin differs.
        let external = Url::parse("https://example.com/app").unwrap();
        assert_eq!(
            Caller::from_parts("main", &external, &policy()).err(),
            Some("E_UNAUTHORIZED")
        );
        let local_dev = Url::parse("http://localhost:5173/app").unwrap();
        assert_eq!(
            Caller::from_parts("main", &local_dev, &policy()).err(),
            Some("E_UNAUTHORIZED")
        );

        // The configured dev origin is trusted only through the app config.
        let mut config = tauri::Config::default();
        config.build.dev_url = Some(local_dev.clone());
        let configured = OriginPolicy::from_config(&config);
        assert_eq!(
            Caller::from_parts("main", &local_dev, &configured)
                .unwrap()
                .role(),
            Role::Main
        );
    }

    #[test]
    fn mod_ui_origin_is_never_a_trusted_caller_origin() {
        // The policy explicitly allows every input so these assertions exercise
        // the mod UI origin guard, not the general allowlist.
        let permissive = OriginPolicy::for_tests(&[
            "modora-mod://x",
            "http://modora-mod.localhost",
            "https://modora-mod.localhost:1234",
            "http://modora-mod.localhost.evil.com",
            "http://xmodora-mod.localhost",
            "tauri://localhost",
            "http://tauri.localhost",
            "http://localhost:1420",
        ]);
        for origin in [
            "modora-mod://x/a/1.0.0/ui/index.html",
            "MODORA-MOD://x/a/1.0.0/ui/index.html",
            "http://modora-mod.localhost/a/1.0.0/ui/index.html",
            "https://modora-mod.localhost:1234/a/1.0.0/ui/index.html",
            "http://MODORA-MOD.LOCALHOST/a/1.0.0/ui/index.html",
        ] {
            let url = Url::parse(origin).unwrap();
            assert_eq!(
                Caller::from_parts("main", &url, &permissive).err(),
                Some("E_MOD_UI_ORIGIN"),
                "{origin}"
            );
        }
        // The guard runs before the allowlist, so even the default policy
        // reports the explicit mod UI rejection rather than a generic origin.
        let mod_ui = Url::parse("modora-mod://x/a/1.0.0/ui/index.html").unwrap();
        assert_eq!(
            Caller::from_parts("main", &mod_ui, &policy()).err(),
            Some("E_MOD_UI_ORIGIN")
        );
        for origin in [
            "tauri://localhost/",
            "http://tauri.localhost/",
            "http://localhost:1420/",
            "http://modora-mod.localhost.evil.com/a/1.0.0/ui/index.html",
            "http://xmodora-mod.localhost/a/1.0.0/ui/index.html",
        ] {
            let url = Url::parse(origin).unwrap();
            assert_eq!(
                Caller::from_parts("main", &url, &permissive)
                    .unwrap()
                    .role(),
                Role::Main,
                "{origin}"
            );
        }
    }

    #[test]
    fn mod_ui_origin_matches_only_the_scheme_or_exact_host() {
        for origin in [
            "modora-mod://x/a/1.0.0/ui/index.html",
            "MODORA-MOD://x/a/1.0.0/ui/index.html",
            "http://modora-mod.localhost/a/1.0.0/ui/index.html",
            "https://modora-mod.localhost:1234/a/1.0.0/ui/index.html",
            "http://MODORA-MOD.LOCALHOST/a/1.0.0/ui/index.html",
        ] {
            let url = Url::parse(origin).unwrap();
            assert!(is_mod_ui_origin(&url), "{origin}");
        }
        for origin in [
            "tauri://localhost/",
            "http://tauri.localhost/",
            "http://localhost:1420/",
            "http://modora-mod.localhost.evil.com/a/1.0.0/ui/index.html",
            "http://xmodora-mod.localhost/a/1.0.0/ui/index.html",
        ] {
            let url = Url::parse(origin).unwrap();
            assert!(!is_mod_ui_origin(&url), "{origin}");
        }
    }

    #[test]
    fn unauthorized_admin_is_rejected_before_candidate_io() {
        let directory = tempfile::tempdir().unwrap();
        let (state, sink) = start(&directory.path().join("host"));
        let invalid = input(directory.path(), "invalid.json", b"{not json");
        let path = path_string(&invalid);

        assert_eq!(
            state
                .approve_import(&caller("overlay"), path, 0, "00")
                .err(),
            Some("E_UNAUTHORIZED")
        );
        assert_eq!(
            state.install(&caller("popup"), path, 0, "00").err(),
            Some("E_UNAUTHORIZED")
        );
        assert_eq!(
            state.snapshot(&caller("overlay")).err(),
            Some("E_UNAUTHORIZED")
        );
        assert_eq!(sink.revisions(), Vec::<u64>::new());
        assert_eq!(state.projection(&main_caller()).unwrap().revision, 0);

        // The same bytes reach candidate validation only after authorization.
        assert_eq!(
            state.install(&main_caller(), path, 0, "00").err(),
            Some("E_SCHEMA")
        );
    }

    #[test]
    fn overlay_gets_only_the_limited_bubble_projection() {
        let directory = tempfile::tempdir().unwrap();
        let (state, _) = start(&directory.path().join("host"));
        let bytes = bubble_manifest("fixture.bubble", "1.0.0", "observe");
        let path = input(directory.path(), "bubble.json", &bytes);

        let installed = install_fixture(&state, &path, &bytes, 0);
        let active = state
            .activate(&main_caller(), "fixture.bubble", installed)
            .unwrap();
        let projection = state.projection(&caller("overlay")).unwrap();
        assert_eq!(projection.revision, active.revision);
        assert_eq!(projection.bubble.owner.as_deref(), Some("fixture.bubble"));
        assert_eq!(projection.bubble.mode, "observe");

        let document = serde_json::to_value(&projection).unwrap();
        let keys: std::collections::BTreeSet<&str> = document
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(keys, ["bubble", "revision"].into_iter().collect());
        let text = serde_json::to_string(&projection).unwrap();
        assert!(!text.contains("source"));
        assert!(!text.contains("digest"));
        assert!(!text.contains("provenance"));
        assert!(!text.contains("settings"));

        assert_eq!(
            state.snapshot(&caller("overlay")).err(),
            Some("E_UNAUTHORIZED")
        );
        assert_eq!(
            state.snapshot(&caller("popup")).err(),
            Some("E_UNAUTHORIZED")
        );
        assert_eq!(state.snapshot(&main_caller()).unwrap().mods.len(), 1);
        assert_eq!(state.projection(&caller("popup")).unwrap(), projection);
        // Main and overlay resolve the same global Bubble policy.
        assert_eq!(state.projection(&main_caller()).unwrap(), projection);

        let invalidation = serde_json::to_value(Invalidation { revision: 7 }).unwrap();
        assert_eq!(invalidation, json!({"revision": 7}));
    }

    #[test]
    fn admin_inspection_reports_the_validated_schema_without_mutation() {
        let directory = tempfile::tempdir().unwrap();
        let (state, sink) = start(&directory.path().join("host"));
        let schema = json!({
            "enabled": {"type": "boolean", "default": true},
            "limit": {"type": "integer", "min": 1, "max": 3, "default": 2},
            "label": {"type": "string", "maxLength": 4, "default": "auto"},
            "mode": {"type": "enum", "values": ["observe", "show-normal"], "default": "observe"}
        });
        let bytes = data_manifest("fixture.data", "1.0.0", &[], schema.clone());
        let path = input(directory.path(), "mod.json", &bytes);

        // The existing require_main check in inspect_import precedes candidate IO.
        for label in ["overlay", "popup"] {
            assert_eq!(
                state.inspect_import(&caller(label), path_string(&path)).err(),
                Some("E_UNAUTHORIZED")
            );
        }
        let before = state.snapshot(&main_caller()).unwrap();
        let preview = state
            .inspect_import(&main_caller(), path_string(&path))
            .unwrap();
        let document = serde_json::to_value(preview).unwrap();
        assert_eq!(document["settingsSchema"], schema);
        assert_eq!(document["digest"], sha256(&bytes));
        assert_eq!(state.snapshot(&main_caller()).unwrap(), before);
        assert!(sink.revisions().is_empty());
    }

    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn process_import_fixture(arch: &str) -> Value {
        json!({
            "schemaVersion": 2, "kind": "process", "id": "fixture.worker", "version": "1.0.0",
            "hostApi": {"min": "1.0.0", "max": "1.0.0"}, "entry": "bin/worker",
            "platforms": [{"os": "linux", "arch": arch, "digest": sha256(b"fixture worker")}],
            "capabilities": ["audio.frames", "conversation.intent", "status.publish"],
            "settings": {"enabled": {"type": "boolean", "default": true}},
        })
    }

    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn process_manifest_for(version: &str, capabilities: &[&str], digest: &str) -> Vec<u8> {
        serde_json::to_vec(&json!({
            "schemaVersion": 2, "kind": "process", "id": "fixture.worker", "version": version,
            "hostApi": {"min": "1.0.0", "max": "1.0.0"}, "entry": "bin/worker",
            "platforms": [{"os": "linux", "arch": std::env::consts::ARCH, "digest": digest}],
            "capabilities": capabilities,
            "settings": {"enabled": {"type": "boolean", "default": true}},
        }))
        .unwrap()
    }

    /// A source tree with one verified entry, its `mod.json` bytes and a host root.
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    struct Process {
        temp: tempfile::TempDir,
        root: PathBuf,
        path: PathBuf,
        digest: String,
        bytes: Vec<u8>,
    }

    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    impl Process {
        fn new(version: &str, capabilities: &[&str]) -> Self {
            use std::os::unix::fs::PermissionsExt;
            let temp = tempfile::tempdir().unwrap();
            let source = temp.path().join("source");
            fs::create_dir_all(source.join("bin")).unwrap();
            let entry = input(&source.join("bin"), "worker", b"fixture worker");
            fs::set_permissions(&entry, fs::Permissions::from_mode(0o700)).unwrap();
            let digest = sha256(b"fixture worker");
            let root = temp.path().join("host");
            let path = source.join("mod.json");
            let mut process = Self { temp, root, path, digest, bytes: Vec::new() };
            process.publish(version, capabilities);
            process
        }

        /// Rewrites `mod.json`; the verified entry bytes stay unchanged.
        fn publish(&mut self, version: &str, capabilities: &[&str]) {
            self.bytes = process_manifest_for(version, capabilities, &self.digest);
            fs::write(&self.path, &self.bytes).unwrap();
        }
    }

    /// Sets the fixture's only setting through the public settings command.
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn set_enabled(state: &ModHostState, caller: &Caller, value: bool, rev: u64) -> Snapshot {
        let settings = BTreeMap::from([("enabled".to_owned(), json!(value))]);
        state.set_settings(caller, "fixture.worker", settings, rev).unwrap()
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn process_preview_and_digest_bound_approval_defer_installation() {
        use std::os::unix::fs::PermissionsExt;
        let source = tempfile::tempdir().unwrap();
        let (state, sink) = start(&source.path().join("host"));
        let caller = main_caller();
        let manifest = process_import_fixture(std::env::consts::ARCH);
        let bytes = serde_json::to_vec(&manifest).unwrap();
        let path = input(source.path(), "mod.json", &bytes);
        let bin = source.path().join("bin");
        fs::create_dir(&bin).unwrap();
        let entry = input(&bin, "worker", b"fixture worker");
        fs::set_permissions(&entry, fs::Permissions::from_mode(0o700)).unwrap();
        let before = state.snapshot(&caller).unwrap();
        let digest = sha256(&bytes);

        assert_eq!(
            serde_json::to_value(state.inspect_import(&caller, path_string(&path)).unwrap()).unwrap(),
            json!({"id": "fixture.worker", "version": "1.0.0", "digest": digest,
                "kind": "process", "capabilities": manifest["capabilities"], "exclusive": false,
                "requiresConsent": false, "settingsSchema": manifest["settings"]})
        );
        assert_eq!(state.snapshot(&caller).unwrap(), before);
        assert!(sink.revisions().is_empty());
        assert_eq!(
            state.approve_import(&caller, path_string(&path), 0, "wrong").err(), Some("E_DIGEST")
        );
        assert_eq!(state.snapshot(&caller).unwrap(), before);
        let approved = state.approve_import(&caller, path_string(&path), 0, &digest).unwrap();
        assert_eq!(approved.revision, 1);
        assert!(approved.mods.is_empty());
        let installed = state.install(&caller, path_string(&path), 1, &digest).unwrap();
        assert_eq!(installed.revision, 2);
        assert_eq!(installed.mods.len(), 1);
        assert!(!installed.mods[0].active);
        assert_eq!(sink.revisions(), [1, 2]);
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn process_preview_and_approval_verify_the_entry_and_current_platform() {
        use std::os::unix::fs::{PermissionsExt, symlink};
        let source = tempfile::tempdir().unwrap();
        let (state, sink) = start(&source.path().join("host"));
        let caller = main_caller();
        let before = state.snapshot(&caller).unwrap();
        let arch = std::env::consts::ARCH;
        let other_arch = if arch == "x86_64" { "aarch64" } else { "x86_64" };
        let bytes = serde_json::to_vec(&process_import_fixture(arch)).unwrap();
        let path = input(source.path(), "mod.json", &bytes);
        let verify = |code, digest: &str| {
            assert_eq!(state.inspect_import(&caller, path_string(&path)).err(), Some(code));
            assert_eq!(state.approve_import(&caller, path_string(&path), 0, digest).err(), Some(code));
            assert_eq!(state.snapshot(&caller).unwrap(), before);
            assert!(sink.revisions().is_empty());
        };
        let digest = sha256(&bytes);
        verify("E_ENTRY", &digest);
        let bin = source.path().join("bin");
        fs::create_dir(&bin).unwrap();
        let entry = input(&bin, "worker", b"unexpected worker");
        fs::set_permissions(&entry, fs::Permissions::from_mode(0o600)).unwrap();
        verify("E_ENTRY", &digest);
        fs::set_permissions(&entry, fs::Permissions::from_mode(0o700)).unwrap();
        verify("E_DIGEST", &digest);
        fs::write(&entry, b"fixture worker").unwrap();
        fs::rename(&entry, bin.join("target")).unwrap();
        symlink(bin.join("target"), &entry).unwrap();
        verify("E_ENTRY", &digest);
        fs::remove_file(&entry).unwrap();
        fs::rename(bin.join("target"), &entry).unwrap();
        let real_bin = source.path().join("real-bin");
        fs::rename(&bin, &real_bin).unwrap();
        symlink(&real_bin, &bin).unwrap();
        verify("E_ENTRY", &digest);
        let other = serde_json::to_vec(&process_import_fixture(other_arch)).unwrap();
        fs::write(&path, &other).unwrap();
        verify("E_PLATFORM", &sha256(&other));
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn process_install_places_only_the_verified_files_and_activation_does_not_run_them() {
        use std::os::unix::fs::PermissionsExt;
        let caps = ["audio.frames", "conversation.intent", "status.publish"];
        let mut process = Process::new("1.0.0", &caps);
        let source = process.temp.path().join("source");
        let marker = process.temp.path().join("worker-ran");
        let worker = format!("#!/bin/sh\ntouch '{}'\n", marker.display());
        let entry = source.join("bin/worker");
        fs::write(&entry, &worker).unwrap();
        fs::set_permissions(&entry, fs::Permissions::from_mode(0o751)).unwrap();
        input(&source, "extra-model.bin", b"not part of the package");
        process.digest = sha256(worker.as_bytes());
        process.publish("1.0.0", &caps);
        let (state, sink) = start(&process.root);
        let caller = main_caller();
        let installed = install_fixture(&state, &process.path, &process.bytes, 0);
        assert_eq!(installed, 2);
        let published = process.root.join("packages/fixture.worker");
        let package = published.join("1.0.0");
        let names = |dir: &Path| {
            let mut values: Vec<_> = fs::read_dir(dir).unwrap()
                .map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
            values.sort();
            values
        };
        assert_eq!(names(&package), ["bin", "mod.json"]);
        assert_eq!(names(&package.join("bin")), ["worker"]);
        assert_eq!(fs::read(package.join("mod.json")).unwrap(), process.bytes);
        let stored = package.join("bin/worker");
        assert_eq!(fs::read(&stored).unwrap(), worker.as_bytes());
        for path in [&published, &package, &package.join("bin"), &stored] {
            assert_eq!(fs::metadata(path).unwrap().permissions().mode() & 0o777, 0o700);
        }
        let installed_view = state.snapshot(&caller).unwrap();
        assert_eq!(serde_json::to_value(&installed_view.mods[0]).unwrap()["kind"], "process");
        assert!(!installed_view.mods[0].active);
        assert_eq!(installed_view.mods[0].settings["enabled"], true);
        let active = state.activate(&caller, "fixture.worker", installed).unwrap();
        assert_eq!(active.revision, 3);
        assert!(active.mods[0].active);
        assert_eq!(active.bubble, installed_view.bubble);
        assert!(!marker.exists());
        assert_eq!(sink.revisions(), [1, 2, 3]);
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn process_rejects_a_colliding_or_oversized_entry_without_mutation() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let (state, sink) = start(&temp.path().join("host"));
        let caller = main_caller();
        let before = state.snapshot(&caller).unwrap();
        let path = temp.path().join("mod.json");
        for entry in ["mod.json", "mod.json/bin/worker"] {
            let mut manifest = process_import_fixture(std::env::consts::ARCH);
            manifest["entry"] = json!(entry);
            let bytes = serde_json::to_vec(&manifest).unwrap();
            fs::write(&path, &bytes).unwrap();
            fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
            let inspected = state.inspect_import(&caller, path_string(&path));
            let approved = state.approve_import(&caller, path_string(&path), 0, &sha256(&bytes));
            assert_eq!(inspected.err(), Some("E_ENTRY"), "{entry}");
            assert_eq!(approved.err(), Some("E_ENTRY"), "{entry}");
        }
        assert_eq!(state.snapshot(&caller).unwrap(), before);
        assert!(sink.revisions().is_empty());

        // An entry that grew past the limit after approval is refused on install.
        let process = Process::new("1.0.0", &["status.publish"]);
        let (state, sink) = start(&process.root);
        let digest = sha256(&process.bytes);
        let path = path_string(&process.path).to_owned();
        let approved = state.approve_import(&caller, &path, 0, &digest).unwrap();
        let entry = process.temp.path().join("source/bin/worker");
        let file = fs::OpenOptions::new().write(true).open(&entry).unwrap();
        file.set_len(256 * 1024 * 1024 + 1).unwrap();
        assert_eq!(state.inspect_import(&caller, &path).err(), Some("E_ENTRY"));
        let install = state.install(&caller, &path, approved.revision, &digest);
        assert_eq!(install.err(), Some("E_ENTRY"));
        assert_eq!(state.snapshot(&caller).unwrap(), approved);
        assert_eq!(sink.revisions(), [1]);
        assert!(!process.root.join("packages/fixture.worker/1.0.0").exists());
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn update_rejects_a_kind_change_in_both_directions_without_placing_a_version() {
        // Both directions for one id; the mismatch is decided before placement.
        let caller = main_caller();
        for process_first in [true, false] {
            let process = Process::new("1.0.0", &["status.publish"]);
            let data = |version| data_manifest("fixture.worker", version, &[], json!({}));
            let (first, second) = if process_first {
                (process.bytes.clone(), data("2.0.0"))
            } else {
                let next = process_manifest_for("2.0.0", &["status.publish"], &process.digest);
                (data("1.0.0"), next)
            };
            let path = input(&process.temp.path().join("source"), "mod.json", &first);
            let (state, sink) = start(&process.root);
            let installed = install_fixture(&state, &path, &first, 0);
            let before = state.snapshot(&caller).unwrap();
            fs::write(&path, &second).unwrap();
            let digest = sha256(&second);
            let attempt = state.update(&caller, path_string(&path), installed, &digest, true);
            assert_eq!(attempt.err(), Some("E_SCHEMA"));
            assert_eq!(state.snapshot(&caller).unwrap(), before);
            assert_eq!(sink.revisions(), [1, 2]);
            assert!(!process.root.join("packages/fixture.worker/2.0.0").exists());
        }
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn process_update_binds_consent_keeps_settings_and_rollback_restores_activation() {
        let mut process = Process::new("1.0.0", &["audio.frames"]);
        let (state, sink) = start(&process.root);
        let caller = main_caller();
        let path = path_string(&process.path).to_owned();
        let first = process.bytes.clone();
        let installed = install_fixture(&state, &process.path, &first, 0);
        let active = state.activate(&caller, "fixture.worker", installed).unwrap();
        assert_eq!(active.bubble.owner, None);
        let tuned = set_enabled(&state, &caller, false, active.revision);
        assert_eq!(tuned.mods[0].settings["enabled"], false);

        // A widened capability set needs a consent bound to exactly these bytes.
        process.publish("1.1.0", &["audio.frames", "status.publish"]);
        let preview = state.inspect_import(&caller, &path).unwrap();
        assert!(preview.requires_consent);
        let digest = preview.digest.clone();
        let approved = state.approve_import(&caller, &path, tuned.revision, &digest).unwrap();
        let before = state.snapshot(&caller).unwrap();
        let denied = state.update(&caller, &path, approved.revision, &digest, false);
        assert_eq!(denied.err(), Some("E_CAPABILITY"));
        assert_eq!(state.snapshot(&caller).unwrap(), before);
        assert_eq!(sink.revisions(), [1, 2, 3, 4, 5]);
        assert!(!process.root.join("packages/fixture.worker/1.1.0").exists());

        let updated = state.update(&caller, &path, approved.revision, &digest, true).unwrap();
        assert_eq!(updated.mods[0].version, "1.1.0");
        assert!(updated.mods[0].active);
        assert_eq!(updated.mods[0].settings["enabled"], false);
        assert_eq!(updated.mods[0].capabilities, ["audio.frames", "status.publish"]);
        assert_eq!(updated.bubble.owner, None);
        let changed = set_enabled(&state, &caller, true, updated.revision);
        assert_eq!(changed.mods[0].settings["enabled"], true);

        // Rollback keeps activation only for a granted digest; re-approve the
        // exact prior bytes before restoring them.
        fs::write(&path, &first).unwrap();
        let grant = state.approve_import(&caller, &path, changed.revision, &sha256(&first));
        let rolled = state.rollback(&caller, "fixture.worker", grant.unwrap().revision).unwrap();
        assert_eq!(rolled.mods[0].version, "1.0.0");
        assert_eq!(rolled.mods[0].kind, ModKind::Process);
        assert!(rolled.mods[0].active);
        assert_eq!(rolled.mods[0].settings["enabled"], false);
        assert_eq!(rolled.bubble.owner, None);
        drop(state);

        let (restarted, _) = reopen(&process.root);
        let snapshot = restarted.snapshot(&caller).unwrap();
        assert_eq!(snapshot, rolled);
        assert_eq!(snapshot.mods[0].disabled, None);
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn restart_disables_only_a_process_mod_with_an_invalid_stored_entry() {
        let process = Process::new("1.0.0", &["status.publish"]);
        let data = data_manifest("fixture.data", "1.0.0", &[], json!({}));
        let data_path = input(process.temp.path(), "data.json", &data);
        let (state, _) = start(&process.root);
        let caller = main_caller();
        let data_revision = install_fixture(&state, &data_path, &data, 0);
        let revision = install_fixture(&state, &process.path, &process.bytes, data_revision);
        let active = state.activate(&caller, "fixture.data", revision).unwrap();
        fs::remove_file(process.root.join("packages/fixture.worker/1.0.0/bin/worker")).unwrap();
        drop(state);

        let (state, sink) = reopen(&process.root);
        let snapshot = state.snapshot(&caller).unwrap();
        assert_eq!(snapshot.revision, active.revision);
        let view = |id: &str| snapshot.mods.iter().find(|item| item.id == id).unwrap();
        assert!(view("fixture.data").active);
        assert_eq!(view("fixture.data").disabled, None);
        assert_eq!(view("fixture.worker").disabled.as_deref(), Some("E_ENTRY"));
        assert!(!view("fixture.worker").active);
        let activate = state.activate(&caller, "fixture.worker", snapshot.revision);
        assert_eq!(activate.err(), Some("E_ENTRY"));
        assert_eq!(sink.revisions(), Vec::<u64>::new());
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn process_lifecycle_revoke_deactivate_uninstall_and_purge_use_existing_commands() {
        let process = Process::new("1.0.0", &["audio.frames"]);
        let (state, _) = start(&process.root);
        let caller = main_caller();
        let installed = install_fixture(&state, &process.path, &process.bytes, 0);
        let active = state.activate(&caller, "fixture.worker", installed).unwrap();
        let inactive = state.deactivate(&caller, "fixture.worker", active.revision).unwrap();
        assert!(!inactive.mods[0].active);
        let reactivated = state.activate(&caller, "fixture.worker", inactive.revision).unwrap();
        let revoked = state.revoke(&caller, "fixture.worker", reactivated.revision).unwrap();
        assert!(!revoked.mods[0].active);
        let activate = state.activate(&caller, "fixture.worker", revoked.revision);
        assert_eq!(activate.err(), Some("E_TRUST"));

        let removed = state.uninstall(&caller, "fixture.worker", revoked.revision).unwrap();
        assert!(removed.mods.is_empty());
        assert!(!process.root.join("packages/fixture.worker").exists());
        let mirror = process.root.join("data/fixture.worker/settings.json");
        assert_eq!(fs::read_to_string(&mirror).unwrap(), r#"{"enabled":true}"#);
        let denied = state.purge(&caller, "fixture.worker", removed.revision, false);
        assert_eq!(denied.err(), Some("E_UNAUTHORIZED"));
        let purged = state.purge(&caller, "fixture.worker", removed.revision, true).unwrap();
        assert_eq!(purged.revision, removed.revision);
        assert!(!process.root.join("data/fixture.worker").exists());
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn process_package_publication_failure_leaves_no_staging_or_registry_change() {
        use std::os::unix::fs::PermissionsExt;
        let mut process = Process::new("1.0.0", &["status.publish"]);
        let (state, sink) = start(&process.root);
        let caller = main_caller();
        let path = path_string(&process.path).to_owned();
        let installed = install_fixture(&state, &process.path, &process.bytes, 0);
        process.publish("1.1.0", &["status.publish"]);
        let digest = state.inspect_import(&caller, &path).unwrap().digest;
        let approved = state.approve_import(&caller, &path, installed, &digest).unwrap();
        let before = state.snapshot(&caller).unwrap();
        let package = process.root.join("packages/fixture.worker");

        // A read-only package parent fails only the final rename, after the full
        // version directory was staged.
        fs::set_permissions(&package, fs::Permissions::from_mode(0o500)).unwrap();
        let failed = state.update(&caller, &path, approved.revision, &digest, false);
        fs::set_permissions(&package, fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(failed.err(), Some("E_STORAGE"));
        assert_eq!(state.snapshot(&caller).unwrap(), before);
        assert_eq!(sink.revisions(), [1, 2, 3]);
        assert!(!package.join("1.1.0").exists());
        assert_eq!(fs::read_dir(process.root.join("staging")).unwrap().count(), 0);

        let updated = state.update(&caller, &path, approved.revision, &digest, false).unwrap();
        assert_eq!(updated.mods[0].version, "1.1.0");
        assert!(package.join("1.1.0/bin/worker").is_file());
    }

    #[test]
    fn admin_list_and_snapshot_report_committed_schema_without_changing_registry() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let (state, sink) = start(&root);
        let schema = json!({"limit": {"type": "integer", "min": 1, "max": 3, "default": 2}});
        let bytes = data_manifest("fixture.data", "1.0.0", &[], schema.clone());
        let path = input(directory.path(), "mod.json", &bytes);
        let revision = install_fixture(&state, &path, &bytes, 0);
        let registry_path = root.join("registry.json");
        let registry = std::fs::read(&registry_path).unwrap();
        let events = sink.revisions();

        // The existing registry field is `schema`; settingsSchema is only a DTO field.
        let disk: Value = serde_json::from_slice(&registry).unwrap();
        assert_eq!(disk["mods"]["fixture.data"]["schema"], schema);
        assert!(disk["mods"]["fixture.data"].get("settingsSchema").is_none());
        for snapshot in [state.snapshot(&main_caller()), state.list(&main_caller())] {
            let document = serde_json::to_value(snapshot.unwrap()).unwrap();
            assert_eq!(document["revision"], revision);
            assert_eq!(document["mods"][0]["settingsSchema"], schema);
            assert_eq!(document["mods"][0]["settings"], json!({"limit": 2}));
            assert_eq!(document["mods"][0]["kind"], "contribution");
        }
        assert_eq!(
            state.list(&caller("overlay")).err(),
            Some("E_UNAUTHORIZED")
        );
        assert_eq!(
            state.snapshot(&caller("overlay")).err(),
            Some("E_UNAUTHORIZED")
        );
        let projection =
            serde_json::to_value(state.projection(&caller("overlay")).unwrap()).unwrap();
        assert_eq!(
            projection,
            json!({"revision": revision, "bubble": {"owner": null, "mode": "observe"}})
        );
        assert_eq!(std::fs::read(&registry_path).unwrap(), registry);
        assert_eq!(sink.revisions(), events);
    }

    #[test]
    fn exact_byte_approval_binds_the_preview_digest() {
        let directory = tempfile::tempdir().unwrap();
        let (state, sink) = start(&directory.path().join("host"));
        let bytes = data_manifest("fixture.data", "1.0.0", &[], json!({}));
        let path = input(directory.path(), "mod.json", &bytes);
        let path = path_string(&path).to_owned();
        let digest = sha256(&bytes);

        let preview = state.inspect_import(&main_caller(), &path).unwrap();
        assert_eq!(preview.id, "fixture.data");
        assert_eq!(preview.version, "1.0.0");
        assert_eq!(preview.digest, digest);
        assert!(!preview.requires_consent);

        assert_eq!(
            state
                .approve_import(&main_caller(), &path, 0, "wrong")
                .err(),
            Some("E_DIGEST")
        );
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, 0);
        assert_eq!(
            state.install(&main_caller(), &path, 0, &digest).err(),
            Some("E_TRUST")
        );
        assert!(sink.revisions().is_empty());

        let approved = state
            .approve_import(&main_caller(), &path, 0, &digest)
            .unwrap();
        fs::write(&path, [bytes.as_slice(), b"\n"].concat()).unwrap();
        assert_eq!(
            state
                .install(&main_caller(), &path, approved.revision, &digest)
                .err(),
            Some("E_DIGEST")
        );
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, 1);
        assert!(!directory.path().join("host/packages/fixture.data").exists());

        fs::write(&path, &bytes).unwrap();
        let installed = state
            .install(&main_caller(), &path, approved.revision, &digest)
            .unwrap();
        assert_eq!(installed.revision, 2);
        assert!(!installed.mods[0].active);
        assert_eq!(installed.mods[0].provenance.source, LOCAL_SOURCE);
    }

    #[test]
    fn capability_consent_is_bound_to_the_previewed_candidate() {
        let directory = tempfile::tempdir().unwrap();
        let (state, sink) = start(&directory.path().join("host"));
        let first = data_manifest("fixture.data", "1.0.0", &[], json!({}));
        let first_path = input(directory.path(), "first.json", &first);
        let installed = install_fixture(&state, &first_path, &first, 0);
        let active = state
            .activate(&main_caller(), "fixture.data", installed)
            .unwrap();
        sink.clear();

        let second = bubble_manifest("fixture.data", "1.1.0", "observe");
        let second_path = input(directory.path(), "second.json", &second);
        let preview = state
            .inspect_import(&main_caller(), path_string(&second_path))
            .unwrap();
        assert!(preview.requires_consent);
        let digest = preview.digest.clone();
        let approved = state
            .approve_import(
                &main_caller(),
                path_string(&second_path),
                active.revision,
                &digest,
            )
            .unwrap();
        sink.clear();

        // The exact bytes are approved; the widened capability still needs consent.
        assert_eq!(
            state
                .update(
                    &main_caller(),
                    path_string(&second_path),
                    approved.revision,
                    &digest,
                    false,
                )
                .err(),
            Some("E_CAPABILITY")
        );
        assert_eq!(state.snapshot(&main_caller()).unwrap(), approved);
        assert!(sink.revisions().is_empty());

        // Consent is for the previewed bytes, not for a later file at the path.
        let changed = bubble_manifest("fixture.data", "1.1.0", "show-normal");
        fs::write(&second_path, &changed).unwrap();
        assert_eq!(
            state
                .update(
                    &main_caller(),
                    path_string(&second_path),
                    approved.revision,
                    &digest,
                    true,
                )
                .err(),
            Some("E_DIGEST")
        );
        assert_eq!(state.snapshot(&main_caller()).unwrap(), approved);

        let preview = state
            .inspect_import(&main_caller(), path_string(&second_path))
            .unwrap();
        let reapproved = state
            .approve_import(
                &main_caller(),
                path_string(&second_path),
                approved.revision,
                &preview.digest,
            )
            .unwrap();
        let updated = state
            .update(
                &main_caller(),
                path_string(&second_path),
                reapproved.revision,
                &preview.digest,
                true,
            )
            .unwrap();
        assert_eq!(updated.mods[0].version, "1.1.0");
        assert!(updated.mods[0].active);
        assert_eq!(updated.bubble.owner.as_deref(), Some("fixture.data"));
        assert_eq!(updated.bubble.mode, "show-normal");
    }

    #[test]
    fn stale_revisions_are_fenced_and_events_publish_committed_revisions() {
        let directory = tempfile::tempdir().unwrap();
        let (state, sink) = start(&directory.path().join("host"));
        let bytes = data_manifest("fixture.data", "1.0.0", &[], json!({}));
        let path = input(directory.path(), "mod.json", &bytes);
        let installed = install_fixture(&state, &path, &bytes, 0);
        assert_eq!(installed, 2);
        sink.clear();

        assert_eq!(
            state
                .activate(&main_caller(), "fixture.data", installed - 1)
                .err(),
            Some("E_CONFLICT")
        );
        assert!(sink.revisions().is_empty());
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, installed);

        let active = state
            .activate(&main_caller(), "fixture.data", installed)
            .unwrap();
        assert_eq!(active.revision, installed + 1);
        assert_eq!(sink.revisions(), vec![active.revision]);
        assert_eq!(
            state.projection(&main_caller()).unwrap().revision,
            active.revision
        );

        assert_eq!(
            state
                .activate(&main_caller(), "fixture.data", installed)
                .err(),
            Some("E_CONFLICT")
        );
        assert_eq!(sink.revisions(), vec![active.revision]);

        let inactive = state
            .deactivate(&main_caller(), "fixture.data", active.revision)
            .unwrap();
        assert_eq!(inactive.revision, active.revision + 1);
        assert_eq!(sink.revisions(), vec![active.revision, inactive.revision]);
    }

    #[test]
    fn post_rename_visible_commit_publishes_the_adopted_revision() {
        let directory = tempfile::tempdir().unwrap();
        let (state, sink) = start(&directory.path().join("host"));
        let first = data_manifest("fixture.first", "1.0.0", &[], json!({}));
        let first_path = input(directory.path(), "first.json", &first);
        let installed = install_fixture(&state, &first_path, &first, 0);
        sink.clear();

        let second = data_manifest("fixture.second", "1.0.0", &[], json!({}));
        let second_path = input(directory.path(), "second.json", &second);
        let digest = sha256(&second);
        state.fail_next_commit_after_rename();
        assert_eq!(
            state
                .approve_import(
                    &main_caller(),
                    path_string(&second_path),
                    installed,
                    &digest,
                )
                .err(),
            Some("E_SAFE_MODE")
        );
        let visible = state.snapshot(&main_caller()).unwrap();
        assert_eq!(visible.revision, installed + 1);
        assert_eq!(sink.revisions(), vec![visible.revision]);

        let installed_second = state
            .install(
                &main_caller(),
                path_string(&second_path),
                visible.revision,
                &digest,
            )
            .unwrap();
        assert_eq!(installed_second.revision, visible.revision + 1);
        assert_eq!(installed_second.mods.len(), 2);
        assert_eq!(
            sink.revisions(),
            vec![visible.revision, installed_second.revision]
        );
    }

    #[test]
    fn concurrent_mutations_serialize_and_keep_revisions_monotonic() {
        let directory = tempfile::tempdir().unwrap();
        let (state, sink) = start(&directory.path().join("host"));
        let bytes = data_manifest("fixture.data", "1.0.0", &[], json!({}));
        let path = input(directory.path(), "mod.json", &bytes);
        let installed = install_fixture(&state, &path, &bytes, 0);
        sink.clear();

        let rounds = [(installed, true), (installed + 1, false)];
        for (expected, activate) in rounds {
            let barrier = Arc::new(Barrier::new(9));
            let mut handles = Vec::new();
            for _ in 0..8 {
                let state = state.clone();
                let barrier = barrier.clone();
                handles.push(std::thread::spawn(move || {
                    barrier.wait();
                    let caller = caller("main");
                    if activate {
                        state.activate(&caller, "fixture.data", expected)
                    } else {
                        state.deactivate(&caller, "fixture.data", expected)
                    }
                }));
            }
            barrier.wait();
            let results: Vec<_> = handles.into_iter().map(|h| h.join().unwrap()).collect();
            assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
            assert_eq!(
                results
                    .iter()
                    .filter(|result| result.as_ref().err() == Some(&"E_CONFLICT"))
                    .count(),
                7
            );
        }

        let revisions = sink.revisions();
        assert_eq!(revisions, vec![installed + 1, installed + 2]);
        let snapshot = state.snapshot(&main_caller()).unwrap();
        assert_eq!(snapshot.revision, installed + 2);
        assert!(!snapshot.mods[0].active);
    }

    #[test]
    fn startup_layout_and_host_failure_leave_the_state_constructible() {
        assert_eq!(
            mods_dir(Path::new("/data/app")),
            PathBuf::from("/data/app/mods/v1")
        );

        let directory = tempfile::tempdir().unwrap();
        let not_a_directory = directory.path().join("file");
        fs::write(&not_a_directory, b"x").unwrap();
        let (failed, _) = start(&not_a_directory);
        assert_eq!(failed.snapshot(&main_caller()).err(), Some("E_STORAGE"));

        let root = directory.path().join("mods/v1");
        let (state, _) = start(&root);
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, 0);
        let (busy, _) = start(&root);
        assert_eq!(busy.snapshot(&main_caller()).err(), Some("E_BUSY"));
        drop(state);
        let (reopened, _) = reopen(&root);
        assert_eq!(reopened.snapshot(&main_caller()).unwrap().revision, 0);

        // A marker failure must leave Core able to start with a degraded host.
        let marker_root = directory.path().join("marker/v1");
        let (state, _) = start(&marker_root);
        state.leave_run_marker();
        drop(state);
        fs::remove_file(marker_root.join("run.marker")).unwrap();
        fs::create_dir(marker_root.join("run.marker")).unwrap();
        let (failed, _) = reopen(&marker_root);
        assert_eq!(failed.snapshot(&main_caller()).err(), Some("E_STORAGE"));
    }

    #[test]
    fn repeated_unclean_starts_enable_safe_mode_and_shutdown_clears_the_marker() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let bytes = bubble_manifest("fixture.bubble", "1.0.0", "observe");
        let path = input(directory.path(), "bubble.json", &bytes);
        let (state, _) = start(&root);
        let installed = install_fixture(&state, &path, &bytes, 0);
        state
            .activate(&main_caller(), "fixture.bubble", installed)
            .unwrap();
        state.leave_run_marker();
        drop(state);

        let (state, _) = reopen(&root);
        assert!(state.snapshot(&main_caller()).unwrap().mods[0].active);
        state.leave_run_marker();
        drop(state);

        let (state, _) = reopen(&root);
        let safe = state.snapshot(&main_caller()).unwrap();
        assert!(!safe.mods[0].active);
        assert_eq!(safe.bubble.owner, None);
        assert_eq!(
            state
                .activate(&main_caller(), "fixture.bubble", safe.revision)
                .err(),
            Some("E_SAFE_MODE")
        );

        // Only the integration shutdown path records a clean run.
        state.shutdown();
        state.shutdown();
        drop(state);

        let (state, _) = reopen(&root);
        let restored = state.snapshot(&main_caller()).unwrap();
        assert!(restored.mods[0].active);
        assert_eq!(restored.bubble.owner.as_deref(), Some("fixture.bubble"));
    }

    #[test]
    fn safe_mode_starts_inactive_and_restores_the_requested_activation() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let bytes = bubble_manifest("fixture.bubble", "1.0.0", "observe");
        let path = input(directory.path(), "bubble.json", &bytes);
        let (state, _) = start(&root);
        let installed = install_fixture(&state, &path, &bytes, 0);
        state
            .activate(&main_caller(), "fixture.bubble", installed)
            .unwrap();
        drop(state);

        let (safe, _) = reopen_at(&root, true);
        let snapshot = safe.snapshot(&main_caller()).unwrap();
        assert!(!snapshot.mods[0].active);
        assert_eq!(snapshot.bubble.owner, None);
        assert_eq!(
            safe.activate(&main_caller(), "fixture.bubble", snapshot.revision)
                .err(),
            Some("E_SAFE_MODE")
        );
        drop(safe);

        let (normal, _) = reopen(&root);
        let restored = normal.snapshot(&main_caller()).unwrap();
        assert!(restored.mods[0].active);
        assert_eq!(restored.bubble.owner.as_deref(), Some("fixture.bubble"));
    }

    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    use crate::mod_host::process::runtime::TestWorker;

    /// Installs and activates the shared process fixture, then injects the
    /// launcher fixture. The tuple order keeps the fixture directory alive
    /// until after the state's shutdown reaps its workers.
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn running_fixture(
        mode: &'static str,
    ) -> (
        Process,
        Arc<ModHostState>,
        Arc<RecordingSink>,
        Arc<TestWorker>,
    ) {
        let process = Process::new("1.0.0", &["audio.frames"]);
        let (state, sink) = start(&process.root);
        let installed = install_fixture(&state, &process.path, &process.bytes, 0);
        state
            .activate(&main_caller(), "fixture.worker", installed)
            .unwrap();
        let worker = state.with_process(|runtime| runtime.inject_fixture(move |_| mode));
        (process, state, sink, worker)
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn the_broker_grants_the_one_microphone_to_the_running_owner() {
        let (_process, state, sink, worker) = running_fixture("microphone");
        // The registered attachment is the only enable; this fixture needs no
        // conversation flags, but it goes through the same gate.
        let conversation = ConversationState::default();
        attach_conversation(&state, &conversation);
        sink.clear();
        let running = state
            .process_start(&main_caller(), "fixture.worker")
            .unwrap();
        assert_eq!((running.state, running.mic), ("running", "idle"));
        // The bare fixture only negotiates `audio.frames`, so the grant itself is
        // the observable: it records the lease it received.
        let granted = worker.data().join("granted");
        let deadline = Instant::now() + Duration::from_secs(5);
        while !granted.exists() {
            state.advance_process(Instant::now());
            assert!(Instant::now() < deadline, "the broker never granted the microphone");
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(sink.revisions().is_empty());
        assert_eq!(worker.starts(), 1);
        // A newer approved install no longer matches the running generation, so
        // the stale capture is revoked instead of silently continuing.
        let newer = Process::new("1.1.0", &["audio.frames"]);
        let revision = state.snapshot(&main_caller()).unwrap().revision;
        let path = path_string(&newer.path);
        let digest = state.inspect_import(&main_caller(), &path).unwrap().digest;
        let approved = state.approve_import(&main_caller(), &path, revision, &digest).unwrap();
        state.update(&main_caller(), &path, approved.revision, &digest, true).unwrap();
        let released = tick_until(&state, &sink, |view, _| view.state == "stopped");
        assert_eq!((released.state, released.mic), ("stopped", "stopped"));
        assert_eq!(worker.starts(), 1, "the stale generation is not respawned");
        worker.assert_reaped();
        state
            .process_stop(&main_caller(), "fixture.worker")
            .unwrap();
        worker.assert_reaped();
    }

    /// A conversation-capable fixture: the fixture approves exactly the host's
    /// installed capabilities, so a wider handshake would be refused.
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn conversation_fixture(
        mode: &'static str,
    ) -> (Process, Arc<ModHostState>, Arc<RecordingSink>, Arc<TestWorker>) {
        let process = Process::new("1.0.0", &["audio.frames", "status.publish", "conversation.intent"]);
        let (state, sink) = start(&process.root);
        let installed = install_fixture(&state, &process.path, &process.bytes, 0);
        state.activate(&main_caller(), "fixture.worker", installed).unwrap();
        let worker = state.with_process(|runtime| {
            runtime.inject_fixture_with(move |_| mode, &["status.publish", "conversation.intent"])
        });
        (process, state, sink, worker)
    }

    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn tick_until(
        state: &ModHostState,
        sink: &RecordingSink,
        mut ready: impl FnMut(&ProcessView, &RecordingSink) -> bool,
    ) -> ProcessView {
        let deadline = Instant::now() + Duration::from_secs(8);
        loop {
            state.advance_process(Instant::now());
            let view = state.process_status(&main_caller()).unwrap().processes[0].process.clone();
            if ready(&view, sink) {
                return view;
            }
            assert!(Instant::now() < deadline, "projection never reached it: {view:?}");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    #[derive(Clone, Copy, Debug)]
    enum LeasePhase {
        Active,
        PendingRevoke,
        Suspended,
    }

    /// Drives the fixture to a live, releasing or acked lease boundary. The
    /// fixture writes `lease-revoked` on the wire revoke and `lease-ack` only
    /// when its held acknowledgement is released by Ping.
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn reach_lease_phase(
        state: &ModHostState,
        sink: &RecordingSink,
        worker: &TestWorker,
        conversation: &ConversationState,
        phase: LeasePhase,
    ) -> ProcessView {
        state.process_start(&main_caller(), "fixture.worker").unwrap();
        let active = tick_until(state, sink, |view, _| view.mic == "listening");
        if matches!(phase, LeasePhase::Active) {
            return active;
        }
        conversation.report(ConversationFlags { speaking: true, confirmation_pending: false });
        let revoked = worker.data().join("lease-revoked");
        tick_until(state, sink, |_, _| revoked.exists());
        if matches!(phase, LeasePhase::PendingRevoke) {
            assert!(!worker.data().join("lease-ack").exists());
            return active;
        }
        state.with_process(|runtime| runtime.ping("fixture.worker", 1));
        let ack = worker.data().join("lease-ack");
        tick_until(state, sink, |_, _| ack.exists());
        tick_until(state, sink, |view, _| view.mic == "tts-suspended")
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn process_update_reaps_the_old_owner_in_every_lease_phase() {
        for phase in [LeasePhase::Active, LeasePhase::PendingRevoke, LeasePhase::Suspended] {
            let (mut process, state, sink, worker) = conversation_fixture("conversation");
            let conversation = ConversationState::default();
            attach_conversation(&state, &conversation);
            sink.clear();
            let running = reach_lease_phase(&state, &sink, &worker, &conversation, phase);
            let before_intents = sink.intents().len();
            process.publish("1.1.0", &["audio.frames", "status.publish", "conversation.intent"]);
            let digest = sha256(&process.bytes);
            let revision = state.snapshot(&main_caller()).unwrap().revision;
            let approved = state.approve_import(&main_caller(), path_string(&process.path), revision, &digest).unwrap();
            let updated = state.update(&main_caller(), path_string(&process.path), approved.revision, &digest, false).unwrap();
            assert_eq!(updated.revision, approved.revision + 1, "phase {phase:?}");
            assert_eq!(updated.mods[0].version, "1.1.0", "phase {phase:?}");
            let stopped = state.process_status(&main_caller()).unwrap().processes[0].process.clone();
            assert_eq!((stopped.state, stopped.mic), ("stopped", "stopped"), "phase {phase:?}");
            assert_eq!(stopped.generation, running.generation, "phase {phase:?}");
            assert_eq!(worker.starts(), 1, "phase {phase:?}");
            worker.assert_reaped();
            conversation.report(ConversationFlags::default());
            for _ in 0..3 {
                state.advance_process(Instant::now());
            }
            let settled = state.process_status(&main_caller()).unwrap().processes[0].process.clone();
            assert_eq!((settled.state, settled.mic), ("stopped", "stopped"), "phase {phase:?}");
            assert_eq!(sink.intents().len(), before_intents, "phase {phase:?}");
            assert_eq!(worker.starts(), 1, "phase {phase:?}");
            worker.assert_reaped();
            let started = state.process_start(&main_caller(), "fixture.worker").unwrap();
            assert_eq!(started.state, "running", "phase {phase:?}");
            assert_eq!(worker.starts(), 2, "phase {phase:?}");
            let selections = worker.selections();
            assert_eq!(selections.len(), 2, "phase {phase:?}");
            assert_eq!(selections[1].version, "1.1.0", "phase {phase:?}");
            assert_eq!(selections[1].digest, digest, "phase {phase:?}");
            assert_eq!(selections[1].package_dir, process.root.join("packages/fixture.worker/1.1.0"), "phase {phase:?}");
            state.process_stop(&main_caller(), "fixture.worker").unwrap();
            worker.assert_reaped();
        }
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn process_rollback_reaps_the_old_owner_in_every_lease_phase() {
        for phase in [LeasePhase::Active, LeasePhase::PendingRevoke, LeasePhase::Suspended] {
            let (mut process, state, sink, worker) = conversation_fixture("conversation");
            let conversation = ConversationState::default();
            attach_conversation(&state, &conversation);
            let first = process.bytes.clone();
            process.publish("1.1.0", &["audio.frames", "status.publish", "conversation.intent"]);
            let digest = sha256(&process.bytes);
            let revision = state.snapshot(&main_caller()).unwrap().revision;
            let approved = state.approve_import(&main_caller(), path_string(&process.path), revision, &digest).unwrap();
            let updated = state.update(&main_caller(), path_string(&process.path), approved.revision, &digest, false).unwrap();
            sink.clear();
            let running = reach_lease_phase(&state, &sink, &worker, &conversation, phase);
            let before_intents = sink.intents().len();
            // Approve the prior bytes only after the current 1.1.0 worker started;
            // reapproving before Start would make the current digest E_NOT_ACTIVE.
            fs::write(&process.path, &first).unwrap();
            let prior_digest = sha256(&first);
            let grant = state.approve_import(&main_caller(), path_string(&process.path), updated.revision, &prior_digest).unwrap();
            let rolled = state.rollback(&main_caller(), "fixture.worker", grant.revision).unwrap();
            assert_eq!(rolled.revision, grant.revision + 1, "phase {phase:?}");
            assert_eq!(rolled.mods[0].version, "1.0.0", "phase {phase:?}");
            let stopped = state.process_status(&main_caller()).unwrap().processes[0].process.clone();
            assert_eq!((stopped.state, stopped.mic), ("stopped", "stopped"), "phase {phase:?}");
            assert_eq!(stopped.generation, running.generation, "phase {phase:?}");
            assert_eq!(worker.starts(), 1, "phase {phase:?}");
            worker.assert_reaped();
            conversation.report(ConversationFlags::default());
            for _ in 0..3 {
                state.advance_process(Instant::now());
            }
            let settled = state.process_status(&main_caller()).unwrap().processes[0].process.clone();
            assert_eq!((settled.state, settled.mic), ("stopped", "stopped"), "phase {phase:?}");
            assert_eq!(sink.intents().len(), before_intents, "phase {phase:?}");
            assert_eq!(worker.starts(), 1, "phase {phase:?}");
            worker.assert_reaped();
            let started = state.process_start(&main_caller(), "fixture.worker").unwrap();
            assert_eq!(started.state, "running", "phase {phase:?}");
            assert_eq!(worker.starts(), 2, "phase {phase:?}");
            let selections = worker.selections();
            assert_eq!(selections.len(), 2, "phase {phase:?}");
            assert_eq!(selections[1].version, "1.0.0", "phase {phase:?}");
            assert_eq!(selections[1].digest, prior_digest, "phase {phase:?}");
            assert_eq!(selections[1].package_dir, process.root.join("packages/fixture.worker/1.0.0"), "phase {phase:?}");
            state.process_stop(&main_caller(), "fixture.worker").unwrap();
            worker.assert_reaped();
        }
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn pause_and_resume_are_main_only_idempotent_and_publish_the_microphone() {
        let (process, state, sink, worker) = conversation_fixture("conversation");
        let id = "fixture.worker";
        // Attaching the default conversation state enables the same owner the
        // real setup enables; no flag change is needed for this test.
        let conversation = ConversationState::default();
        attach_conversation(&state, &conversation);
        // An installed non-process mod and an unknown id keep their exact meanings.
        let data = data_manifest("fixture.data", "1.0.0", &[], json!({}));
        let path = input(process.temp.path(), "data.json", &data);
        let revision = state.snapshot(&main_caller()).unwrap().revision;
        install_fixture(&state, &path, &data, revision);
        assert_eq!(state.process_pause(&main_caller(), "fixture.data").err(), Some("E_NOT_PROCESS"));
        assert_eq!(state.process_resume(&main_caller(), "fixture.missing").err(), Some("E_NOT_FOUND"));
        let revision = state.snapshot(&main_caller()).unwrap().revision;
        sink.clear();
        // Valid only while running, and never from another window.
        assert_eq!(state.process_pause(&main_caller(), id).err(), Some("E_NOT_RUNNING"));
        assert_eq!(state.process_resume(&main_caller(), id).err(), Some("E_NOT_RUNNING"));
        for label in ["overlay", "popup"] {
            assert_eq!(state.process_pause(&caller(label), id).err(), Some("E_UNAUTHORIZED"));
            assert_eq!(state.process_resume(&caller(label), id).err(), Some("E_UNAUTHORIZED"));
        }
        assert_eq!(worker.starts(), 0);
        let running = state.process_start(&main_caller(), id).unwrap();
        assert_eq!((running.state, running.mic), ("running", "idle"));
        let listening = tick_until(&state, &sink, |view, _| view.mic == "listening");
        assert!(listening.sequence > running.sequence);
        // A repeated pause writes one command; the projection moves on the ack.
        let paused_command = state.process_pause(&main_caller(), id).unwrap();
        assert_eq!(paused_command.mic, "listening");
        assert_eq!(state.process_pause(&main_caller(), id).unwrap(), paused_command);
        let paused = tick_until(&state, &sink, |view, _| view.mic == "paused");
        assert_eq!((paused.state, paused.generation), ("running", running.generation));
        // Resuming is idempotent and never rotates the generation.
        let resumed_command = state.process_resume(&main_caller(), id).unwrap();
        assert_eq!(resumed_command.mic, "idle");
        assert_eq!(state.process_resume(&main_caller(), id).unwrap(), resumed_command);
        assert_eq!(tick_until(&state, &sink, |view, _| view.mic == "listening").generation, running.generation);
        // Runtime projections never move the registry revision.
        assert!(sink.revisions().is_empty());
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, revision);
        assert_eq!(state.process_stop(&main_caller(), id).unwrap().mic, "stopped");
        worker.assert_reaped();
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn tts_suspends_the_microphone_and_never_admits_the_revoked_epoch() {
        let (_process, state, sink, worker) = conversation_fixture("conversation");
        let conversation = ConversationState::default();
        attach_conversation(&state, &conversation);
        sink.clear();
        state.process_start(&main_caller(), "fixture.worker").unwrap();
        let first = tick_until(&state, &sink, |_, sink| sink.intents().len() == 1);
        conversation.report(ConversationFlags { speaking: true, confirmation_pending: false });
        state.advance_process(Instant::now());
        state.with_process(|runtime| runtime.ping("fixture.worker", 1));
        let suspended = tick_until(&state, &sink, |view, _| view.mic.starts_with("tts"));
        assert_eq!((suspended.state, suspended.mic), ("running", "tts-suspended"));
        // The fixture emitted a stale request turn from the revoked epoch; it
        // must not become an intent, and the launch generation must not move.
        assert_eq!((suspended.generation, sink.intents().len()), (first.generation, 1));
        // A confirmation guard still blocks: the clear does not regrant yet.
        conversation.report(ConversationFlags { speaking: false, confirmation_pending: true });
        for _ in 0..2 {
            state.advance_process(Instant::now());
        }
        let held = state.process_status(&main_caller()).unwrap().processes[0].process.clone();
        assert_eq!((held.mic, sink.intents().len()), ("tts-suspended", 1));
        // Clearing TTS grants a new epoch; only its capture may be admitted.
        conversation.report(ConversationFlags::default());
        let resumed = tick_until(&state, &sink, |view, _| view.mic == "listening" && view.sequence > suspended.sequence);
        assert_eq!((resumed.generation, worker.starts()), (suspended.generation, 1));
        tick_until(&state, &sink, |_, sink| sink.intents().len() == 2);
        assert_eq!(sink.intents().iter().map(|intent| intent.lease).collect::<Vec<_>>(), [1, 2]);
        assert!(sink.revisions().is_empty());
        state.process_stop(&main_caller(), "fixture.worker").unwrap();
        worker.assert_reaped();
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn a_guard_that_clears_before_the_tick_still_invalidates_the_capture() {
        let (_process, state, sink, worker) = conversation_fixture("conversation-guard");
        let conversation = ConversationState::default();
        attach_conversation(&state, &conversation);
        sink.clear();
        state.process_start(&main_caller(), "fixture.worker").unwrap();
        tick_until(&state, &sink, |view, _| view.mic == "capturing");
        // The guard is reported and cleared again before any tick applies it.
        conversation.report(ConversationFlags { speaking: false, confirmation_pending: true });
        conversation.report(ConversationFlags::default());
        state.advance_process(Instant::now());
        // The fixture acknowledges on the next ping, after the stale transcript.
        state.with_process(|runtime| runtime.ping("fixture.worker", 1));
        tick_until(&state, &sink, |_, sink| !sink.intents().is_empty());
        let intents = sink.intents();
        assert_eq!(intents.len(), 1, "the stale transcript is never delivered");
        assert_eq!((intents[0].lease, intents[0].text.as_str()), (2, "  synthetic transcript  "));
        assert!(sink.revisions().is_empty());
        state.process_stop(&main_caller(), "fixture.worker").unwrap();
        worker.assert_reaped();
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn a_speaking_edge_that_clears_before_the_tick_still_fences_the_old_epoch() {
        let (_process, state, sink, worker) = conversation_fixture("conversation");
        let conversation = ConversationState::default();
        attach_conversation(&state, &conversation);
        sink.clear();
        state.process_start(&main_caller(), "fixture.worker").unwrap();
        tick_until(&state, &sink, |_, sink| sink.intents().len() == 1);
        // Both edges arrive before the one drive.
        conversation.report(ConversationFlags { speaking: true, confirmation_pending: false });
        conversation.report(ConversationFlags::default());
        state.advance_process(Instant::now());
        state.with_process(|runtime| runtime.ping("fixture.worker", 1));
        tick_until(&state, &sink, |_, sink| sink.intents().len() == 2);
        let intents = sink.intents();
        // The stale transcript of the revoked epoch is never an intent.
        assert_eq!(intents.iter().map(|intent| intent.lease).collect::<Vec<_>>(), [1, 2]);
        assert!(intents.iter().all(|intent| intent.text == "  synthetic transcript  "));
        assert_eq!(worker.starts(), 1);
        state.process_stop(&main_caller(), "fixture.worker").unwrap();
        worker.assert_reaped();
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn a_failed_pause_write_is_a_closed_diagnostic_without_a_false_pause() {
        let (_process, state, sink, worker) = running_fixture("microphone-closed");
        // The grant and the closed write require the registered activation gate.
        let conversation = ConversationState::default();
        attach_conversation(&state, &conversation);
        sink.clear();
        let running = state.process_start(&main_caller(), "fixture.worker").unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while !worker.data().join("input-closed").exists() {
            state.advance_process(Instant::now());
            assert!(Instant::now() < deadline, "the fixture never closed its input");
            std::thread::sleep(Duration::from_millis(10));
        }
        let paused = state.process_pause(&main_caller(), "fixture.worker").unwrap();
        assert_eq!(
            (paused.state, paused.mic, paused.last_error, paused.failures),
            ("running", "idle", Some("E_WORKER_CLOSED"), running.failures)
        );
        assert_eq!(worker.starts(), 1);
        state.process_stop(&main_caller(), "fixture.worker").unwrap();
        worker.assert_reaped();
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn pause_and_resume_settle_expected_broker_state_without_leaking_private_codes() {
        let (_process, state, sink, worker) = conversation_fixture("conversation");
        let conversation = ConversationState::default();
        attach_conversation(&state, &conversation);
        sink.clear();
        let running = state.process_start(&main_caller(), "fixture.worker").unwrap();
        tick_until(&state, &sink, |view, _| view.mic == "listening");
        conversation.report(ConversationFlags { speaking: true, confirmation_pending: false });
        state.advance_process(Instant::now());
        state.with_process(|runtime| runtime.ping("fixture.worker", 1));
        tick_until(&state, &sink, |view, _| view.mic == "tts-suspended");
        // A pause during the voice suspension is retained; resume reports the
        // settled view instead of leaking E_LEASE_STATE as a command error.
        assert_eq!(state.process_pause(&main_caller(), "fixture.worker").unwrap().mic, "paused");
        let settled = state.process_resume(&main_caller(), "fixture.worker").unwrap();
        assert_eq!((settled.mic, settled.failures), ("paused", running.failures));
        // Clearing voice never auto-resumes the user's pause.
        conversation.report(ConversationFlags::default());
        for _ in 0..2 {
            state.advance_process(Instant::now());
        }
        let held = state.process_status(&main_caller()).unwrap().processes[0].process.clone();
        assert_eq!((held.mic, held.generation), ("paused", running.generation));
        // Only the explicit resume regrants, with a new epoch.
        state.process_resume(&main_caller(), "fixture.worker").unwrap();
        tick_until(&state, &sink, |view, _| view.mic == "listening");
        state.process_stop(&main_caller(), "fixture.worker").unwrap();
        worker.assert_reaped();
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn a_sustained_confirmation_holds_the_stt_regrant_until_it_clears() {
        let (_process, state, sink, worker) = conversation_fixture("conversation-guard");
        let conversation = ConversationState::default();
        attach_conversation(&state, &conversation);
        sink.clear();
        let running = state.process_start(&main_caller(), "fixture.worker").unwrap();
        tick_until(&state, &sink, |view, _| view.mic == "capturing");
        conversation.report(ConversationFlags { speaking: false, confirmation_pending: true });
        state.advance_process(Instant::now());
        for nonce in 1..=4 {
            state.advance_process(Instant::now());
            state.with_process(|runtime| runtime.ping("fixture.worker", nonce));
            std::thread::sleep(Duration::from_millis(25));
            state.advance_process(Instant::now());
        }
        let held = state.process_status(&main_caller()).unwrap().processes[0].process.clone();
        assert!(sink.intents().is_empty());
        assert!(!matches!(held.mic, "listening" | "capturing"));
        assert_eq!((held.state, held.generation), ("running", running.generation));
        assert_eq!(worker.starts(), 1);
        conversation.report(ConversationFlags::default());
        let resumed = tick_until(&state, &sink, |view, _| {
            view.mic == "listening" && view.sequence > held.sequence
        });
        assert_eq!(resumed.generation, running.generation);
        tick_until(&state, &sink, |_, sink| sink.intents().len() == 1);
        assert_eq!(sink.intents()[0].lease, 2);
        assert_eq!(sink.intents()[0].text, "  synthetic transcript  ");
        assert!(sink.revisions().is_empty());
        for _ in 0..2 {
            state.advance_process(Instant::now());
        }
        assert_eq!(sink.intents().len(), 1, "one legitimate next epoch");
        state.process_stop(&main_caller(), "fixture.worker").unwrap();
        worker.assert_reaped();
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn approval_change_during_a_pending_tts_revoke_never_regrants_the_old_worker() {
        let (mut process, state, sink, worker) = conversation_fixture("conversation");
        let conversation = ConversationState::default();
        attach_conversation(&state, &conversation);
        sink.clear();
        state.process_start(&main_caller(), "fixture.worker").unwrap();
        let first = tick_until(&state, &sink, |_, sink| sink.intents().len() == 1);
        conversation.report(ConversationFlags { speaking: true, confirmation_pending: false });
        state.advance_process(Instant::now());
        let pending = state.process_status(&main_caller()).unwrap().processes[0].process.clone();
        assert_eq!((pending.state, pending.generation), ("running", first.generation));
        // The TTS revoke is written; the fixture withholds its ack until Ping.
        process.publish("1.1.0", &["audio.frames", "status.publish", "conversation.intent"]);
        let digest = sha256(&process.bytes);
        let revision = state.snapshot(&main_caller()).unwrap().revision;
        state.approve_import(&main_caller(), path_string(&process.path), revision, &digest).unwrap();
        // Clear while the old owner is still releasing, then let the held ack land.
        conversation.report(ConversationFlags::default());
        state.advance_process(Instant::now());
        state.with_process(|runtime| runtime.ping("fixture.worker", 1));
        std::thread::sleep(Duration::from_millis(25));
        state.advance_process(Instant::now());
        let after = state.process_status(&main_caller()).unwrap().processes[0].process.clone();
        assert_eq!((after.state, after.mic), ("stopped", "stopped"));
        assert_eq!(after.generation, first.generation);
        assert_eq!(sink.intents().iter().map(|intent| intent.lease).collect::<Vec<_>>(), [1]);
        assert_eq!(worker.starts(), 1);
        worker.assert_reaped();
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn approval_change_while_an_stt_ack_is_held_never_regrants_the_old_worker() {
        let (mut process, state, sink, worker) = conversation_fixture("conversation-guard");
        let conversation = ConversationState::default();
        attach_conversation(&state, &conversation);
        sink.clear();
        let running = state.process_start(&main_caller(), "fixture.worker").unwrap();
        tick_until(&state, &sink, |view, _| view.mic == "capturing");
        conversation.report(ConversationFlags { speaking: false, confirmation_pending: true });
        state.advance_process(Instant::now());
        // The fixture withholds the STT ack until Ping; the guard keeps the slot.
        for nonce in 1..=4 {
            state.advance_process(Instant::now());
            state.with_process(|runtime| runtime.ping("fixture.worker", nonce));
            std::thread::sleep(Duration::from_millis(25));
            state.advance_process(Instant::now());
        }
        let held = state.process_status(&main_caller()).unwrap().processes[0].process.clone();
        assert!(!matches!(held.mic, "listening" | "capturing"));
        assert_eq!((held.state, held.generation), ("running", running.generation));
        assert!(sink.intents().is_empty());
        process.publish("1.1.0", &["audio.frames", "status.publish", "conversation.intent"]);
        let digest = sha256(&process.bytes);
        let revision = state.snapshot(&main_caller()).unwrap().revision;
        state.approve_import(&main_caller(), path_string(&process.path), revision, &digest).unwrap();
        // Clearing the guard must not grant the now-ineligible suspended holder.
        conversation.report(ConversationFlags::default());
        state.advance_process(Instant::now());
        let after = state.process_status(&main_caller()).unwrap().processes[0].process.clone();
        assert_eq!((after.state, after.mic), ("stopped", "stopped"));
        assert_eq!(after.generation, running.generation);
        assert!(sink.intents().is_empty());
        assert_eq!(worker.starts(), 1);
        worker.assert_reaped();
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn accepted_intent_ids_stay_unique_when_the_owner_is_recreated() {
        let mut ids = Vec::new();
        for _ in 0..2 {
            let (process, state, sink, worker) = conversation_fixture("conversation");
            let conversation = ConversationState::default();
            attach_conversation(&state, &conversation);
            sink.clear();
            state.process_start(&main_caller(), "fixture.worker").unwrap();
            tick_until(&state, &sink, |_, sink| !sink.intents().is_empty());
            let intent = &sink.intents()[0];
            assert_eq!((intent.mod_id.as_str(), intent.text.as_str()), ("fixture.worker", "  synthetic transcript  "));
            // One accepted intent per capture, and no registry revision.
            assert_eq!((sink.intents().len(), sink.revisions().len()), (1, 0));
            ids.push(intent.id.clone());
            state.process_stop(&main_caller(), "fixture.worker").unwrap();
            worker.assert_reaped();
            drop((process, state));
        }
        assert_ne!(ids[0], ids[1], "a recreated owner must not reuse an id");
        assert!(ids.iter().all(|id| id.parse::<u64>().is_ok_and(|id| id > 0)));
    }

    /// Reaps the fixture child outside the supervisor, leaving its reap
    /// unconfirmed exactly like a crash another owner already collected.
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn reap_externally(worker: &TestWorker) {
        let until = Instant::now() + Duration::from_secs(5);
        let pid = loop {
            if let Ok(report) = fs::read(worker.data().join("report.json")) {
                let report: Value = serde_json::from_slice(&report).unwrap();
                break report["pid"].as_i64().unwrap() as libc::pid_t;
            }
            assert!(Instant::now() < until, "worker did not report");
            std::thread::sleep(Duration::from_millis(10));
        };
        assert_eq!(unsafe { libc::waitpid(pid, std::ptr::null_mut(), 0) }, pid);
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn process_commands_are_main_only_and_never_publish_a_registry_revision() {
        let (_process, state, sink, worker) = running_fixture("supervisor-clean");
        let revision = state.snapshot(&main_caller()).unwrap().revision;
        sink.clear();
        for label in ["overlay", "popup"] {
            assert_eq!(
                state.process_start(&caller(label), "fixture.worker").err(),
                Some("E_UNAUTHORIZED")
            );
            assert_eq!(
                state.process_stop(&caller(label), "fixture.worker").err(),
                Some("E_UNAUTHORIZED")
            );
            assert_eq!(
                state.process_status(&caller(label)).err(),
                Some("E_UNAUTHORIZED")
            );
        }
        assert_eq!(worker.starts(), 0);
        assert!(sink.phases().is_empty());
        let running = state.process_start(&main_caller(), "fixture.worker").unwrap();
        assert_eq!(
            (running.state, running.generation, running.sequence),
            ("running", 1, 2)
        );
        let stopped = state.process_stop(&main_caller(), "fixture.worker").unwrap();
        assert_eq!((stopped.state, stopped.sequence), ("stopped", 4));
        // A tick that changes nothing publishes nothing and never moves the
        // registry revision.
        state.advance_process(Instant::now());
        assert_eq!(
            sink.phases(),
            [("starting", 1), ("running", 2), ("stopping", 3), ("stopped", 4)]
        );
        assert!(sink.revisions().is_empty());
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, revision);
        assert_eq!(worker.starts(), 1);
        worker.assert_reaped();
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn status_and_snapshot_expose_stopped_process_mods_without_touching_v1_mods() {
        let process = Process::new("1.0.0", &["audio.frames"]);
        let (state, sink) = start(&process.root);
        let installed = install_fixture(&state, &process.path, &process.bytes, 0);
        let data = data_manifest("fixture.data", "1.0.0", &[], json!({}));
        let data_path = input(process.temp.path(), "data.json", &data);
        install_fixture(&state, &data_path, &data, installed);
        sink.clear();

        let status = serde_json::to_value(state.process_status(&main_caller()).unwrap()).unwrap();
        assert_eq!(
            status,
            json!({"processes": [{"id": "fixture.worker", "state": "stopped",
                "mic": "stopped", "generation": 0, "sequence": 0,
                "failures": 0, "lastError": null}]})
        );
        let snapshot = serde_json::to_value(state.snapshot(&main_caller()).unwrap()).unwrap();
        let mods = snapshot["mods"].as_array().unwrap();
        let worker = mods.iter().find(|view| view["id"] == "fixture.worker").unwrap();
        assert_eq!(
            worker["process"],
            json!({"state": "stopped", "mic": "stopped", "generation": 0,
                "sequence": 0, "failures": 0, "lastError": null})
        );
        // The v1 contribution keeps its exact shape: no process key at all.
        let contribution = mods.iter().find(|view| view["id"] == "fixture.data").unwrap();
        assert!(contribution.get("process").is_none());
        assert_eq!(
            contribution
                .as_object()
                .unwrap()
                .keys()
                .cloned()
                .collect::<Vec<_>>(),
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
        assert!(sink.revisions().is_empty());
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn repeated_process_commands_are_idempotent_and_keep_the_projection_order() {
        let (_process, state, sink, worker) = running_fixture("supervisor-clean");
        sink.clear();
        let running = state.process_start(&main_caller(), "fixture.worker").unwrap();
        assert_eq!(
            state.process_start(&main_caller(), "fixture.worker").unwrap(),
            running
        );
        assert_eq!(sink.phases(), [("starting", 1), ("running", 2)]);
        let stopped = state.process_stop(&main_caller(), "fixture.worker").unwrap();
        assert_eq!(
            state.process_stop(&main_caller(), "fixture.worker").unwrap(),
            stopped
        );
        assert_eq!(
            sink.phases(),
            [("starting", 1), ("running", 2), ("stopping", 3), ("stopped", 4)]
        );
        assert!(sink.revisions().is_empty());
        assert_eq!(worker.starts(), 1);
        worker.assert_reaped();
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn a_launch_gate_or_settings_failure_never_spawns_and_keeps_the_stopped_view() {
        use std::os::unix::fs::PermissionsExt;
        let process = Process::new("1.0.0", &["audio.frames"]);
        let (state, sink) = start(&process.root);
        install_fixture(&state, &process.path, &process.bytes, 0);
        let worker = state.with_process(|runtime| runtime.inject_fixture(|_| "supervisor-clean"));
        sink.clear();
        // The launch gate runs before any spawn: an installed but inactive
        // process is refused and nothing is written or launched.
        assert_eq!(
            state.process_start(&main_caller(), "fixture.worker").err(),
            Some("E_NOT_ACTIVE")
        );
        let revision = state.snapshot(&main_caller()).unwrap().revision;
        state
            .activate(&main_caller(), "fixture.worker", revision)
            .unwrap();
        // A settings delivery failure is E_STORAGE and still leaves no child.
        let data = process.root.join("data/fixture.worker");
        fs::create_dir_all(&data).unwrap();
        fs::set_permissions(&data, fs::Permissions::from_mode(0o500)).unwrap();
        let blocked = state.process_start(&main_caller(), "fixture.worker");
        fs::set_permissions(&data, fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(blocked.err(), Some("E_STORAGE"));
        assert!(!data.join("launch-settings.json").exists());
        assert_eq!(worker.starts(), 0);
        assert!(sink.phases().is_empty());
        let snapshot = state.snapshot(&main_caller()).unwrap();
        let view = snapshot.mods[0].process.as_ref().unwrap();
        assert_eq!((view.state, view.sequence), ("stopped", 0));
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn changed_settings_reach_the_worker_only_on_the_next_spawn() {
        let (process, state, _sink, worker) = running_fixture("supervisor-clean");
        let launch = process.root.join("data/fixture.worker/launch-settings.json");
        assert_eq!(
            state.process_start(&main_caller(), "fixture.worker").unwrap().state,
            "running"
        );
        assert_eq!(
            fs::read(&launch).unwrap(),
            br#"{"schemaVersion":1,"modId":"fixture.worker","values":{"enabled":true}}"#
        );
        let revision = state.snapshot(&main_caller()).unwrap().revision;
        set_enabled(&state, &main_caller(), false, revision);
        // The running worker keeps the settings it was launched with.
        assert_eq!(
            fs::read(&launch).unwrap(),
            br#"{"schemaVersion":1,"modId":"fixture.worker","values":{"enabled":true}}"#
        );
        assert_eq!(worker.starts(), 1);
        state.process_stop(&main_caller(), "fixture.worker").unwrap();
        state.process_start(&main_caller(), "fixture.worker").unwrap();
        // Only the next actual spawn receives the committed values.
        assert_eq!(
            fs::read(&launch).unwrap(),
            br#"{"schemaVersion":1,"modId":"fixture.worker","values":{"enabled":false}}"#
        );
        assert_eq!(worker.starts(), 2);
        state.process_stop(&main_caller(), "fixture.worker").unwrap();
        worker.assert_reaped();
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn an_unconfirmed_reap_blocks_registry_transitions_and_keeps_the_revision() {
        let (_process, state, sink, worker) = running_fixture("exit-after-ready-0");
        state.process_start(&main_caller(), "fixture.worker").unwrap();
        reap_externally(&worker);
        sink.clear();
        let revision = state.snapshot(&main_caller()).unwrap().revision;
        for blocked in [
            state.deactivate(&main_caller(), "fixture.worker", revision),
            state.uninstall(&main_caller(), "fixture.worker", revision),
            state.revoke(&main_caller(), "fixture.worker", revision),
        ] {
            assert_eq!(blocked.err(), Some("E_BUSY"));
        }
        // The failed reap is a view update only: the registry keeps its exact
        // committed revision and the process reports E_WORKER_CLEANUP.
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, revision);
        assert!(sink.revisions().is_empty());
        assert_eq!(sink.phases(), [("stopping", 3), ("disabled", 4)]);
        assert_eq!(
            state.process_start(&main_caller(), "fixture.worker").err(),
            Some("E_DISABLED")
        );
        let snapshot = state.snapshot(&main_caller()).unwrap();
        let view = snapshot.mods[0].process.as_ref().unwrap();
        assert_eq!(
            (view.state, view.last_error),
            ("disabled", Some("E_WORKER_CLEANUP"))
        );
        assert_eq!(worker.starts(), 1);
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn process_update_stops_the_worker_before_commit_and_never_autostarts() {
        let (mut process, state, sink, worker) = running_fixture("supervisor-clean");
        let caller = main_caller();
        state.process_start(&caller, "fixture.worker").unwrap();
        let launch = process.root.join("data/fixture.worker/launch-settings.json");
        assert_eq!(fs::read(&launch).unwrap(), br#"{"schemaVersion":1,"modId":"fixture.worker","values":{"enabled":true}}"#);
        let revision = state.snapshot(&caller).unwrap().revision;
        let revision = set_enabled(&state, &caller, false, revision).revision;
        process.publish("1.1.0", &["audio.frames"]);
        let digest = sha256(&process.bytes);
        let approved = state.approve_import(&caller, path_string(&process.path), revision, &digest).unwrap();
        sink.clear();
        let updated = state.update(&caller, path_string(&process.path), approved.revision, &digest, false).unwrap();
        assert_eq!(updated.revision, approved.revision + 1);
        assert_eq!(updated.mods[0].version, "1.1.0");
        assert_eq!(sink.revisions(), [updated.revision]);
        assert_eq!(sink.phases(), [("stopping", 3), ("stopped", 4)]);
        let view = updated.mods[0].process.as_ref().unwrap();
        assert_eq!((view.state, view.sequence), ("stopped", 4));
        assert_eq!(worker.starts(), 1);
        worker.assert_reaped();
        // No automatic relaunch: only an explicit Start uses the new target.
        let running = state.process_start(&caller, "fixture.worker").unwrap();
        assert_eq!((running.state, running.generation), ("running", 2));
        assert_eq!(worker.starts(), 2);
        assert_eq!(fs::read(&launch).unwrap(), br#"{"schemaVersion":1,"modId":"fixture.worker","values":{"enabled":false}}"#);
        state.process_stop(&caller, "fixture.worker").unwrap();
        worker.assert_reaped();
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn process_rollback_stops_the_worker_before_commit_and_never_autostarts() {
        let (mut process, state, sink, worker) = running_fixture("supervisor-clean");
        let caller = main_caller();
        let first = process.bytes.clone();
        process.publish("1.1.0", &["audio.frames"]);
        let digest = sha256(&process.bytes);
        let revision = state.snapshot(&caller).unwrap().revision;
        let approved = state.approve_import(&caller, path_string(&process.path), revision, &digest).unwrap();
        let updated = state.update(&caller, path_string(&process.path), approved.revision, &digest, false).unwrap();
        let tuned = set_enabled(&state, &caller, false, updated.revision);
        state.process_start(&caller, "fixture.worker").unwrap();
        fs::write(&process.path, &first).unwrap();
        let prior_digest = sha256(&first);
        let grant = state.approve_import(&caller, path_string(&process.path), tuned.revision, &prior_digest).unwrap();
        let launch = process.root.join("data/fixture.worker/launch-settings.json");
        assert_eq!(fs::read(&launch).unwrap(), br#"{"schemaVersion":1,"modId":"fixture.worker","values":{"enabled":false}}"#);
        sink.clear();
        let rolled = state.rollback(&caller, "fixture.worker", grant.revision).unwrap();
        assert_eq!(rolled.revision, grant.revision + 1);
        assert_eq!(rolled.mods[0].version, "1.0.0");
        assert!(rolled.mods[0].active);
        assert_eq!(sink.revisions(), [rolled.revision]);
        assert_eq!(sink.phases(), [("stopping", 3), ("stopped", 4)]);
        let view = rolled.mods[0].process.as_ref().unwrap();
        assert_eq!((view.state, view.sequence), ("stopped", 4));
        assert_eq!(worker.starts(), 1);
        worker.assert_reaped();
        // No automatic relaunch: the explicit Start uses the restored target.
        let running = state.process_start(&caller, "fixture.worker").unwrap();
        assert_eq!((running.state, running.generation), ("running", 2));
        assert_eq!(worker.starts(), 2);
        assert_eq!(fs::read(&launch).unwrap(), br#"{"schemaVersion":1,"modId":"fixture.worker","values":{"enabled":true}}"#);
        state.process_stop(&caller, "fixture.worker").unwrap();
        worker.assert_reaped();
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn an_unconfirmed_reap_blocks_process_update_without_registry_change() {
        let (mut process, state, sink, worker) = running_fixture("exit-after-ready-0");
        let caller = main_caller();
        state.process_start(&caller, "fixture.worker").unwrap();
        reap_externally(&worker);
        process.publish("1.1.0", &["audio.frames"]);
        let digest = sha256(&process.bytes);
        let revision = state.snapshot(&caller).unwrap().revision;
        let approved = state.approve_import(&caller, path_string(&process.path), revision, &digest).unwrap();
        let before = state.snapshot(&caller).unwrap();
        sink.clear();
        let attempt = state.update(&caller, path_string(&process.path), approved.revision, &digest, false);
        assert_eq!(attempt.err(), Some("E_BUSY"));
        let after = state.snapshot(&caller).unwrap();
        assert_eq!(after.revision, before.revision);
        assert_eq!(after.mods[0].version, before.mods[0].version);
        assert_eq!(serde_json::to_value(&after.mods[0].provenance).unwrap(), serde_json::to_value(&before.mods[0].provenance).unwrap());
        assert_eq!(after.mods[0].settings, before.mods[0].settings);
        assert_eq!(after.mods[0].capabilities, before.mods[0].capabilities);
        assert!(after.mods[0].active);
        assert!(sink.revisions().is_empty());
        assert_eq!(sink.phases(), [("stopping", 3), ("disabled", 4)]);
        let view = after.mods[0].process.as_ref().unwrap();
        assert_eq!((view.state, view.last_error), ("disabled", Some("E_WORKER_CLEANUP")));
        assert_eq!(state.process_start(&caller, "fixture.worker").err(), Some("E_DISABLED"));
        assert_eq!(worker.starts(), 1);
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn an_unconfirmed_reap_blocks_process_rollback_without_registry_change() {
        let (mut process, state, sink, worker) = running_fixture("exit-after-ready-0");
        let caller = main_caller();
        let first = process.bytes.clone();
        process.publish("1.1.0", &["audio.frames"]);
        let digest = sha256(&process.bytes);
        let revision = state.snapshot(&caller).unwrap().revision;
        let approved = state.approve_import(&caller, path_string(&process.path), revision, &digest).unwrap();
        let updated = state.update(&caller, path_string(&process.path), approved.revision, &digest, false).unwrap();
        state.process_start(&caller, "fixture.worker").unwrap();
        fs::write(&process.path, &first).unwrap();
        let prior_digest = sha256(&first);
        let grant = state.approve_import(&caller, path_string(&process.path), updated.revision, &prior_digest).unwrap();
        reap_externally(&worker);
        let before = state.snapshot(&caller).unwrap();
        sink.clear();
        let attempt = state.rollback(&caller, "fixture.worker", grant.revision);
        assert_eq!(attempt.err(), Some("E_BUSY"));
        let after = state.snapshot(&caller).unwrap();
        assert_eq!(after.revision, before.revision);
        assert_eq!(after.mods[0].version, "1.1.0");
        assert_eq!(serde_json::to_value(&after.mods[0].provenance).unwrap(), serde_json::to_value(&before.mods[0].provenance).unwrap());
        assert!(after.mods[0].active);
        assert!(sink.revisions().is_empty());
        assert_eq!(sink.phases(), [("stopping", 3), ("disabled", 4)]);
        let view = after.mods[0].process.as_ref().unwrap();
        assert_eq!((view.state, view.last_error), ("disabled", Some("E_WORKER_CLEANUP")));
        assert_eq!(state.process_start(&caller, "fixture.worker").err(), Some("E_DISABLED"));
        assert_eq!(worker.starts(), 1);
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn process_update_and_rollback_validate_before_stopping_the_worker() {
        let (mut process, state, sink, worker) = running_fixture("supervisor-clean");
        let caller = main_caller();
        state.process_start(&caller, "fixture.worker").unwrap();
        let before = state.snapshot(&caller).unwrap();
        let revision = before.revision;
        process.publish("1.1.0", &["audio.frames"]);
        let digest = sha256(&process.bytes);
        sink.clear();
        for (blocked, code) in [
            (state.update(&caller, path_string(&process.path), revision - 1, &digest, false), "E_CONFLICT"),
            (state.update(&caller, path_string(&process.path), revision, "00", false), "E_DIGEST"),
            (state.rollback(&caller, "fixture.worker", revision - 1), "E_CONFLICT"),
            (state.rollback(&caller, "fixture.worker", revision), "E_ROLLBACK_UNAVAILABLE"),
        ] {
            assert_eq!(blocked.err(), Some(code));
        }
        assert_eq!(state.snapshot(&caller).unwrap(), before);
        assert!(sink.revisions().is_empty());
        assert!(sink.phases().is_empty());
        let view = before.mods[0].process.as_ref().unwrap();
        assert_eq!((view.state, view.sequence), ("running", 2));
        assert_eq!(worker.starts(), 1);
        state.process_stop(&caller, "fixture.worker").unwrap();
        worker.assert_reaped();
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn a_v1_update_never_stops_an_unrelated_running_process_worker() {
        let (process, state, sink, worker) = running_fixture("supervisor-clean");
        let caller = main_caller();
        let data = data_manifest("fixture.data", "1.0.0", &[], json!({}));
        let data_path = input(process.temp.path(), "data.json", &data);
        let revision = state.snapshot(&caller).unwrap().revision;
        let installed = install_fixture(&state, &data_path, &data, revision);
        state.process_start(&caller, "fixture.worker").unwrap();
        let next = data_manifest("fixture.data", "1.1.0", &[], json!({}));
        fs::write(&data_path, &next).unwrap();
        let digest = sha256(&next);
        let approved = state.approve_import(&caller, path_string(&data_path), installed, &digest).unwrap();
        sink.clear();
        let updated = state.update(&caller, path_string(&data_path), approved.revision, &digest, false).unwrap();
        assert_eq!(updated.revision, approved.revision + 1);
        assert_eq!(sink.revisions(), [updated.revision]);
        assert!(sink.phases().is_empty());
        let worker_view = updated.mods.iter().find(|view| view.id == "fixture.worker").unwrap();
        assert_eq!(worker_view.process.as_ref().unwrap().state, "running");
        assert_eq!(worker.starts(), 1);
        state.process_stop(&caller, "fixture.worker").unwrap();
        worker.assert_reaped();
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn shutdown_cancels_the_ticker_reaps_workers_and_keeps_an_unclean_marker() {
        let (process, state, _sink, worker) = running_fixture("supervisor-clean");
        let marker = process.root.join("run.marker");
        state.process_start(&main_caller(), "fixture.worker").unwrap();
        assert!(marker.exists());
        state.shutdown();
        assert!(!marker.exists());
        worker.assert_reaped();
        // The cancelled ticker is joined once; a second exit is harmless.
        state.shutdown();

        // An unconfirmed reap keeps the unclean marker, even after the owned
        // worker map is empty and shutdown runs again.
        let (process, state, _sink, worker) = running_fixture("exit-after-ready-0");
        let marker = process.root.join("run.marker");
        state.process_start(&main_caller(), "fixture.worker").unwrap();
        reap_externally(&worker);
        assert!(marker.exists());
        state.shutdown();
        assert!(marker.exists());
        state.shutdown();
        assert!(marker.exists());
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn shutdown_rejects_start_during_ticker_join_and_after_the_sweep() {
        let (process, state, _sink, worker) = running_fixture("supervisor-clean");
        let original = state.ticker.lock().unwrap().take().unwrap();
        original.cancel.send(()).unwrap();
        original.handle.join().unwrap();
        let (cancel, signal) = mpsc::channel();
        let (entered, joining) = mpsc::channel();
        let (release, allow_exit) = mpsc::channel();
        *state.ticker.lock().unwrap() = Some(Ticker {
            cancel,
            handle: thread::spawn(move || {
                signal.recv().unwrap();
                entered.send(()).unwrap();
                allow_exit.recv().unwrap();
            }),
        });
        let during = thread::scope(|scope| {
            let shutdown = scope.spawn(|| state.shutdown());
            joining.recv_timeout(Duration::from_secs(5)).unwrap();
            let attempt = state.process_start(&main_caller(), "fixture.worker");
            release.send(()).unwrap();
            shutdown.join().unwrap();
            attempt
        });
        assert_eq!(during.err(), Some("E_BUSY"));
        assert_eq!(state.process_start(&main_caller(), "fixture.worker").err(), Some("E_BUSY"));
        assert_eq!(worker.starts(), 0);
        assert!(!process.root.join("run.marker").exists());
    }

    #[test]
    fn concurrent_v1_mutations_publish_revisions_in_commit_order() {
        let temp = tempfile::tempdir().unwrap();
        let (state, sink) = start(&temp.path().join("host"));
        let bytes = data_manifest("fixture.data", "1.0.0", &[], json!({}));
        let path = input(temp.path(), "mod.json", &bytes);
        let digest = sha256(&bytes);
        sink.pause_revision.store(true, std::sync::atomic::Ordering::SeqCst);
        std::thread::scope(|scope| {
            let first = scope.spawn(|| state.approve_import(&main_caller(),
                path.to_str().unwrap(), 0, &digest));
            sink.entered.wait();
            let before = state.snapshot(&main_caller()).map(|view| view.revision);
            let installed = state.install(&main_caller(), path.to_str().unwrap(), 1, &digest);
            sink.release.wait();
            assert_eq!(first.join().unwrap().unwrap().revision, 1);
            assert_eq!(before, Ok(1));
            assert_eq!(installed.unwrap().revision, 2);
        });
        assert_eq!(sink.revisions(), [1, 2]);
        assert!(sink.phases().is_empty());
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn a_paused_publish_blocks_no_snapshot_and_keeps_the_exact_sequence() {
        let process = Process::new("1.0.0", &["audio.frames"]);
        let sink = Arc::new(RecordingSink::default());
        sink.skip_next
            .store(true, std::sync::atomic::Ordering::SeqCst);
        sink.pause
            .store(true, std::sync::atomic::Ordering::SeqCst);
        let state = Arc::new(ModHostState::start(
            &process.root,
            false,
            policy(),
            sink.clone(),
        ));
        let installed = install_fixture(&state, &process.path, &process.bytes, 0);
        let active = state
            .activate(&main_caller(), "fixture.worker", installed)
            .unwrap();
        let worker = state.with_process(|runtime| runtime.inject_fixture(|_| "supervisor-clean"));
        sink.clear();

        let starter = {
            let state = Arc::clone(&state);
            std::thread::spawn(move || state.process_start(&main_caller(), "fixture.worker"))
        };
        sink.entered.wait();
        // The elected drainer holds no slot lock while the sink runs: a read
        // succeeds and a command queues the higher sequence without waiting.
        let snapshot = state.snapshot(&main_caller()).unwrap();
        assert_eq!(snapshot.revision, active.revision);
        assert_eq!(
            snapshot.mods[0]
                .process
                .as_ref()
                .map(|view| (view.state, view.sequence)),
            Some(("running", 2))
        );
        let stopped = state.process_stop(&main_caller(), "fixture.worker").unwrap();
        assert_eq!((stopped.state, stopped.sequence), ("stopped", 4));
        sink.release.wait();
        assert_eq!(starter.join().unwrap().unwrap().sequence, 2);

        // Nothing overtook the paused first event and no view bumped the
        // registry revision.
        assert_eq!(
            sink.phases(),
            [("starting", 1), ("running", 2), ("stopping", 3), ("stopped", 4)]
        );
        assert!(sink.revisions().is_empty());
        assert_eq!(worker.starts(), 1);
        worker.assert_reaped();
    }

    /// The injected launch parks between the reservation and the adoption, so a
    /// test can observe the slot while the spawn is still in flight.
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    #[derive(Default)]
    struct Gate {
        parked: bool,
        released: bool,
    }

    /// A park can arrive after a fork, an exec and a failed handshake of the
    /// ~244 MiB test ELF on a loaded machine; the wait is by condition with a
    /// generous ceiling, and only its failure path consumes it.
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    const PARKED_WAIT_DEADLINE: Duration = Duration::from_secs(60);

    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    struct Parked {
        process: Process,
        state: Arc<ModHostState>,
        sink: Arc<RecordingSink>,
        worker: Arc<TestWorker>,
        gate: Arc<(Mutex<Gate>, Condvar)>,
    }

    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    impl Parked {
        fn new() -> Self {
            Self::mode(|_| true)
        }

        /// The child is up and ready, but its launch has not returned yet: a
        /// bounded shutdown wait then covers only the kill and the confirmed
        /// reap, not the fork and handshake of the test ELF.
        fn launched() -> Self {
            Self::mode_after(|_| true)
        }

        /// The first launch crashes before ready; its automatic restart parks in
        /// the handshake, so a test can observe the slot during an automatic
        /// relaunch.
        fn restarting() -> Self {
            Self::mode(|generation| generation > 1)
        }

        fn mode(parks: impl Fn(u64) -> bool + Send + Sync + 'static) -> Self {
            let process = Process::new("1.0.0", &["audio.frames"]);
            let (state, sink) = start(&process.root);
            let installed = install_fixture(&state, &process.path, &process.bytes, 0);
            state
                .activate(&main_caller(), "fixture.worker", installed)
                .unwrap();
            let gate = Arc::new((Mutex::new(Gate::default()), Condvar::new()));
            let launch = Arc::clone(&gate);
            let worker = state.with_process(|runtime| {
                runtime.inject_fixture(move |generation| {
                    if !parks(generation) {
                        return "exit-before-ready-0";
                    }
                    let (lock, wake) = &*launch;
                    let mut gate = lock.lock().unwrap();
                    gate.parked = true;
                    wake.notify_all();
                    while !gate.released {
                        gate = wake.wait(gate).unwrap();
                    }
                    "supervisor-clean"
                })
            });
            sink.clear();
            Self { process, state, sink, worker, gate }
        }

        /// Same gate, entered after the launch produced its child. The pre-fork
        /// park shape stays covered by `s4_u2` and the stop tests, which need
        /// the launch to be in flight before any child exists.
        fn mode_after(parks: impl Fn(u64) -> bool + Send + Sync + 'static) -> Self {
            let process = Process::new("1.0.0", &["audio.frames"]);
            let (state, sink) = start(&process.root);
            let installed = install_fixture(&state, &process.path, &process.bytes, 0);
            state
                .activate(&main_caller(), "fixture.worker", installed)
                .unwrap();
            let gate = Arc::new((Mutex::new(Gate::default()), Condvar::new()));
            let launch = Arc::clone(&gate);
            let worker = state.with_process(|runtime| {
                runtime.inject_fixture_after_launch(
                    |_| "supervisor-clean",
                    move |generation| {
                        if !parks(generation) {
                            return;
                        }
                        let (lock, wake) = &*launch;
                        let mut gate = lock.lock().unwrap();
                        gate.parked = true;
                        wake.notify_all();
                        while !gate.released {
                            gate = wake.wait(gate).unwrap();
                        }
                    },
                )
            });
            sink.clear();
            Self { process, state, sink, worker, gate }
        }

        /// Waits until the launch parks. A real fork, exec and failed handshake
        /// of the test ELF can take well over ten seconds on a loaded machine,
        /// so this waits by condition with a generous deadline; the failure is
        /// reported after dropping the guard, so the gate is never poisoned by
        /// this assertion (a poison cascade would hide the real failure).
        fn wait_parked(&self) {
            let (lock, wake) = &*self.gate;
            let gate = lock.lock().unwrap_or_else(|poison| poison.into_inner());
            let (gate, _) = wake
                .wait_timeout_while(gate, PARKED_WAIT_DEADLINE, |gate| !gate.parked)
                .unwrap_or_else(|poison| poison.into_inner());
            let parked = gate.parked;
            drop(gate);
            assert!(
                parked,
                "the launch never parked within {PARKED_WAIT_DEADLINE:?}"
            );
        }

        /// Runs one command while the launch is parked. The launch is released
        /// either way, so a blocking command fails on the missing result instead
        /// of hanging the suite.
        fn while_parked<T: Send>(&self, command: impl FnOnce() -> T + Send) -> Option<T> {
            std::thread::scope(|scope| {
                let (tx, rx) = std::sync::mpsc::channel();
                let handle = scope.spawn(move || {
                    let _ = tx.send(command());
                });
                let early = rx.recv_timeout(Duration::from_secs(3)).ok();
                let (lock, wake) = &*self.gate;
                lock.lock().unwrap().released = true;
                wake.notify_all();
                handle.join().unwrap();
                early
            })
        }
    }

    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    impl Parked {
        /// A second installed process, so one tick can owe two restarts.
        fn with_second(self) -> (Self, Process) {
            let mut other = Process::new("1.0.0", &["audio.frames"]);
            let mut manifest: serde_json::Value = serde_json::from_slice(&other.bytes).unwrap();
            manifest["id"] = json!("fixture.other");
            other.bytes = serde_json::to_vec(&manifest).unwrap();
            fs::write(&other.path, &other.bytes).unwrap();
            let revision = self.state.snapshot(&main_caller()).unwrap().revision;
            let installed = install_fixture(&self.state, &other.path, &other.bytes, revision);
            self.state.activate(&main_caller(), "fixture.other", installed).unwrap();
            (self, other)
        }
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn s4_u1_parked_start_keeps_reads_answering_and_reports_starting() {
        let parked = Parked::new();
        std::thread::scope(|scope| {
            let starter = {
                let state = Arc::clone(&parked.state);
                scope.spawn(move || state.process_start(&main_caller(), "fixture.worker"))
            };
            parked.wait_parked();
            // The reservation is projected and the slot is free: a snapshot, a
            // status read, a list and a duplicate start all answer while the
            // handshake waits, and the duplicate never launches a second child.
            let read = parked.while_parked(|| {
                let snapshot = parked.state.snapshot(&main_caller()).unwrap();
                let status = parked.state.process_status(&main_caller()).unwrap();
                let listed = parked.state.list(&main_caller()).unwrap();
                let repeated = parked.state.process_start(&main_caller(), "fixture.worker");
                (
                    snapshot.mods[0].process.clone(),
                    status.processes[0].process.clone(),
                    listed.mods[0].process.clone(),
                    repeated,
                )
            });
            let running = starter.join().unwrap().unwrap();
            let (snapshot, status, listed, repeated) =
                read.expect("a read blocked on the parked launch");
            for view in [snapshot, Some(status), listed] {
                let view = view.expect("the reservation is projected");
                assert_eq!((view.state, view.generation), ("starting", 1));
            }
            assert_eq!(repeated.unwrap().state, "starting");
            // The launch is adopted once and the ordered drain keeps its phases.
            assert_eq!((running.state, running.generation), ("running", 1));
            assert_eq!(parked.sink.phases(), [("starting", 1), ("running", 2)]);
            assert_eq!(parked.worker.starts(), 1);
            parked.state.process_stop(&main_caller(), "fixture.worker").unwrap();
            parked.worker.assert_reaped();
        });
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn s4_u1_stop_during_the_flight_is_stopping_until_the_confirmed_reap() {
        let parked = Parked::new();
        std::thread::scope(|scope| {
            let starter = {
                let state = Arc::clone(&parked.state);
                scope.spawn(move || state.process_start(&main_caller(), "fixture.worker"))
            };
            parked.wait_parked();
            let stopped =
                parked.while_parked(|| parked.state.process_stop(&main_caller(), "fixture.worker"));
            let started = starter.join().unwrap().unwrap();
            let stopped = stopped.expect("stop blocked on the parked launch").unwrap();
            // The stop is the fence: no `stopped` before the in-flight child is
            // reaped, and no late `running` ever lands.
            assert_eq!(stopped.state, "stopping", "stopped before the confirmed reap");
            assert_eq!(started.state, "stopped");
            let phases = [("starting", 1), ("stopping", 2), ("stopped", 3)];
            assert_eq!(parked.sink.phases(), phases);
            parked.worker.assert_reaped();
        });
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn s4_u1_a_settle_after_stop_is_never_adopted_as_ready() {
        let parked = Parked::new();
        std::thread::scope(|scope| {
            let starter = {
                let state = Arc::clone(&parked.state);
                scope.spawn(move || state.process_start(&main_caller(), "fixture.worker"))
            };
            parked.wait_parked();
            parked
                .while_parked(|| parked.state.process_stop(&main_caller(), "fixture.worker"));
            let started = starter.join().unwrap().unwrap();
            // The child existed, was never published as ready and was reaped:
            // a cancelled launch is not a failure and grants no new generation.
            assert_eq!(parked.worker.starts(), 1);
            assert!(parked
                .sink
                .phases()
                .iter()
                .all(|(state, _)| *state != "running"));
            assert_eq!((started.generation, started.failures), (1, 0));
            assert_eq!((started.state, started.last_error), ("stopped", None));
            parked.worker.assert_reaped();
            // Only the confirmed reap lets the id and its generation advance.
            let restarted = parked
                .state
                .process_start(&main_caller(), "fixture.worker")
                .unwrap();
            assert_eq!((restarted.state, restarted.generation), ("running", 2));
            parked
                .state
                .process_stop(&main_caller(), "fixture.worker")
                .unwrap();
            parked.worker.assert_reaped();
        });
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn s4_u1_shutdown_waits_for_the_in_flight_launch_and_a_confirmed_reap_is_a_clean_close() {
        // The launch parks with its child already up, so the production settle
        // bound covers only the kill and the confirmed reap, not the fork and
        // handshake; the pre-fork park shape stays covered by `s4_u2` and the
        // stop tests.
        let parked = Parked::launched();
        let marker = parked.process.root.join("run.marker");
        std::thread::scope(|scope| {
            let starter = {
                let state = Arc::clone(&parked.state);
                scope.spawn(move || state.process_start(&main_caller(), "fixture.worker"))
            };
            parked.wait_parked();
            assert!(marker.exists());
            // Shutdown fences the launch and then waits for it: a launched child
            // is killed and confirmed reaped by its own caller first, so the
            // close is clean and no Ready is published late.
            let halted = parked.while_parked(|| parked.state.shutdown());
            assert_eq!(halted, None, "shutdown returned before the launch settled");
            let late = starter.join().unwrap().expect("the late start reports the reap");
            assert_eq!(late.state, "stopped");
            assert_eq!(parked.sink.phases(), [("starting", 1), ("stopped", 2)]);
            assert_eq!(parked.worker.starts(), 1);
            parked.worker.assert_reaped();
            assert!(!marker.exists(), "a confirmed reap is a clean close");
        });
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn s4_u2_a_registry_mutation_during_a_start_in_flight_is_busy_until_the_reap() {
        let parked = Parked::new();
        std::thread::scope(|scope| {
            let starter = {
                let state = Arc::clone(&parked.state);
                scope.spawn(move || state.process_start(&main_caller(), "fixture.worker"))
            };
            parked.wait_parked();
            let before = parked.state.snapshot(&main_caller()).unwrap();
            // The mutation reaches the registry gate while the launch is parked:
            // the existing E_BUSY refuses it and nothing is committed.
            let busy = parked.while_parked(|| {
                let result =
                    parked.state.deactivate(&main_caller(), "fixture.worker", before.revision);
                (result, parked.state.snapshot(&main_caller()).unwrap())
            });
            let started = starter.join().unwrap().unwrap();
            let (busy, unchanged) = busy.expect("the mutation blocked on the parked launch");
            assert_eq!(busy.err(), Some("E_BUSY"));
            assert_eq!(unchanged, before, "a busy mutation changed the registry");
            assert!(unchanged.mods[0].active);
            assert_eq!(
                unchanged.mods[0].process.as_ref().map(|view| view.state),
                Some("starting")
            );
            // The same call commits once the launch settled; its own stop then
            // reaps that running child before the registry commit.
            assert_eq!(started.state, "running");
            let committed = parked
                .state
                .deactivate(&main_caller(), "fixture.worker", before.revision)
                .unwrap();
            assert_eq!(committed.revision, before.revision + 1);
            assert!(!committed.mods[0].active);
            let stopped = committed.mods[0].process.as_ref().expect("process projection");
            assert_eq!((stopped.state, stopped.generation), ("stopped", 1));
            assert_eq!(parked.worker.starts(), 1);
            parked.worker.assert_reaped();
        });
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn s4_u3_an_automatic_restart_handshake_does_not_hold_the_slot_lock() {
        let parked = Parked::restarting();
        std::thread::scope(|scope| {
            let ticker = {
                let state = Arc::clone(&parked.state);
                scope.spawn(move || {
                    let crashed = state.process_start(&main_caller(), "fixture.worker").unwrap();
                    // The retry deadline passes inside this tick: the restart is
                    // reserved under the slot lock and its handshake parks.
                    state.advance_process(Instant::now() + Duration::from_secs(30));
                    crashed
                })
            };
            parked.wait_parked();
            // The same read a user makes answers while the automatic handshake
            // is parked, and it reports the phase the reservation published.
            let read = parked.while_parked(|| {
                parked.state.process_status(&main_caller()).unwrap().processes[0]
                    .process
                    .clone()
            });
            let crashed = ticker.join().unwrap();
            assert_eq!((crashed.state, crashed.generation), ("crashed", 1));
            let starting = read.expect("a read blocked on the parked restart");
            assert_eq!((starting.state, starting.generation), ("starting", 2));
            // Released: the handshake settles the one reservation that owns it.
            let running = parked
                .state
                .process_status(&main_caller())
                .unwrap()
                .processes[0]
                .process
                .clone();
            assert_eq!((running.state, running.generation), ("running", 2));
            assert_eq!(
                parked.sink.phases(),
                [("starting", 1), ("crashed", 2), ("starting", 3), ("running", 4)]
            );
            assert_eq!(parked.worker.starts(), 2);
            parked.state.process_stop(&main_caller(), "fixture.worker").unwrap();
            parked.worker.assert_reaped();
        });
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn s4_u3_a_stop_while_a_restart_is_queued_never_spawns_it() {
        let (parked, _second) = Parked::restarting().with_second();
        // Both first launches crash before ready, so both retries are due.
        for id in ["fixture.other", "fixture.worker"] {
            assert_eq!(parked.state.process_start(&main_caller(), id).unwrap().state, "crashed");
        }
        std::thread::scope(|scope| {
            let ticker = {
                let state = Arc::clone(&parked.state);
                scope.spawn(move || {
                    // `fixture.other` takes the first handshake and parks, so the
                    // `fixture.worker` ticket is still queued when the user stops it.
                    state.advance_process(Instant::now() + Duration::from_secs(30));
                })
            };
            parked.wait_parked();
            let stopped = parked
                .while_parked(|| parked.state.process_stop(&main_caller(), "fixture.worker"))
                .expect("the stop blocked on the parked handshake")
                .unwrap();
            assert_eq!((stopped.state, stopped.generation), ("stopping", 2));
            ticker.join().unwrap();
            // The queued ticket was cancelled while it waited: it never spawns, so
            // only the first restart launched a child and this stop is terminal.
            let queued = parked
                .state
                .process_status(&main_caller())
                .unwrap()
                .processes
                .into_iter()
                .find(|entry| entry.id == "fixture.worker")
                .unwrap()
                .process;
            assert_eq!((queued.state, queued.generation), ("stopped", 2));
            assert_eq!(parked.worker.starts(), 3, "the cancelled ticket was spawned");
            let phases: Vec<_> = parked
                .sink
                .process
                .lock()
                .unwrap()
                .iter()
                .filter(|(id, _)| id == "fixture.worker")
                .map(|(_, view)| (view.state, view.sequence))
                .collect();
            assert_eq!(
                phases,
                [
                    ("starting", 1),
                    ("crashed", 2),
                    ("starting", 3),
                    ("stopping", 4),
                    ("stopped", 5)
                ]
            );
            parked.state.process_stop(&main_caller(), "fixture.other").unwrap();
            parked.worker.assert_reaped();
        });
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn s4_u3_a_user_stop_cancels_the_pending_automatic_restart() {
        let (_process, state, sink, worker) = conversation_fixture("exit-before-ready-0");
        let crashed = state.process_start(&main_caller(), "fixture.worker").unwrap();
        assert_eq!((crashed.state, crashed.failures), ("crashed", 1));
        let stopped = state.process_stop(&main_caller(), "fixture.worker").unwrap();
        assert_eq!(stopped.state, "stopped");
        // The stop cleared the scheduled retry: the deadline it held never
        // relaunches, so no `starting` is published again and no id is reused.
        state.advance_process(Instant::now() + Duration::from_secs(30));
        let idle = state
            .process_status(&main_caller())
            .unwrap()
            .processes[0]
            .process
            .clone();
        assert_eq!((idle.state, idle.generation), ("stopped", 1));
        assert_eq!(worker.starts(), 1);
        assert_eq!(
            sink.phases(),
            [("starting", 1), ("crashed", 2), ("stopped", 3)]
        );
    }

    fn screen_manifest(max_records: u32) -> Vec<u8> {
        serde_json::to_vec(&json!({
            "schemaVersion": 3, "kind": "screens", "id": "fixture.screens", "version": "1.0.0",
            "hostApi": {"min": "1.0.0", "max": "1.0.0"},
            "capabilities": ["ui.screens"],
            "settings": {},
            "screen": {
                "id": "list", "title": "Fixture", "titleField": "name", "maxRecords": max_records,
                "fields": [
                    {"id": "name", "label": "Name", "type": "string", "maxLength": 8, "default": "draft"},
                    {"id": "level", "label": "Level", "type": "integer", "min": 1, "max": 5, "default": 1},
                    {"id": "kind", "label": "Kind", "type": "enum", "values": ["a", "b"], "default": "a"},
                    {"id": "notes", "label": "Notes", "type": "text", "maxLength": 8192, "default": ""},
                    {"id": "ready", "label": "Ready", "required": true, "type": "boolean", "default": false}
                ],
                "actions": ["delete", "select", "create", "edit"],
            },
        }))
        .unwrap()
    }

    /// The same declaration as the client must read it back: every field type in
    /// declaration order, and the declared action order.
    fn declared_screen() -> Value {
        json!({
            "id": "list", "title": "Fixture", "titleField": "name", "maxRecords": 4,
            "fields": [
                {"id": "name", "label": "Name", "required": false, "type": "string", "maxLength": 8, "default": "draft"},
                {"id": "level", "label": "Level", "required": false, "type": "integer", "min": 1, "max": 5, "default": 1},
                {"id": "kind", "label": "Kind", "required": false, "type": "enum", "values": ["a", "b"], "default": "a"},
                {"id": "notes", "label": "Notes", "required": false, "type": "text", "maxLength": 8192, "default": ""},
                {"id": "ready", "label": "Ready", "required": true, "type": "boolean", "default": false}
            ],
            "actions": ["delete", "select", "create", "edit"],
        })
    }

    /// Installs and activates the screens fixture; the directory holding the
    /// import file must outlive the state.
    fn screens_state(
        root: &Path,
        directory: &Path,
    ) -> (Arc<ModHostState>, Arc<RecordingSink>, u64) {
        let (state, sink) = start(root);
        let bytes = screen_manifest(4);
        let path = input(directory, "screens.json", &bytes);
        let installed = install_fixture(&state, &path, &bytes, 0);
        let active = state
            .activate(&main_caller(), "fixture.screens", installed)
            .unwrap();
        (state, sink, active.revision)
    }

    /// Writes one document where a save would put it. The private `data` tree is
    /// what a read validates, so every level is created exactly as `0700`.
    fn seed_screen_document(root: &Path, document: &Value) -> PathBuf {
        let data = root.join("data");
        let module = data.join("fixture.screens");
        let screens = module.join("screens");
        for directory in [&data, &module, &screens] {
            let mut builder = fs::DirBuilder::new();
            builder.recursive(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                builder.mode(0o700);
            }
            builder.create(directory).unwrap();
        }
        let path = screens.join("list.json");
        fs::write(&path, serde_json::to_vec(document).unwrap()).unwrap();
        path
    }

    #[test]
    fn the_screen_read_returns_the_declaration_records_selection_and_draft() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let (state, _, revision) = screens_state(&root, directory.path());
        let document = json!({
            "schema": 2, "revision": 3, "nextId": 2,
            "records": [{"id": "r1", "values": {"name": "one", "ready": true}}],
            "selection": "r1",
        });
        let stored = seed_screen_document(&root, &document);

        let view = state
            .screen_load(&main_caller(), "fixture.screens", Some("list"))
            .unwrap();
        let serialized = serde_json::to_value(&view).unwrap();
        // Exactly the six documented keys: every one is asserted below and the
        // persisted counter never leaves the host.
        assert_eq!(serialized.as_object().unwrap().len(), 6);
        assert_eq!(serialized["screen"], declared_screen());
        assert_eq!(
            serialized["records"],
            json!([{"id": "r1", "values": {"name": "one", "ready": true}}])
        );
        assert_eq!(serialized["selection"], json!("r1"));
        assert_eq!(serialized["revision"], 3);
        // Declared defaults only: the client seeds a new record with them, and
        // no stored record ever recovers a cleared value from them.
        assert_eq!(
            serialized["draft"],
            json!({"name": "draft", "level": 1, "kind": "a", "notes": "", "ready": false})
        );
        assert_eq!(serialized["problem"], Value::Null);
        let text = serde_json::to_string(&view).unwrap();
        assert!(!text.contains("nextId") && !text.contains("schema"));
        assert_eq!(
            fs::read(&stored).unwrap(),
            serde_json::to_vec(&document).unwrap()
        );
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, revision);
    }

    #[test]
    fn the_screen_read_reports_a_missing_or_incompatible_document() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let (state, _, _) = screens_state(&root, directory.path());

        // No document yet: the empty pre-write state, and a read creates nothing.
        let view = serde_json::to_value(
            state
                .screen_load(&main_caller(), "fixture.screens", Some("list"))
                .unwrap(),
        )
        .unwrap();
        assert_eq!(view["records"], json!([]));
        assert_eq!(view["revision"], 0);
        assert_eq!(view["selection"], Value::Null);
        assert_eq!(view["problem"], Value::Null);
        assert!(!root.join("data/fixture.screens/screens").exists());

        // An incompatible document is a reported problem, never a read error,
        // and a read never repairs the bytes a later write must refuse.
        let document = json!({"schema": 9, "revision": 1, "records": [], "selection": null});
        let stored = seed_screen_document(&root, &document);
        let view = serde_json::to_value(
            state
                .screen_load(&main_caller(), "fixture.screens", Some("list"))
                .unwrap(),
        )
        .unwrap();
        assert_eq!(view["problem"], json!("E_RECORD_SCHEMA"));
        assert_eq!(view["records"], json!([]));
        assert_eq!(view["revision"], 0);
        assert_eq!(
            fs::read(&stored).unwrap(),
            serde_json::to_vec(&document).unwrap()
        );
    }

    #[test]
    fn the_screen_read_keeps_every_refusal_non_disclosing() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let (state, _) = start(&root);
        let bytes = screen_manifest(4);
        let path = input(directory.path(), "screens.json", &bytes);
        let installed = install_fixture(&state, &path, &bytes, 0);
        // Installed but never activated, and an id nothing installed.
        for id in ["fixture.screens", "ghost.mod"] {
            assert_eq!(
                state.screen_load(&main_caller(), id, Some("list")).err(),
                Some("E_NOT_FOUND")
            );
        }
        let active = state
            .activate(&main_caller(), "fixture.screens", installed)
            .unwrap();
        // Only the main window administers mod data.
        for label in ["overlay", "popup"] {
            assert_eq!(
                state
                    .screen_load(&caller(label), "fixture.screens", Some("list"))
                    .err(),
                Some("E_UNAUTHORIZED")
            );
        }
        let external = Url::parse("https://example.invalid/app").unwrap();
        assert_eq!(
            Caller::from_parts("main", &external, &policy()).err(),
            Some("E_UNAUTHORIZED")
        );
        // Only the one screen id the installed manifest declares.
        assert_eq!(
            state
                .screen_load(&main_caller(), "fixture.screens", Some("other"))
                .err(),
            Some("E_NOT_FOUND")
        );
        // A mod of another kind has no screen at all.
        let data = data_manifest("fixture.data", "1.0.0", &[], json!({}));
        let data_path = input(directory.path(), "data.json", &data);
        let next = install_fixture(&state, &data_path, &data, active.revision);
        state
            .activate(&main_caller(), "fixture.data", next)
            .unwrap();
        assert_eq!(
            state
                .screen_load(&main_caller(), "fixture.data", Some("list"))
                .err(),
            Some("E_NOT_SCREEN")
        );
    }

    #[test]
    fn the_screen_read_is_refused_in_safe_mode() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let (state, _, revision) = screens_state(&root, directory.path());
        seed_screen_document(
            &root,
            &json!({"schema": 2, "revision": 1, "nextId": 1, "records": [], "selection": null}),
        );
        drop(state);

        let (state, sink) = reopen_at(&root, true);
        assert_eq!(
            state
                .screen_load(&main_caller(), "fixture.screens", Some("list"))
                .err(),
            Some("E_SAFE_MODE")
        );
        assert!(sink.revisions().is_empty());
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, revision);
    }

    #[test]
    fn the_screen_read_without_an_id_resolves_the_declared_screen() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let (state, _, _) = screens_state(&root, directory.path());

        // Missing document: the empty pre-write state, identical to the declared id.
        let missing = state.screen_load(&main_caller(), ID, None).unwrap();
        assert_eq!(
            missing,
            state.screen_load(&main_caller(), ID, Some("list")).unwrap()
        );
        let view = serde_json::to_value(&missing).unwrap();
        assert_eq!(view["screen"], declared_screen());
        assert_eq!(view["records"], json!([]));
        assert_eq!(view["selection"], Value::Null);
        assert_eq!(view["revision"], 0);
        assert_eq!(
            view["draft"],
            json!({"name": "draft", "level": 1, "kind": "a", "notes": "", "ready": false})
        );
        assert_eq!(view["problem"], Value::Null);

        // Stored document: every field matches the read with the declared id.
        let document = json!({
            "schema": 2, "revision": 3, "nextId": 2,
            "records": [{"id": "r1", "values": {"name": "one", "ready": true}}],
            "selection": "r1",
        });
        let stored = seed_screen_document(&root, &document);
        let declared = state.screen_load(&main_caller(), ID, Some("list")).unwrap();
        let resolved = state.screen_load(&main_caller(), ID, None).unwrap();
        assert_eq!(resolved, declared);
        let view = serde_json::to_value(&resolved).unwrap();
        assert_eq!(view["screen"], declared_screen());
        assert_eq!(
            view["records"],
            json!([{"id": "r1", "values": {"name": "one", "ready": true}}])
        );
        assert_eq!(view["selection"], json!("r1"));
        assert_eq!(view["revision"], 3);
        assert_eq!(
            view["draft"],
            json!({"name": "draft", "level": 1, "kind": "a", "notes": "", "ready": false})
        );
        assert_eq!(view["problem"], Value::Null);

        // The document path is the declared screen's: a write through the
        // declared id is the data read back without an id.
        let created = state
            .screen_create(&main_caller(), ID, "list", 3, vals("two"))
            .unwrap();
        assert_eq!(write_json(&created), json!({"id": "r2", "revision": 4}));
        let view =
            serde_json::to_value(state.screen_load(&main_caller(), ID, None).unwrap()).unwrap();
        assert_eq!(
            view["records"][1],
            json!({"id": "r2", "values": {"name": "two", "ready": true}})
        );
        assert_eq!(view["revision"], 4);
        assert!(stored.is_file());
    }

    #[test]
    fn the_screen_read_without_an_id_keeps_every_refusal() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let (state, _) = start(&root);
        let bytes = screen_manifest(4);
        let path = input(directory.path(), "screens.json", &bytes);
        let installed = install_fixture(&state, &path, &bytes, 0);
        // Inactive and unknown mods are the same non-disclosing E_NOT_FOUND.
        for id in [ID, "ghost.mod"] {
            assert_eq!(
                state.screen_load(&main_caller(), id, None).err(),
                Some("E_NOT_FOUND")
            );
        }
        let active = state.activate(&main_caller(), ID, installed).unwrap();
        // Only the main window administers mod data.
        for label in ["overlay", "popup"] {
            assert_eq!(
                state.screen_load(&caller(label), ID, None).err(),
                Some("E_UNAUTHORIZED")
            );
        }
        // A wrong explicit id stays E_NOT_FOUND.
        assert_eq!(
            state.screen_load(&main_caller(), ID, Some("other")).err(),
            Some("E_NOT_FOUND")
        );
        // Another kind has no screen at all.
        let data = data_manifest("fixture.data", "1.0.0", &[], json!({}));
        let data_path = input(directory.path(), "data.json", &data);
        let next = install_fixture(&state, &data_path, &data, active.revision);
        state
            .activate(&main_caller(), "fixture.data", next)
            .unwrap();
        assert_eq!(
            state
                .screen_load(&main_caller(), "fixture.data", None)
                .err(),
            Some("E_NOT_SCREEN")
        );
        // Damaged package bytes name their own failure.
        let package = root.join("packages/fixture.screens/1.0.0/mod.json");
        fs::remove_file(&package).unwrap();
        assert_eq!(
            state.screen_load(&main_caller(), ID, None).err(),
            Some("E_STORAGE")
        );
        fs::write(&package, screen_manifest(5)).unwrap();
        assert_eq!(
            state.screen_load(&main_caller(), ID, None).err(),
            Some("E_DIGEST")
        );
        drop(state);

        // Safe mode still refuses before any package or document read.
        let safe_directory = tempfile::tempdir().unwrap();
        let safe_root = safe_directory.path().join("host");
        let (state, _, revision) = screens_state(&safe_root, safe_directory.path());
        drop(state);
        let (state, sink) = reopen_at(&safe_root, true);
        assert_eq!(
            state.screen_load(&main_caller(), ID, None).err(),
            Some("E_SAFE_MODE")
        );
        assert!(sink.revisions().is_empty());
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, revision);
    }

    #[test]
    fn a_screen_read_publishes_no_event_and_keeps_the_registry_revision() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let (state, sink, revision) = screens_state(&root, directory.path());
        let before = state.snapshot(&main_caller()).unwrap();
        sink.clear();

        assert!(state
            .screen_load(&main_caller(), "fixture.screens", Some("list"))
            .is_ok());
        assert!(sink.revisions().is_empty());
        assert_eq!(state.snapshot(&main_caller()).unwrap(), before);
        assert_eq!(before.revision, revision);
    }

    const ID: &str = "fixture.screens";
    type Values = serde_json::Map<String, Value>;
    type WriteResult = Result<RecordWrite, &'static str>;

    fn fields(value: Value) -> Values {
        value.as_object().expect("object values").clone()
    }

    fn record(name: &str) -> Value {
        json!({"name": name, "ready": true})
    }

    fn vals(name: &str) -> Values {
        fields(record(name))
    }

    fn create(state: &ModHostState, revision: u64, values: Values) -> WriteResult {
        state.screen_create(&main_caller(), ID, "list", revision, values)
    }

    fn edit(state: &ModHostState, revision: u64, values: Values) -> WriteResult {
        state.screen_edit(&main_caller(), ID, "list", revision, "r1", values)
    }

    fn delete(state: &ModHostState, revision: u64) -> WriteResult {
        state.screen_delete(&main_caller(), ID, "list", revision, "r1")
    }

    fn select(state: &ModHostState, revision: u64) -> WriteResult {
        state.screen_select(&main_caller(), ID, "list", revision, "r1")
    }

    fn write_json(write: &RecordWrite) -> Value {
        serde_json::to_value(write).unwrap()
    }

    fn screen_view(state: &ModHostState) -> Value {
        let view = state.screen_load(&main_caller(), ID, Some("list")).unwrap();
        serde_json::to_value(view).unwrap()
    }

    fn seeded_screen(root: &Path) -> PathBuf {
        seed_screen_document(
            root,
            &json!({
                "schema": 2, "revision": 2, "nextId": 2,
                "records": [{"id": "r1", "values": {"name": "one", "ready": true}}],
                "selection": "r1",
            }),
        )
    }

    fn all_writes(
        state: &ModHostState,
        actor: &Caller,
        id: &str,
        revision: u64,
    ) -> [WriteResult; 4] {
        let values = || fields(record("new"));
        [
            state.screen_create(actor, id, "list", revision, values()),
            state.screen_edit(actor, id, "list", revision, "r1", values()),
            state.screen_delete(actor, id, "list", revision, "r1"),
            state.screen_select(actor, id, "list", revision, "r1"),
        ]
    }

    fn refused(
        state: &ModHostState,
        stored: &Path,
        before: &[u8],
        result: WriteResult,
        code: &str,
    ) {
        assert_eq!(result.err(), Some(code));
        assert_eq!(fs::read(stored).unwrap(), before);
        assert_eq!(screen_view(state)["revision"], 2);
    }

    #[test]
    fn the_screen_writes_return_the_record_and_persist_without_publishing() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let (state, sink, revision) = screens_state(&root, directory.path());
        sink.clear();

        let created = create(&state, 0, vals("one")).unwrap();
        assert_eq!(write_json(&created), json!({"id": "r1", "revision": 1}));
        let view = screen_view(&state);
        assert_eq!(view["records"][0]["values"], record("one"));
        assert_eq!(view["selection"], Value::Null);
        assert_eq!(view["revision"], 1);

        let edited = edit(&state, 1, vals("two")).unwrap();
        assert_eq!(write_json(&edited), json!({"id": "r1", "revision": 2}));
        let view = screen_view(&state);
        assert_eq!(view["records"][0]["values"], record("two"));
        assert_eq!(view["revision"], 2);

        let selected = select(&state, 2).unwrap();
        assert_eq!(write_json(&selected), json!({"id": "r1", "revision": 3}));
        let view = screen_view(&state);
        assert_eq!(view["selection"], "r1");
        assert_eq!(view["revision"], 3);

        let deleted = delete(&state, 3).unwrap();
        assert_eq!(write_json(&deleted), json!({"id": "r1", "revision": 4}));
        let view = screen_view(&state);
        assert_eq!(view["records"], json!([]));
        assert_eq!(view["selection"], Value::Null);
        assert_eq!(view["revision"], 4);
        assert!(sink.revisions().is_empty());
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, revision);
    }

    #[test]
    fn the_screen_writes_refuse_non_main_callers_and_safe_mode() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let (state, _, revision) = screens_state(&root, directory.path());
        let stored = seeded_screen(&root);
        let before = fs::read(&stored).unwrap();

        for label in ["overlay", "popup"] {
            for result in all_writes(&state, &caller(label), ID, 2) {
                assert_eq!(result.err(), Some("E_UNAUTHORIZED"));
            }
        }
        assert_eq!(fs::read(&stored).unwrap(), before);
        assert_eq!(screen_view(&state)["revision"], 2);
        drop(state);

        let (state, sink) = reopen_at(&root, true);
        for result in all_writes(&state, &main_caller(), ID, 2) {
            assert_eq!(result.err(), Some("E_SAFE_MODE"));
        }
        assert_eq!(fs::read(&stored).unwrap(), before);
        assert!(sink.revisions().is_empty());
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, revision);
    }

    #[test]
    fn the_screen_writes_refuse_stale_missing_and_incompatible_documents() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let (state, _, _) = screens_state(&root, directory.path());
        let stored = seeded_screen(&root);
        let before = fs::read(&stored).unwrap();

        for result in [
            create(&state, 1, vals("new")),
            edit(&state, 1, vals("new")),
            delete(&state, 1),
            select(&state, 1),
        ] {
            refused(&state, &stored, &before, result, "E_REVISION");
        }
        for result in [
            state.screen_edit(&main_caller(), ID, "list", 2, "r9", vals("new")),
            state.screen_delete(&main_caller(), ID, "list", 2, "r9"),
            state.screen_select(&main_caller(), ID, "list", 2, "r9"),
        ] {
            refused(&state, &stored, &before, result, "E_RECORD_MISSING");
        }

        let document = json!({"schema": 9, "revision": 4, "records": [], "selection": null});
        let stored = seed_screen_document(&root, &document);
        let before = fs::read(&stored).unwrap();
        for result in all_writes(&state, &main_caller(), ID, 4) {
            assert_eq!(result.err(), Some("E_DATA_INCOMPATIBLE"));
        }
        assert_eq!(fs::read(&stored).unwrap(), before);
        let view = screen_view(&state);
        assert_eq!(view["problem"], "E_RECORD_SCHEMA");
        assert_eq!(view["records"], json!([]));
        assert_eq!(view["revision"], 0);
    }

    #[test]
    fn the_screen_writes_refuse_undeclared_actions_and_invalid_values() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let (state, _) = start(&root);
        let mut manifest: Value = serde_json::from_slice(&screen_manifest(4)).unwrap();
        manifest["screen"]["actions"] = json!(["create"]);
        let bytes = serde_json::to_vec(&manifest).unwrap();
        let path = input(directory.path(), "limited.json", &bytes);
        let installed = install_fixture(&state, &path, &bytes, 0);
        state.activate(&main_caller(), ID, installed).unwrap();
        let stored = seeded_screen(&root);
        let before = fs::read(&stored).unwrap();
        for result in [
            edit(&state, 2, vals("new")),
            delete(&state, 2),
            select(&state, 2),
        ] {
            refused(&state, &stored, &before, result, "E_ACTION_UNDECLARED");
        }
        drop(state);

        let normal = tempfile::tempdir().unwrap();
        let root = normal.path().join("host");
        let (state, _, _) = screens_state(&root, normal.path());
        let stored = seeded_screen(&root);
        let before = fs::read(&stored).unwrap();
        let long = vals("toolong-name");
        let null = fields(json!({"name": Value::Null, "ready": true}));
        let extra = fields(json!({"ready": true, "ghost": true}));
        let short = fields(json!({"name": "ok"}));
        for (values, code) in [
            (long, "E_RECORD_VALUE"),
            (null, "E_RECORD_VALUE"),
            (extra, "E_RECORD_FIELD"),
            (short, "E_RECORD_REQUIRED"),
        ] {
            let made = create(&state, 2, values.clone());
            refused(&state, &stored, &before, made, code);
            let changed = edit(&state, 2, values);
            refused(&state, &stored, &before, changed, code);
        }
    }

    #[test]
    fn the_screen_writes_refuse_unknown_mods_and_other_kinds() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let (state, _, revision) = screens_state(&root, directory.path());
        let stored = seeded_screen(&root);
        let before = fs::read(&stored).unwrap();

        let data_id = "fixture.data";
        let data = data_manifest(data_id, "1.0.0", &[], json!({}));
        let data_path = input(directory.path(), "data.json", &data);
        let next = install_fixture(&state, &data_path, &data, revision);
        state.activate(&main_caller(), data_id, next).unwrap();
        for result in all_writes(&state, &main_caller(), data_id, 2) {
            refused(&state, &stored, &before, result, "E_NOT_SCREEN");
        }
        for result in all_writes(&state, &main_caller(), "ghost.mod", 2) {
            refused(&state, &stored, &before, result, "E_NOT_FOUND");
        }
    }

    #[test]
    fn the_screen_write_flow_clears_fields_and_never_reuses_ids() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let (state, _, revision) = screens_state(&root, directory.path());
        let filled = fields(json!({
            "name": "first", "kind": "b", "notes": "keep", "ready": true
        }));
        let created = create(&state, 0, filled).unwrap();
        assert_eq!((created.id.as_str(), created.revision), ("r1", 1));
        let edited = edit(&state, created.revision, vals("first")).unwrap();
        assert_eq!((edited.id.as_str(), edited.revision), ("r1", 2));
        let view = screen_view(&state);
        assert_eq!(view["records"][0]["values"], record("first"));
        assert!(view["records"][0]["values"].get("notes").is_none());

        let selected = select(&state, edited.revision).unwrap();
        let deleted = delete(&state, selected.revision).unwrap();
        let view = screen_view(&state);
        assert_eq!(view["records"], json!([]));
        assert_eq!(view["selection"], Value::Null);
        assert_eq!(view["revision"], deleted.revision);
        let again = create(&state, deleted.revision, vals("next")).unwrap();
        assert_eq!((again.id.as_str(), again.revision), ("r2", 5));
        let view = screen_view(&state);
        assert_eq!(view["records"][0]["id"], "r2");
        assert_eq!(view["records"][0]["values"], record("next"));
        assert_eq!(view["revision"], 5);
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, revision);
    }

    const PERFILES_ID: &str = "demo.perfiles";
    const PERFILES_SCREEN: &str = "perfiles";
    const RUTINAS_ID: &str = "demo.rutinas";
    const RUTINAS_SCREEN: &str = "rutinas";

    fn perfiles_screen() -> Value {
        json!({
            "id": PERFILES_SCREEN, "title": "Perfiles", "titleField": "nombre", "maxRecords": 2,
            "fields": [
                {"id": "nombre", "label": "Nombre", "required": false, "type": "string", "maxLength": 10, "default": "Nuevo"},
                {"id": "nivel", "label": "Nivel", "required": false, "type": "integer", "min": 1, "max": 3, "default": 1},
                {"id": "tema", "label": "Tema", "required": false, "type": "enum", "values": ["claro", "oscuro"], "default": "claro"},
                {"id": "destacado", "label": "Destacado", "required": true, "type": "boolean", "default": false},
            ],
            "actions": ["create", "edit", "delete", "select"],
        })
    }

    fn rutinas_screen() -> Value {
        json!({
            "id": RUTINAS_SCREEN, "title": "Rutinas", "titleField": "titulo", "maxRecords": 3,
            "fields": [
                {"id": "titulo", "label": "Titulo", "required": false, "type": "string", "maxLength": 24, "default": "Nueva rutina"},
                {"id": "duracion", "label": "Duracion", "required": false, "type": "integer", "min": 5, "max": 120, "default": 30},
                {"id": "descripcion", "label": "Descripcion", "required": true, "type": "text", "maxLength": 256, "default": ""},
                {"id": "categoria", "label": "Categoria", "required": false, "type": "enum", "values": ["fuerza", "cardio", "movilidad"], "default": "fuerza"},
                {"id": "completada", "label": "Completada", "required": false, "type": "boolean", "default": false},
            ],
            "actions": ["create", "edit", "select"],
        })
    }

    fn screens_manifest(id: &str, screen: Value) -> Vec<u8> {
        serde_json::to_vec(&json!({
            "schemaVersion": 3,
            "kind": "screens",
            "id": id,
            "version": "1.0.0",
            "hostApi": {"min": "1.0.0", "max": "1.0.0"},
            "capabilities": ["ui.screens"],
            "settings": {},
            "screen": screen,
        }))
        .unwrap()
    }

    fn install_and_activate(
        state: &ModHostState,
        directory: &Path,
        file: &str,
        id: &str,
        screen: Value,
        expected_revision: u64,
    ) -> u64 {
        let bytes = screens_manifest(id, screen);
        let path = input(directory, file, &bytes);
        let installed = install_fixture(state, &path, &bytes, expected_revision);
        state
            .activate(&main_caller(), id, installed)
            .unwrap()
            .revision
    }

    fn start_two_screen_packages(directory: &Path, root: &Path) -> (Arc<ModHostState>, u64) {
        let (state, _) = start(root);
        let revision = install_and_activate(
            &state, directory, "perfiles.json", PERFILES_ID, perfiles_screen(), 0,
        );
        let revision = install_and_activate(
            &state, directory, "rutinas.json", RUTINAS_ID, rutinas_screen(), revision,
        );
        (state, revision)
    }

    fn package_view(state: &ModHostState, id: &str, screen_id: &str) -> Value {
        let view = state
            .screen_load(&main_caller(), id, Some(screen_id))
            .unwrap();
        serde_json::to_value(view).unwrap()
    }

    fn perfiles_record(nombre: &str, tema: &str) -> Values {
        fields(json!({"nombre": nombre, "nivel": 2, "tema": tema, "destacado": true}))
    }

    fn rutinas_record(titulo: &str, duracion: i64) -> Values {
        fields(json!({
            "titulo": titulo, "duracion": duracion, "descripcion": "series",
            "categoria": "cardio", "completada": false,
        }))
    }

    #[test]
    fn two_screen_packages_drive_the_same_host_with_their_own_declarations() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let (state, revision) = start_two_screen_packages(directory.path(), &root);

        let perfiles = package_view(&state, PERFILES_ID, PERFILES_SCREEN);
        assert_eq!(perfiles["screen"], perfiles_screen());
        assert_eq!(
            perfiles["draft"],
            json!({"nombre": "Nuevo", "nivel": 1, "tema": "claro", "destacado": false})
        );
        assert_eq!(perfiles["records"], json!([]));
        assert_eq!(perfiles["selection"], Value::Null);
        assert_eq!(perfiles["revision"], 0);
        assert_eq!(perfiles["problem"], Value::Null);

        let rutinas = package_view(&state, RUTINAS_ID, RUTINAS_SCREEN);
        assert_eq!(rutinas["screen"], rutinas_screen());
        assert_eq!(
            rutinas["draft"],
            json!({
                "titulo": "Nueva rutina", "duracion": 30, "descripcion": "",
                "categoria": "fuerza", "completada": false,
            })
        );
        assert_eq!(rutinas["records"], json!([]));
        assert_eq!(rutinas["selection"], Value::Null);
        assert_eq!(rutinas["revision"], 0);
        assert_eq!(rutinas["problem"], Value::Null);
        assert_ne!(perfiles["screen"], rutinas["screen"]);

        for (id, expected) in [
            (PERFILES_ID, perfiles.clone()),
            (RUTINAS_ID, rutinas.clone()),
        ] {
            let resolved = state.screen_load(&main_caller(), id, None).unwrap();
            assert_eq!(serde_json::to_value(resolved).unwrap(), expected);
        }

        let created = state
            .screen_create(&main_caller(), PERFILES_ID, PERFILES_SCREEN, 0, perfiles_record("Ana", "claro"))
            .unwrap();
        assert_eq!(write_json(&created), json!({"id": "r1", "revision": 1}));
        let perfiles = package_view(&state, PERFILES_ID, PERFILES_SCREEN);
        assert_eq!(
            perfiles["records"],
            json!([{"id": "r1", "values": perfiles_record("Ana", "claro")}])
        );
        assert_eq!(perfiles["revision"], 1);
        assert_eq!(perfiles["selection"], Value::Null);
        assert_eq!(package_view(&state, RUTINAS_ID, RUTINAS_SCREEN), rutinas);

        let created = state
            .screen_create(&main_caller(), RUTINAS_ID, RUTINAS_SCREEN, 0, rutinas_record("Fuerza", 45))
            .unwrap();
        assert_eq!(write_json(&created), json!({"id": "r1", "revision": 1}));
        let rutinas = package_view(&state, RUTINAS_ID, RUTINAS_SCREEN);
        assert_eq!(
            rutinas["records"],
            json!([{"id": "r1", "values": rutinas_record("Fuerza", 45)}])
        );
        assert_eq!(rutinas["revision"], 1);
        assert_eq!(rutinas["selection"], Value::Null);
        assert_eq!(package_view(&state, PERFILES_ID, PERFILES_SCREEN), perfiles);

        let created = state
            .screen_create(&main_caller(), PERFILES_ID, PERFILES_SCREEN, 1, perfiles_record("Luis", "oscuro"))
            .unwrap();
        assert_eq!(write_json(&created), json!({"id": "r2", "revision": 2}));
        let perfiles = package_view(&state, PERFILES_ID, PERFILES_SCREEN);
        assert_eq!(
            perfiles["records"],
            json!([
                {"id": "r1", "values": perfiles_record("Ana", "claro")},
                {"id": "r2", "values": perfiles_record("Luis", "oscuro")},
            ])
        );
        assert_eq!(perfiles["revision"], 2);
        assert_eq!(perfiles["selection"], Value::Null);
        assert_eq!(package_view(&state, RUTINAS_ID, RUTINAS_SCREEN), rutinas);

        let edited = state
            .screen_edit(&main_caller(), RUTINAS_ID, RUTINAS_SCREEN, 1, "r1", rutinas_record("Cardio", 25))
            .unwrap();
        assert_eq!(write_json(&edited), json!({"id": "r1", "revision": 2}));
        let rutinas = package_view(&state, RUTINAS_ID, RUTINAS_SCREEN);
        assert_eq!(
            rutinas["records"],
            json!([{"id": "r1", "values": rutinas_record("Cardio", 25)}])
        );
        assert_eq!(rutinas["revision"], 2);
        assert_eq!(rutinas["selection"], Value::Null);
        assert_eq!(package_view(&state, PERFILES_ID, PERFILES_SCREEN), perfiles);

        let edited = state
            .screen_edit(&main_caller(), PERFILES_ID, PERFILES_SCREEN, 2, "r1", perfiles_record("Eva", "oscuro"))
            .unwrap();
        assert_eq!(write_json(&edited), json!({"id": "r1", "revision": 3}));
        let perfiles = package_view(&state, PERFILES_ID, PERFILES_SCREEN);
        assert_eq!(
            perfiles["records"],
            json!([
                {"id": "r1", "values": perfiles_record("Eva", "oscuro")},
                {"id": "r2", "values": perfiles_record("Luis", "oscuro")},
            ])
        );
        assert_eq!(perfiles["revision"], 3);
        assert_eq!(perfiles["selection"], Value::Null);
        assert_eq!(package_view(&state, RUTINAS_ID, RUTINAS_SCREEN), rutinas);

        let rutinas_records = rutinas["records"].clone();
        let selected = state
            .screen_select(&main_caller(), RUTINAS_ID, RUTINAS_SCREEN, 2, "r1")
            .unwrap();
        assert_eq!(write_json(&selected), json!({"id": "r1", "revision": 3}));
        let rutinas = package_view(&state, RUTINAS_ID, RUTINAS_SCREEN);
        assert_eq!(rutinas["selection"], "r1");
        assert_eq!(rutinas["revision"], 3);
        assert_eq!(rutinas["records"], rutinas_records);
        assert_eq!(package_view(&state, PERFILES_ID, PERFILES_SCREEN), perfiles);

        let perfiles_records = perfiles["records"].clone();
        let selected = state
            .screen_select(&main_caller(), PERFILES_ID, PERFILES_SCREEN, 3, "r1")
            .unwrap();
        assert_eq!(write_json(&selected), json!({"id": "r1", "revision": 4}));
        let perfiles = package_view(&state, PERFILES_ID, PERFILES_SCREEN);
        assert_eq!(perfiles["selection"], "r1");
        assert_eq!(perfiles["revision"], 4);
        assert_eq!(perfiles["records"], perfiles_records);
        assert_eq!(package_view(&state, RUTINAS_ID, RUTINAS_SCREEN), rutinas);

        let deleted = state
            .screen_delete(&main_caller(), PERFILES_ID, PERFILES_SCREEN, 4, "r1")
            .unwrap();
        assert_eq!(write_json(&deleted), json!({"id": "r1", "revision": 5}));
        let perfiles = package_view(&state, PERFILES_ID, PERFILES_SCREEN);
        assert_eq!(
            perfiles["records"],
            json!([{"id": "r2", "values": perfiles_record("Luis", "oscuro")}])
        );
        assert_eq!(perfiles["selection"], Value::Null);
        assert_eq!(perfiles["revision"], 5);
        assert_eq!(package_view(&state, RUTINAS_ID, RUTINAS_SCREEN), rutinas);

        assert_eq!(
            state
                .screen_delete(&main_caller(), RUTINAS_ID, RUTINAS_SCREEN, 3, "r1")
                .err(),
            Some("E_ACTION_UNDECLARED")
        );
        assert_eq!(package_view(&state, RUTINAS_ID, RUTINAS_SCREEN), rutinas);
        assert_eq!(package_view(&state, PERFILES_ID, PERFILES_SCREEN), perfiles);
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, revision);
    }

    #[test]
    fn two_screen_packages_keep_records_and_schemas_isolated() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let (state, revision) = start_two_screen_packages(directory.path(), &root);
        let created = state
            .screen_create(&main_caller(), PERFILES_ID, PERFILES_SCREEN, 0, perfiles_record("Ana", "claro"))
            .unwrap();
        state
            .screen_select(&main_caller(), PERFILES_ID, PERFILES_SCREEN, created.revision, &created.id)
            .unwrap();
        let created = state
            .screen_create(&main_caller(), RUTINAS_ID, RUTINAS_SCREEN, 0, rutinas_record("Fuerza", 45))
            .unwrap();
        state
            .screen_select(&main_caller(), RUTINAS_ID, RUTINAS_SCREEN, created.revision, &created.id)
            .unwrap();
        let perfiles = package_view(&state, PERFILES_ID, PERFILES_SCREEN);
        let rutinas = package_view(&state, RUTINAS_ID, RUTINAS_SCREEN);
        assert_eq!(perfiles["revision"], 2);
        assert_eq!(perfiles["selection"], "r1");
        assert_eq!(rutinas["revision"], 2);
        assert_eq!(rutinas["selection"], "r1");

        for (id, screen_id) in [
            (PERFILES_ID, RUTINAS_SCREEN),
            (RUTINAS_ID, PERFILES_SCREEN),
        ] {
            assert_eq!(
                state.screen_load(&main_caller(), id, Some(screen_id)).err(),
                Some("E_NOT_FOUND")
            );
        }
        for (id, screen_id, values) in [
            (PERFILES_ID, RUTINAS_SCREEN, perfiles_record("Ana", "claro")),
            (RUTINAS_ID, PERFILES_SCREEN, rutinas_record("Fuerza", 45)),
        ] {
            let edit_values = values.clone();
            for result in [
                state.screen_create(&main_caller(), id, screen_id, 2, values),
                state.screen_edit(&main_caller(), id, screen_id, 2, "r1", edit_values),
                state.screen_delete(&main_caller(), id, screen_id, 2, "r1"),
                state.screen_select(&main_caller(), id, screen_id, 2, "r1"),
            ] {
                assert_eq!(result.err(), Some("E_NOT_FOUND"));
            }
        }

        for (id, screen_id, foreign, missing_required, bad_value) in [
            (
                PERFILES_ID,
                PERFILES_SCREEN,
                rutinas_record("Fuerza", 45),
                fields(json!({"nombre": "Ana", "nivel": 2, "tema": "claro"})),
                fields(json!({"nombre": "Ana", "nivel": 9, "tema": "claro", "destacado": true})),
            ),
            (
                RUTINAS_ID,
                RUTINAS_SCREEN,
                perfiles_record("Ana", "claro"),
                fields(json!({"titulo": "Fuerza", "duracion": 45, "categoria": "fuerza", "completada": false})),
                fields(json!({"titulo": "Fuerza", "duracion": 1, "descripcion": "series", "categoria": "fuerza", "completada": false})),
            ),
        ] {
            let edit_values = foreign.clone();
            for (result, code) in [
                (
                    state.screen_create(&main_caller(), id, screen_id, 2, foreign),
                    "E_RECORD_FIELD",
                ),
                (
                    state.screen_edit(&main_caller(), id, screen_id, 2, "r1", edit_values),
                    "E_RECORD_FIELD",
                ),
                (
                    state.screen_create(&main_caller(), id, screen_id, 2, missing_required),
                    "E_RECORD_REQUIRED",
                ),
                (
                    state.screen_create(&main_caller(), id, screen_id, 2, bad_value),
                    "E_RECORD_VALUE",
                ),
            ] {
                assert_eq!(result.err(), Some(code));
            }
        }

        assert_eq!(package_view(&state, PERFILES_ID, PERFILES_SCREEN), perfiles);
        assert_eq!(package_view(&state, RUTINAS_ID, RUTINAS_SCREEN), rutinas);
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, revision);
    }

    // T5B_BEGIN
    const COMPANION_ID: &str = "fixture.companion";
    const COMPANION_OTHER: &str = "fixture.other";
    fn companion_manifest(id: &str) -> Vec<u8> {
        let fields = r#"[{"id":"name","label":"Name","type":"string","maxLength":32,"default":""},{"id":"personality","label":"Personality","type":"text","maxLength":8192,"default":""},{"id":"avatar","label":"Avatar","type":"string","maxLength":64,"default":""},{"id":"idle","label":"Idle","type":"id-set","maxItems":4,"maxItemLength":16,"default":[]},{"id":"ready","label":"Ready","required":true,"type":"boolean","default":false}]"#;
        let doc: Value = serde_json::from_str(&format!(r#"{{"schemaVersion":4,"kind":"screens","id":"{id}","version":"1.0.0","hostApi":{{"min":"1.0.0","max":"1.0.0"}},"capabilities":["ui.screens","companion.profile"],"settings":{{}},"companion":{{"name":"name","personality":"personality","avatar":"avatar","animations.idle":"idle"}},"screen":{{"id":"list","title":"Fixture","titleField":"name","maxRecords":8,"fields":{fields},"actions":["create","edit","delete","select"]}}}}"#)).unwrap();
        serde_json::to_vec(&doc).unwrap()
    }
    fn companion_values(overrides: Value) -> Values {
        let mut map = json!({"name":"Aki","personality":"Calm","avatar":"default-vita","idle":["idle-1"],"ready":true}).as_object().unwrap().clone();
        for (key, value) in overrides.as_object().unwrap() { if value.is_null() { map.remove(key); } else { map.insert(key.clone(), value.clone()); } }
        map
    }
    fn install_companion(state: &ModHostState, dir: &Path, id: &str, revision: u64) -> u64 {
        let bytes = companion_manifest(id); let path = input(dir, &format!("{id}.json"), &bytes);
        let installed = install_fixture(state, &path, &bytes, revision);
        state.activate(&main_caller(), id, installed).unwrap().revision
    }
    fn companion_state(root: &Path, dir: &Path) -> (Arc<ModHostState>, Arc<RecordingSink>, u64) {
        let (state, sink) = start(root); install_companion(&state, dir, COMPANION_ID, 0);
        let made = state.screen_create(&main_caller(), COMPANION_ID, "list", 0, companion_values(json!({}))).unwrap();
        let selected = state.screen_select(&main_caller(), COMPANION_ID, "list", made.revision, &made.id).unwrap();
        (state, sink, selected.revision)
    }
    fn companion_snapshot_bytes(root: &Path) -> Option<Vec<u8>> { fs::read(root.join("companion/snapshot.json")).ok() }
    fn companion_snapshot_revision(bytes: &[u8]) -> u64 { serde_json::from_slice::<Value>(bytes).unwrap()["appliedRevision"].as_u64().unwrap() }
    fn start_turn(state: &ModHostState, window: TurnWindow) -> TurnToken {
        state.inner.lock().unwrap().host.as_mut().unwrap().start_turn(window).unwrap()
    }
    fn end_turn(state: &ModHostState, window: TurnWindow, token: TurnToken) -> Result<TurnEndOutcome, &'static str> {
        state.inner.lock().unwrap().host.as_mut().unwrap().end_turn(window, token)
    }
    fn pending_choice(state: &ModHostState) -> Option<PendingCompanionChoice> {
        state.inner.lock().unwrap().host.as_ref().unwrap().pending_companion_choice().cloned()
    }
    fn ready_document(state: &ModHostState, label: &str) -> DocumentReady {
        let ticket = state.companion_document_started(label).unwrap();
        state.companion_document_finished(label, &trusted_url(), ticket).unwrap()
    }
    const OTHER_TURN_TOKEN: &str = "18446744073709551615";
    fn challenge_document(state: &ModHostState, caller: &Caller, now: Instant) -> DocumentChallenge {
        state.companion_document_challenge(caller, now).unwrap()
    }
    fn confirmed_document(state: &ModHostState, caller: &Caller, now: Instant) -> DocumentReady {
        let challenge = challenge_document(state, caller, now);
        state.companion_document_confirm(caller, &challenge.proof, now).unwrap()
    }
    fn boundary_request(state: &ModHostState, caller: Caller, request: CompanionTurnBoundaryRequest, now: Instant) -> Result<CompanionTurnBoundaryResponse, &'static str> {
        dispatch_companion_turn_boundary_with_clock(state, caller, request, || now)
    }
    fn boundary_proof(state: &ModHostState, caller: Caller, now: Instant) -> String {
        let response = boundary_request(state, caller, CompanionTurnBoundaryRequest::Challenge, now).unwrap();
        serde_json::to_value(response).unwrap()["proof"].as_str().unwrap().to_owned()
    }
    fn boundary_confirm(state: &ModHostState, caller: Caller, proof: &str, now: Instant) -> String {
        let request = CompanionTurnBoundaryRequest::Confirm { proof: proof.to_owned() };
        serde_json::to_value(boundary_request(state, caller, request, now).unwrap()).unwrap()["credential"].as_str().unwrap().to_owned()
    }
    fn boundary_token(state: &ModHostState, caller: Caller, credential: &str, now: Instant) -> String {
        let request = CompanionTurnBoundaryRequest::Start { credential: credential.to_owned() };
        serde_json::to_value(boundary_request(state, caller, request, now).unwrap()).unwrap()["token"].as_str().unwrap().to_owned()
    }

    #[test]
    fn companion_commands_require_main_before_any_read_or_change() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, sink, revision) = companion_state(&root, dir.path());
        let doc = root.join("data").join(COMPANION_ID).join("screens/list.json"); let doc_before = fs::read(&doc).unwrap();
        fs::write(root.join("packages").join(COMPANION_ID).join("1.0.0/mod.json"), b"damaged").unwrap();
        let registry_before = state.snapshot(&main_caller()).unwrap(); sink.clear();
        for label in ["overlay", "popup"] {
            assert_eq!(state.companion_apply(&caller(label), COMPANION_ID, "list", revision, "r1", false, None, None).err(), Some("E_UNAUTHORIZED"));
            assert_eq!(state.companion_apply(&caller(label), COMPANION_ID, "list", revision, "r1", true, None, None).err(), Some("E_UNAUTHORIZED"));
            assert_eq!(state.companion_clear(&caller(label)).err(), Some("E_UNAUTHORIZED"));
        }
        let external = Url::parse("https://example.invalid/app").unwrap();
        assert_eq!(Caller::from_parts("main", &external, &policy()).err(), Some("E_UNAUTHORIZED"));
        assert_eq!(companion_snapshot_bytes(&root), None);
        assert_eq!(fs::read(&doc).unwrap(), doc_before);
        assert_eq!(state.snapshot(&main_caller()).unwrap(), registry_before);
        assert!(sink.revisions().is_empty() && sink.phases().is_empty() && sink.intents().is_empty());
    }

    #[test]
    fn companion_commands_propagate_errors_take_over_atomically_and_publish_nothing() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, sink, id_rev) = companion_state(&root, dir.path());
        let registry_rev = state.snapshot(&main_caller()).unwrap().revision;
        install_companion(&state, dir.path(), COMPANION_OTHER, registry_rev);
        let made = state.screen_create(&main_caller(), COMPANION_OTHER, "list", 0, companion_values(json!({}))).unwrap();
        let mut other_rev = state.screen_select(&main_caller(), COMPANION_OTHER, "list", made.revision, &made.id).unwrap().revision;
        let other_doc = root.join("data").join(COMPANION_OTHER).join("screens/list.json"); let other_before = fs::read(&other_doc).unwrap();
        let settings = root.join("data").join(COMPANION_ID).join("settings.json"); let settings_before = fs::read(&settings).ok();
        let registry_before = state.snapshot(&main_caller()).unwrap(); sink.clear();
        for (result, code) in [
            (state.companion_apply(&main_caller(), COMPANION_ID, "other", id_rev, "r1", false, None, None), "E_NOT_FOUND"),
            (state.companion_apply(&main_caller(), COMPANION_ID, "list", id_rev - 1, "r1", false, None, None), "E_REVISION"),
            (state.companion_apply(&main_caller(), COMPANION_ID, "list", id_rev, "ghost", false, None, None), "E_RECORD_MISSING"),
        ] { assert_eq!(result.err(), Some(code)); }
        let made2 = state.screen_create(&main_caller(), COMPANION_ID, "list", id_rev, companion_values(json!({}))).unwrap();
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", made2.revision, &made2.id, false, None, None).err(), Some("E_RECORD_SELECTION"));
        assert_eq!(companion_snapshot_bytes(&root), None);
        assert_eq!(fs::read(&other_doc).unwrap(), other_before);
        assert_eq!(state.snapshot(&main_caller()).unwrap(), registry_before);
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", made2.revision, "r1", false, None, None), Ok(()));
        let snapshot_id = companion_snapshot_bytes(&root).unwrap(); let snapshot_id_revision = companion_snapshot_revision(&snapshot_id);
        assert_eq!(serde_json::from_slice::<Value>(&snapshot_id).unwrap()["owner"]["id"], COMPANION_ID);
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_OTHER, "list", other_rev, "r1", false, None, None).err(), Some("E_CONFLICT"));
        assert_eq!(companion_snapshot_bytes(&root).unwrap(), snapshot_id);
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_OTHER, "list", other_rev - 1, "r1", true, None, None).err(), Some("E_REVISION"));
        assert_eq!(companion_snapshot_bytes(&root).unwrap(), snapshot_id);
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_OTHER, "list", other_rev, "r1", true, Some(COMPANION_ID), Some(snapshot_id_revision)), Ok(()));
        let snapshot_other = companion_snapshot_bytes(&root).unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&snapshot_other).unwrap()["owner"]["id"], COMPANION_OTHER);
        assert_ne!(snapshot_other, snapshot_id);
        let edited = state.screen_edit(&main_caller(), COMPANION_OTHER, "list", other_rev, "r1", companion_values(json!({"name":"Yuki"}))).unwrap();
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_OTHER, "list", edited.revision, "r1", false, None, None), Ok(()));
        other_rev = edited.revision;
        let doc_before_clear = fs::read(&other_doc).unwrap();
        assert_eq!(state.companion_clear(&main_caller()), Ok(()));
        assert_eq!(companion_snapshot_bytes(&root), None);
        assert_eq!(state.companion_clear(&main_caller()), Ok(()));
        assert_eq!(fs::read(&other_doc).unwrap(), doc_before_clear);
        assert_eq!(fs::read(&settings).ok(), settings_before);
        assert_eq!(state.snapshot(&main_caller()).unwrap(), registry_before);
        assert!(sink.revisions().is_empty() && sink.phases().is_empty() && sink.intents().is_empty());
        let _ = other_rev;
    }

    #[test]
    fn companion_commands_refuse_safe_mode_and_screen_operations_never_auto_apply() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, sink, revision) = companion_state(&root, dir.path());
        sink.clear();
        assert_eq!(companion_snapshot_bytes(&root), None);
        assert!(state.screen_load(&main_caller(), COMPANION_ID, Some("list")).is_ok());
        let made = state.screen_create(&main_caller(), COMPANION_ID, "list", revision, companion_values(json!({}))).unwrap();
        let edited = state.screen_edit(&main_caller(), COMPANION_ID, "list", made.revision, "r1", companion_values(json!({"name":"New"}))).unwrap();
        let selected = state.screen_select(&main_caller(), COMPANION_ID, "list", edited.revision, "r1").unwrap();
        assert_eq!(companion_snapshot_bytes(&root), None);
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", selected.revision, "r1", false, None, None), Ok(()));
        let snapshot_before = companion_snapshot_bytes(&root).unwrap();
        let deleted = state.screen_delete(&main_caller(), COMPANION_ID, "list", selected.revision, &made.id).unwrap();
        assert!(state.screen_load(&main_caller(), COMPANION_ID, Some("list")).is_ok());
        assert_eq!(companion_snapshot_bytes(&root).unwrap(), snapshot_before);
        assert!(sink.revisions().is_empty() && sink.phases().is_empty() && sink.intents().is_empty());
        drop(state);
        let doc = root.join("data").join(COMPANION_ID).join("screens/list.json"); let doc_before_safe = fs::read(&doc).unwrap();
        let (state, sink_safe) = reopen_at(&root, true);
        let registry_before = state.snapshot(&main_caller()).unwrap();
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", deleted.revision, "r1", false, None, None).err(), Some("E_SAFE_MODE"));
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", deleted.revision, "r1", true, None, None).err(), Some("E_SAFE_MODE"));
        assert_eq!(state.companion_clear(&main_caller()).err(), Some("E_SAFE_MODE"));
        assert_eq!(companion_snapshot_bytes(&root), None);
        assert_eq!(fs::read(&doc).unwrap(), doc_before_safe);
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, registry_before.revision);
        assert!(sink_safe.revisions().is_empty() && sink_safe.phases().is_empty() && sink_safe.intents().is_empty());
    }
    // T5B2_BEGIN
    #[test]
    fn companion_commands_propagate_uncertain_outcome_exactly_without_side_effects() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, sink, revision) = companion_state(&root, dir.path()); sink.clear();
        let registry_before = state.snapshot(&main_caller()).unwrap();
        state.fail_next_companion_write_after_rename();
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", revision, "r1", false, None, None).err(), Some("E_UNCERTAIN"));
        assert_eq!(serde_json::from_slice::<Value>(&companion_snapshot_bytes(&root).unwrap()).unwrap()["owner"]["id"], COMPANION_ID);
        state.fail_next_companion_clear_sync();
        assert_eq!(state.companion_clear(&main_caller()).err(), Some("E_UNCERTAIN"));
        assert_eq!(companion_snapshot_bytes(&root), None);
        assert_eq!(state.snapshot(&main_caller()).unwrap(), registry_before);
        assert!(sink.revisions().is_empty() && sink.phases().is_empty() && sink.intents().is_empty());
    }
    // T5B2_END
    #[test]
    fn companion_takeover_binding_propagates_conflict_without_side_effects() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, sink, id_rev) = companion_state(&root, dir.path());
        let registry_rev = state.snapshot(&main_caller()).unwrap().revision;
        install_companion(&state, dir.path(), COMPANION_OTHER, registry_rev);
        let made = state.screen_create(&main_caller(), COMPANION_OTHER, "list", 0, companion_values(json!({}))).unwrap();
        let other_rev = state.screen_select(&main_caller(), COMPANION_OTHER, "list", made.revision, &made.id).unwrap().revision;
        let other_doc = root.join("data").join(COMPANION_OTHER).join("screens/list.json"); let other_before = fs::read(&other_doc).unwrap();
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", id_rev, "r1", false, None, None), Ok(()));
        let snapshot_id = companion_snapshot_bytes(&root).unwrap(); let snapshot_id_revision = companion_snapshot_revision(&snapshot_id);
        let registry_before = state.snapshot(&main_caller()).unwrap(); sink.clear();
        for (owner, revision) in [(Some(COMPANION_OTHER), Some(snapshot_id_revision)), (Some(COMPANION_ID), Some(0)), (Some(COMPANION_ID), None), (None, None)] {
            assert_eq!(state.companion_apply(&main_caller(), COMPANION_OTHER, "list", other_rev, "r1", true, owner, revision).err(), Some("E_CONFLICT"));
            assert_eq!(companion_snapshot_bytes(&root).unwrap(), snapshot_id);
        }
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_OTHER, "list", other_rev, "r1", true, Some(COMPANION_ID), Some(snapshot_id_revision)), Ok(()));
        let snapshot_other = companion_snapshot_bytes(&root).unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&snapshot_other).unwrap()["owner"]["id"], COMPANION_OTHER);
        assert_eq!(state.companion_clear(&main_caller()), Ok(()));
        for (owner, revision) in [(Some(COMPANION_ID), Some(snapshot_id_revision)), (Some(COMPANION_ID), None), (None, Some(snapshot_id_revision))] {
            assert_eq!(state.companion_apply(&main_caller(), COMPANION_OTHER, "list", other_rev, "r1", true, owner, revision).err(), Some("E_CONFLICT"));
            assert_eq!(companion_snapshot_bytes(&root), None);
        }
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_OTHER, "list", other_rev, "r1", true, None, None), Ok(()));
        assert_eq!(fs::read(&other_doc).unwrap(), other_before);
        assert_eq!(state.snapshot(&main_caller()).unwrap(), registry_before);
        assert!(sink.revisions().is_empty() && sink.phases().is_empty() && sink.intents().is_empty());
    }
    #[test]
    fn companion_non_takeover_binding_args_conflict_without_side_effects() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, sink, revision) = companion_state(&root, dir.path());
        let registry_before = state.snapshot(&main_caller()).unwrap(); let doc = root.join("data").join(COMPANION_ID).join("screens/list.json"); let doc_before = fs::read(&doc).unwrap();
        sink.clear();
        for (owner, applied_revision) in [(Some(COMPANION_ID), None), (None, Some(0)), (Some(COMPANION_ID), Some(0))] {
            assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", revision, "r1", false, owner, applied_revision).err(), Some("E_CONFLICT"));
            assert_eq!(companion_snapshot_bytes(&root), None);
            assert_eq!(fs::read(&doc).unwrap(), doc_before);
            assert_eq!(state.snapshot(&main_caller()).unwrap(), registry_before);
        }
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", revision, "r1", false, None, None), Ok(()));
        assert!(sink.revisions().is_empty() && sink.phases().is_empty() && sink.intents().is_empty());
    }
    #[test]
    fn companion_reapply_after_clear_gets_new_revision_and_stale_takeover_conflicts() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, sink, id_rev) = companion_state(&root, dir.path());
        let registry_rev = state.snapshot(&main_caller()).unwrap().revision;
        install_companion(&state, dir.path(), COMPANION_OTHER, registry_rev);
        let made = state.screen_create(&main_caller(), COMPANION_OTHER, "list", 0, companion_values(json!({}))).unwrap();
        let other_rev = state.screen_select(&main_caller(), COMPANION_OTHER, "list", made.revision, &made.id).unwrap().revision;
        let other_doc = root.join("data").join(COMPANION_OTHER).join("screens/list.json"); let other_before = fs::read(&other_doc).unwrap();
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", id_rev, "r1", false, None, None), Ok(()));
        let first_bytes = companion_snapshot_bytes(&root).unwrap(); let r1 = companion_snapshot_revision(&first_bytes);
        assert_eq!(state.companion_clear(&main_caller()), Ok(()));
        assert_eq!(companion_snapshot_bytes(&root), None);
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", id_rev, "r1", false, None, None), Ok(()));
        let second_bytes = companion_snapshot_bytes(&root).unwrap(); let r2 = companion_snapshot_revision(&second_bytes);
        assert!(r2 > r1);
        let first: Value = serde_json::from_slice(&first_bytes).unwrap();
        let mut second: Value = serde_json::from_slice(&second_bytes).unwrap();
        second["appliedRevision"] = first["appliedRevision"].clone();
        assert_eq!(second, first);
        let registry_before = state.snapshot(&main_caller()).unwrap(); sink.clear();
        let counter_before = fs::read(root.join("companion/revision")).unwrap();
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_OTHER, "list", other_rev, "r1", true, Some(COMPANION_ID), Some(r1)).err(), Some("E_CONFLICT"));
        assert_eq!(companion_snapshot_bytes(&root).unwrap(), second_bytes);
        assert_eq!(fs::read(&other_doc).unwrap(), other_before);
        assert_eq!(state.snapshot(&main_caller()).unwrap(), registry_before);
        assert_eq!(fs::read(root.join("companion/revision")).unwrap(), counter_before);
        assert!(sink.revisions().is_empty() && sink.phases().is_empty() && sink.intents().is_empty());
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_OTHER, "list", other_rev, "r1", true, Some(COMPANION_ID), Some(r2)), Ok(()));
        assert_eq!(serde_json::from_slice::<Value>(&companion_snapshot_bytes(&root).unwrap()).unwrap()["owner"]["id"], COMPANION_OTHER);
        assert!(sink.revisions().is_empty() && sink.phases().is_empty() && sink.intents().is_empty());
    }
    #[test]
    fn companion_pending_choices_serialize_on_the_slot_lock_and_never_publish() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, sink, revision) = companion_state(&root, dir.path()); sink.clear();
        let registry_rev = state.snapshot(&main_caller()).unwrap().revision;
        let turn = start_turn(&state, TurnWindow::Main);
        assert_eq!(state.companion_apply(&caller("overlay"), COMPANION_ID, "list", revision, "r1", false, None, None).err(), Some("E_UNAUTHORIZED"));
        assert_eq!(state.companion_clear(&caller("overlay")).err(), Some("E_UNAUTHORIZED"));
        assert_eq!(pending_choice(&state), None);
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", revision, "r1", false, None, None), Ok(()));
        assert!(matches!(pending_choice(&state), Some(PendingCompanionChoice::Apply(pending)) if pending.snapshot.owner.id == COMPANION_ID));
        assert_eq!(companion_snapshot_bytes(&root), None);
        assert!(!root.join("companion").exists());
        assert_eq!(state.companion_clear(&main_caller()), Ok(()));
        assert_eq!(pending_choice(&state), Some(PendingCompanionChoice::Clear));
        assert_eq!(end_turn(&state, TurnWindow::Main, turn), Ok(TurnEndOutcome::LastActiveEnded));
        assert_eq!(pending_choice(&state), None);
        assert_eq!(companion_snapshot_bytes(&root), None);
        assert!(!root.join("companion").exists());
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, registry_rev);
        assert!(sink.revisions().is_empty() && sink.phases().is_empty() && sink.intents().is_empty());
        drop(state);
        let (state, sink) = reopen_at(&root, false);
        assert_eq!(pending_choice(&state), None);
        assert_eq!(companion_snapshot_bytes(&root), None);
        assert!(sink.revisions().is_empty() && sink.phases().is_empty() && sink.intents().is_empty());
    }
    #[test]
    fn concurrent_active_turn_applies_and_stale_fences_serialize_on_the_slot_lock() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, sink, revision) = companion_state(&root, dir.path()); sink.clear();
        let registry_rev = state.snapshot(&main_caller()).unwrap().revision;
        let _turn = start_turn(&state, TurnWindow::Main);
        let barrier = Arc::new(Barrier::new(5));
        let mut handles = Vec::new();
        for stale in [false, true, false, true] {
            let state = Arc::clone(&state); let barrier = Arc::clone(&barrier);
            handles.push(std::thread::spawn(move || {
                barrier.wait();
                let expected = if stale { revision - 1 } else { revision };
                (stale, state.companion_apply(&main_caller(), COMPANION_ID, "list", expected, "r1", false, None, None))
            }));
        }
        barrier.wait();
        for handle in handles {
            let (stale, result) = handle.join().unwrap();
            assert_eq!(result.err(), if stale { Some("E_REVISION") } else { None });
        }
        assert!(matches!(pending_choice(&state), Some(PendingCompanionChoice::Apply(pending)) if pending.snapshot.owner.id == COMPANION_ID));
        assert_eq!(companion_snapshot_bytes(&root), None);
        assert!(!root.join("companion").exists());
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, registry_rev);
        assert!(sink.revisions().is_empty() && sink.phases().is_empty() && sink.intents().is_empty());
    }
    #[test]
    fn concurrent_last_turn_end_drains_pending_apply_once_on_slot_lock() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, sink, revision) = companion_state(&root, dir.path()); sink.clear();
        let registry_rev = state.snapshot(&main_caller()).unwrap().revision;
        let turn = start_turn(&state, TurnWindow::Main);
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", revision, "r1", false, None, None), Ok(()));
        assert_eq!(companion_snapshot_bytes(&root), None);
        let barrier = Arc::new(Barrier::new(5));
        let mut handles = Vec::new();
        for _ in 0..4 {
            let state = Arc::clone(&state); let barrier = Arc::clone(&barrier);
            handles.push(std::thread::spawn(move || {
                barrier.wait();
                end_turn(&state, TurnWindow::Main, turn)
            }));
        }
        barrier.wait();
        let (mut last, mut noop) = (0, 0);
        for handle in handles {
            match handle.join().unwrap() {
                Ok(TurnEndOutcome::LastActiveEnded) => last += 1,
                Ok(TurnEndOutcome::NoOp) => noop += 1,
                other => panic!("unexpected {other:?}"),
            }
        }
        assert_eq!((last, noop), (1, 3));
        let bytes = companion_snapshot_bytes(&root).unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&bytes).unwrap()["owner"]["id"], COMPANION_ID);
        assert_eq!(companion_snapshot_revision(&bytes), 1);
        assert_eq!(fs::read(root.join("companion/revision")).unwrap(), b"1");
        assert_eq!(pending_choice(&state), None);
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, registry_rev);
        assert!(sink.revisions().is_empty() && sink.phases().is_empty() && sink.intents().is_empty());
    }
    #[test]
    fn companion_document_credentials_fence_boundaries_across_reload_and_windows() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, sink, revision) = companion_state(&root, dir.path()); sink.clear();
        let registry_rev = state.snapshot(&main_caller()).unwrap().revision;
        let main_doc = ready_document(&state, "main"); let overlay_doc = ready_document(&state, "overlay");
        let debug = format!("{main_doc:?}");
        assert!(debug.contains("redacted")); assert!(!debug.contains(&main_doc.credential));
        assert_eq!(main_doc.credential.len(), 32);
        assert!(main_doc.credential.bytes().all(|b| b.is_ascii_hexdigit()));
        assert_ne!(main_doc.credential, overlay_doc.credential);
        let main_token = state.companion_turn_start(&main_caller(), &main_doc.credential).unwrap();
        let overlay_token = state.companion_turn_start(&caller("overlay"), &overlay_doc.credential).unwrap();
        assert_ne!(main_token, overlay_token);
        assert_eq!(state.companion_turn_start(&caller("overlay"), &main_doc.credential), Err("E_UNAUTHORIZED"));
        assert_eq!(state.companion_turn_start(&caller("settings"), &main_doc.credential), Err("E_UNAUTHORIZED"));
        assert_eq!(state.companion_turn_end(&main_caller(), &overlay_doc.credential, &main_token), Err("E_UNAUTHORIZED"));
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", revision, "r1", false, None, None), Ok(()));
        let pending = pending_choice(&state); assert!(matches!(pending, Some(PendingCompanionChoice::Apply(_))));
        let main_ticket = state.companion_document_started("main").unwrap();
        assert_eq!(state.companion_turn_start(&main_caller(), &main_doc.credential), Err("E_UNAUTHORIZED"));
        assert_eq!(state.companion_turn_end(&main_caller(), &main_doc.credential, &main_token), Err("E_UNAUTHORIZED"));
        assert_eq!(pending_choice(&state), pending); assert_eq!(companion_snapshot_bytes(&root), None);
        let main_doc2 = state.companion_document_finished("main", &trusted_url(), main_ticket).unwrap();
        assert_eq!(main_doc2.credential.len(), 32); assert_ne!(main_doc2.credential, main_doc.credential);
        assert!(main_doc2.generation > main_doc.generation);
        assert_eq!(state.companion_turn_start(&main_caller(), &main_doc.credential), Err("E_UNAUTHORIZED"));
        let main_token2 = state.companion_turn_start(&main_caller(), &main_doc2.credential).unwrap();
        assert_ne!(main_token2, main_token);
        assert_eq!(state.companion_turn_end(&main_caller(), &main_doc2.credential, &overlay_token), Ok(()));
        assert_eq!(pending_choice(&state), pending);
        assert_eq!(state.companion_document_failed("main", main_doc.generation), Ok(false));
        assert_eq!(state.companion_turn_end(&main_caller(), &main_doc2.credential, &main_token2), Ok(()));
        assert_eq!(pending_choice(&state), pending);
        assert_eq!(state.companion_turn_end(&caller("overlay"), &overlay_doc.credential, &overlay_token), Ok(()));
        assert_eq!(pending_choice(&state), None);
        let bytes = companion_snapshot_bytes(&root).unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&bytes).unwrap()["owner"]["id"], COMPANION_ID);
        assert_eq!(companion_snapshot_revision(&bytes), 1);
        let main_doc3 = ready_document(&state, "main"); assert_ne!(main_doc3.credential, main_doc2.credential);
        assert_eq!(state.companion_document_failed("main", main_doc3.generation), Ok(true));
        assert_eq!(state.companion_turn_start(&main_caller(), &main_doc3.credential), Err("E_UNAUTHORIZED"));
        let main_doc4 = ready_document(&state, "main"); assert_ne!(main_doc4.credential, main_doc3.credential);
        assert!(state.companion_turn_start(&main_caller(), &main_doc4.credential).is_ok());
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, registry_rev);
        assert!(sink.revisions().is_empty() && sink.phases().is_empty() && sink.intents().is_empty());
    }
    #[test]
    fn companion_document_abandonment_and_shutdown_cancel_pending_without_write() {
        for destroy in [false, true] {
            let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
            let (state, _, revision) = companion_state(&root, dir.path());
            let doc = ready_document(&state, "main");
            assert!(state.companion_turn_start(&main_caller(), &doc.credential).is_ok());
            assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", revision, "r1", false, None, None), Ok(()));
            assert!(matches!(pending_choice(&state), Some(PendingCompanionChoice::Apply(_))));
            if destroy { state.companion_document_destroyed("main"); } else { let _ = state.companion_document_started("main").unwrap(); }
            assert_eq!(pending_choice(&state), None);
            assert_eq!(companion_snapshot_bytes(&root), None); assert!(!root.join("companion").exists());
            assert_eq!(state.companion_turn_start(&main_caller(), &doc.credential), Err("E_UNAUTHORIZED"));
        }
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, _, revision) = companion_state(&root, dir.path());
        let main_doc = ready_document(&state, "main"); let overlay_doc = ready_document(&state, "overlay");
        let main_token = state.companion_turn_start(&main_caller(), &main_doc.credential).unwrap();
        let overlay_token = state.companion_turn_start(&caller("overlay"), &overlay_doc.credential).unwrap();
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", revision, "r1", false, None, None), Ok(()));
        state.companion_document_destroyed("main");
        assert!(matches!(pending_choice(&state), Some(PendingCompanionChoice::Apply(_)))); assert_eq!(companion_snapshot_bytes(&root), None);
        assert_eq!(state.companion_turn_end(&main_caller(), &main_doc.credential, &main_token), Err("E_UNAUTHORIZED"));
        assert!(matches!(pending_choice(&state), Some(PendingCompanionChoice::Apply(_))));
        assert_eq!(state.companion_turn_end(&caller("overlay"), &overlay_doc.credential, &overlay_token), Ok(()));
        assert_eq!(pending_choice(&state), None); assert!(companion_snapshot_bytes(&root).is_some());
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, _, revision) = companion_state(&root, dir.path());
        let doc = ready_document(&state, "main");
        assert!(state.companion_turn_start(&main_caller(), &doc.credential).is_ok());
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", revision, "r1", false, None, None), Ok(()));
        let outstanding = state.companion_document_started("overlay").unwrap();
        state.shutdown();
        assert_eq!(pending_choice(&state), None);
        assert_eq!(companion_snapshot_bytes(&root), None); assert!(!root.join("companion").exists());
        assert_eq!(state.companion_turn_start(&main_caller(), &doc.credential), Err("E_UNAUTHORIZED"));
        assert_eq!(state.companion_document_finished("overlay", &trusted_url(), outstanding), Err("E_UNAUTHORIZED"));
    }
    #[test]
    fn companion_document_finished_rejects_untrusted_and_other_windows() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, sink, _) = companion_state(&root, dir.path()); sink.clear();
        let doc = ready_document(&state, "main");
        let main_ticket = state.companion_document_started("main").unwrap();
        assert_eq!(state.companion_document_finished("settings", &trusted_url(), main_ticket), Err("E_UNAUTHORIZED"));
        let overlay_ticket = state.companion_document_started("overlay").unwrap();
        assert_ne!(main_ticket, overlay_ticket);
        assert_eq!(state.companion_document_finished("main", &trusted_url(), overlay_ticket), Err("E_UNAUTHORIZED"));
        let untrusted = Url::parse("https://example.invalid/app").unwrap();
        assert_eq!(state.companion_document_finished("main", &untrusted, main_ticket), Err("E_UNAUTHORIZED"));
        assert_eq!(state.companion_document_finished("main", &trusted_url(), main_ticket), Err("E_UNAUTHORIZED"));
        assert!(state.companion_document_finished("overlay", &trusted_url(), overlay_ticket).is_ok());
        assert_eq!(state.companion_turn_start(&main_caller(), &doc.credential), Err("E_UNAUTHORIZED"));
        assert_eq!(state.companion_document_started("settings"), Err("E_UNAUTHORIZED"));
        state.companion_document_destroyed("settings");
        assert_eq!(state.companion_document_failed("settings", doc.generation), Err("E_UNAUTHORIZED"));
        let killed = state.companion_document_started("overlay").unwrap();
        state.companion_document_destroyed("overlay");
        assert_eq!(state.companion_document_finished("overlay", &trusted_url(), killed), Err("E_UNAUTHORIZED"));
        let fresh = ready_document(&state, "main");
        assert_ne!(fresh.credential, doc.credential); assert!(fresh.generation > doc.generation);
    }
    #[test]
    fn delayed_first_finish_and_duplicate_completion_are_rejected_without_changes() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, sink, revision) = companion_state(&root, dir.path()); sink.clear();
        let registry_rev = state.snapshot(&main_caller()).unwrap().revision;
        let first = state.companion_document_started("main").unwrap();
        let second = state.companion_document_started("main").unwrap();
        let ready = state.companion_document_finished("main", &trusted_url(), second).unwrap();
        let token = state.companion_turn_start(&main_caller(), &ready.credential).unwrap();
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", revision, "r1", false, None, None), Ok(()));
        let pending = pending_choice(&state); assert!(matches!(pending, Some(PendingCompanionChoice::Apply(_))));
        assert_eq!(state.companion_document_finished("main", &trusted_url(), first), Err("E_UNAUTHORIZED"));
        assert_eq!(state.companion_document_finished("main", &trusted_url(), second), Err("E_UNAUTHORIZED"));
        assert_eq!(pending_choice(&state), pending);
        assert_eq!(companion_snapshot_bytes(&root), None);
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, registry_rev);
        assert_eq!(state.companion_turn_end(&main_caller(), &ready.credential, &token), Ok(()));
        assert_eq!(pending_choice(&state), None);
        let bytes = companion_snapshot_bytes(&root).unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&bytes).unwrap()["owner"]["id"], COMPANION_ID);
        assert_eq!(companion_snapshot_revision(&bytes), 1);
        assert_eq!(fs::read(root.join("companion/revision")).unwrap(), b"1");
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, registry_rev);
        assert!(sink.revisions().is_empty() && sink.phases().is_empty() && sink.intents().is_empty());
    }
    #[test]
    fn concurrent_authenticated_window_ends_commit_pending_once_under_slot_lock() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, sink, revision) = companion_state(&root, dir.path()); sink.clear();
        let registry_rev = state.snapshot(&main_caller()).unwrap().revision;
        let main_doc = ready_document(&state, "main"); let overlay_doc = ready_document(&state, "overlay");
        let main_token = state.companion_turn_start(&main_caller(), &main_doc.credential).unwrap();
        let overlay_token = state.companion_turn_start(&caller("overlay"), &overlay_doc.credential).unwrap();
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", revision, "r1", false, None, None), Ok(()));
        let barrier = Arc::new(Barrier::new(3));
        let mut handles = Vec::new();
        for (window_caller, credential, token) in [(main_caller(), main_doc.credential.clone(), main_token.clone()), (caller("overlay"), overlay_doc.credential.clone(), overlay_token.clone())] {
            let state = Arc::clone(&state); let barrier = Arc::clone(&barrier);
            handles.push(std::thread::spawn(move || {
                barrier.wait();
                state.companion_turn_end(&window_caller, &credential, &token)
            }));
        }
        barrier.wait();
        for handle in handles { assert_eq!(handle.join().unwrap(), Ok(())); }
        let bytes = companion_snapshot_bytes(&root).unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&bytes).unwrap()["owner"]["id"], COMPANION_ID);
        assert_eq!(companion_snapshot_revision(&bytes), 1);
        assert_eq!(fs::read(root.join("companion/revision")).unwrap(), b"1");
        assert_eq!(pending_choice(&state), None);
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, registry_rev);
        assert!(sink.revisions().is_empty() && sink.phases().is_empty() && sink.intents().is_empty());
        assert_eq!(state.companion_turn_end(&main_caller(), &main_doc.credential, &main_token), Ok(()));
        assert_eq!(state.companion_turn_end(&caller("overlay"), &overlay_doc.credential, &overlay_token), Ok(()));
        assert_eq!(companion_snapshot_bytes(&root).unwrap(), bytes);
        assert_eq!(fs::read(root.join("companion/revision")).unwrap(), b"1");
    }
    #[test]
    fn document_handshake_rejects_missing_wrong_window_replayed_and_expired_guesses_without_changes() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, sink, revision) = companion_state(&root, dir.path()); sink.clear();
        let registry_rev = state.snapshot(&main_caller()).unwrap().revision; let now = Instant::now();
        let bad = "0".repeat(32);
        assert_eq!(state.companion_document_confirm(&main_caller(), &bad, now), Err("E_UNAUTHORIZED"));
        assert_eq!(state.companion_document_confirm(&caller("settings"), &bad, now), Err("E_UNAUTHORIZED"));
        assert_eq!(state.companion_turn_start(&main_caller(), &bad), Err("E_UNAUTHORIZED"));
        let doc = confirmed_document(&state, &main_caller(), now);
        let token = state.companion_turn_start(&main_caller(), &doc.credential).unwrap();
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", revision, "r1", false, None, None), Ok(()));
        let pending = pending_choice(&state); assert!(matches!(pending, Some(PendingCompanionChoice::Apply(_))));
        let guess = challenge_document(&state, &main_caller(), now);
        assert_eq!(state.companion_document_confirm(&caller("overlay"), &guess.proof, now), Err("E_UNAUTHORIZED"));
        assert_eq!(pending_choice(&state), pending); assert_eq!(companion_snapshot_bytes(&root), None);
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, registry_rev);
        assert_eq!(state.companion_turn_end(&main_caller(), &doc.credential, OTHER_TURN_TOKEN), Ok(()));
        let next = state.companion_document_confirm(&main_caller(), &guess.proof, now).unwrap();
        assert_eq!(state.companion_turn_start(&main_caller(), &doc.credential), Err("E_UNAUTHORIZED"));
        assert_eq!(state.companion_turn_end(&main_caller(), &doc.credential, &token), Err("E_UNAUTHORIZED"));
        assert_eq!(pending_choice(&state), None); assert_eq!(companion_snapshot_bytes(&root), None); assert!(!root.join("companion").exists());
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, registry_rev);
        assert!(sink.revisions().is_empty() && sink.phases().is_empty() && sink.intents().is_empty());
        let _ = state.companion_turn_start(&main_caller(), &next.credential).unwrap();
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", revision, "r1", false, None, None), Ok(()));
        let pending2 = pending_choice(&state); assert!(matches!(pending2, Some(PendingCompanionChoice::Apply(_))));
        assert_eq!(state.companion_document_confirm(&main_caller(), &guess.proof, now), Err("E_UNAUTHORIZED"));
        let expired = challenge_document(&state, &main_caller(), now);
        assert_eq!(state.companion_document_confirm(&main_caller(), &expired.proof, now + Duration::from_secs(10)), Err("E_UNAUTHORIZED"));
        assert_eq!(pending_choice(&state), pending2); assert_eq!(companion_snapshot_bytes(&root), None);
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, registry_rev);
        assert_eq!(state.companion_turn_end(&main_caller(), &next.credential, OTHER_TURN_TOKEN), Ok(()));
        assert_eq!(state.companion_turn_end(&caller("overlay"), &doc.credential, OTHER_TURN_TOKEN), Err("E_UNAUTHORIZED"));
    }
    #[test]
    fn document_challenge_cap_ttl_and_newer_preserved_order_stay_bounded() {
        let now = Instant::now(); let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, sink, _) = companion_state(&root, dir.path()); sink.clear();
        let issued: Vec<_> = (0..4).map(|_| challenge_document(&state, &main_caller(), now)).collect();
        for (index, item) in issued.iter().enumerate() {
            assert_eq!(item.sequence, (index + 1).to_string());
            assert_eq!(item.proof.len(), 32); assert!(item.proof.bytes().all(|byte| byte.is_ascii_hexdigit()));
        }
        assert_ne!(issued[0].proof, issued[1].proof);
        let debug = format!("{:?}", issued[0]); assert!(debug.contains("redacted") && !debug.contains(&issued[0].proof));
        assert_eq!(state.companion_document_challenge(&main_caller(), now), Err("E_UNAUTHORIZED"));
        let first = state.companion_document_confirm(&main_caller(), &issued[0].proof, now).unwrap();
        let first_token = state.companion_turn_start(&main_caller(), &first.credential).unwrap();
        assert_eq!(state.companion_document_confirm(&main_caller(), &issued[0].proof, now), Err("E_UNAUTHORIZED"));
        let second = state.companion_document_confirm(&main_caller(), &issued[1].proof, now).unwrap();
        assert_eq!(state.companion_turn_end(&main_caller(), &first.credential, &first_token), Err("E_UNAUTHORIZED"));
        assert!(state.companion_turn_start(&main_caller(), &second.credential).is_ok());
        assert_eq!(state.companion_document_confirm(&main_caller(), &issued[1].proof, now), Err("E_UNAUTHORIZED"));
        assert_eq!(state.companion_document_confirm(&main_caller(), &issued[0].proof, now), Err("E_UNAUTHORIZED"));
        let _newer: Vec<_> = (0..2).map(|_| challenge_document(&state, &main_caller(), now)).collect();
        assert_eq!(state.companion_document_challenge(&main_caller(), now), Err("E_UNAUTHORIZED"));
        let later = now + Duration::from_secs(10);
        let fresh = challenge_document(&state, &main_caller(), later);
        assert_eq!(fresh.sequence, "7");
        assert_eq!(state.companion_document_confirm(&main_caller(), &issued[2].proof, later), Err("E_UNAUTHORIZED"));
        assert!(state.companion_document_confirm(&main_caller(), &fresh.proof, later).is_ok());
        let dir2 = tempfile::tempdir().unwrap(); let root2 = dir2.path().join("host");
        let (state2, sink2, _) = companion_state(&root2, dir2.path()); sink2.clear();
        let boundary = challenge_document(&state2, &main_caller(), now);
        assert_eq!(state2.companion_document_confirm(&main_caller(), &boundary.proof, now + Duration::from_secs(10)), Err("E_UNAUTHORIZED"));
        assert!(state2.companion_document_confirm(&main_caller(), &boundary.proof, now + Duration::from_secs(10) - Duration::from_nanos(1)).is_ok());
        assert_eq!(state2.companion_turn_start(&main_caller(), &boundary.proof), Err("E_UNAUTHORIZED"));
        assert_eq!(companion_snapshot_bytes(&root2), None);
    }
    #[test]
    fn document_confirm_rotates_only_caller_window_and_cancels_pending_only_when_idle() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, sink, revision) = companion_state(&root, dir.path()); sink.clear();
        let now = Instant::now(); let registry_rev = state.snapshot(&main_caller()).unwrap().revision;
        let overlay_doc = confirmed_document(&state, &caller("overlay"), now);
        let overlay_token = state.companion_turn_start(&caller("overlay"), &overlay_doc.credential).unwrap();
        let main_doc = confirmed_document(&state, &main_caller(), now);
        let main_token = state.companion_turn_start(&main_caller(), &main_doc.credential).unwrap();
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", revision, "r1", false, None, None), Ok(()));
        let pending = pending_choice(&state); assert!(matches!(pending, Some(PendingCompanionChoice::Apply(_))));
        for denied in [
            state.companion_apply(&caller("overlay"), COMPANION_ID, "list", revision, "r1", false, None, None),
            state.companion_apply(&caller("overlay"), COMPANION_ID, "list", revision, "r1", true, None, None),
            state.companion_clear(&caller("overlay")),
        ] { assert_eq!(denied.err(), Some("E_UNAUTHORIZED")); }
        assert_eq!(state.companion_document_challenge(&caller("settings"), now), Err("E_UNAUTHORIZED"));
        let next = state.companion_document_confirm(&main_caller(), &challenge_document(&state, &main_caller(), now).proof, now).unwrap();
        assert_eq!(state.companion_turn_start(&main_caller(), &main_doc.credential), Err("E_UNAUTHORIZED"));
        assert_eq!(state.companion_turn_end(&main_caller(), &main_doc.credential, &main_token), Err("E_UNAUTHORIZED"));
        assert_eq!(state.companion_turn_end(&caller("overlay"), &overlay_doc.credential, OTHER_TURN_TOKEN), Ok(()));
        assert_eq!(pending_choice(&state), pending); assert_eq!(companion_snapshot_bytes(&root), None);
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, registry_rev);
        assert_eq!(state.companion_turn_end(&caller("overlay"), &overlay_doc.credential, &overlay_token), Ok(()));
        assert_eq!(pending_choice(&state), None);
        let bytes = companion_snapshot_bytes(&root).unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&bytes).unwrap()["owner"]["id"], COMPANION_ID);
        assert_eq!(companion_snapshot_revision(&bytes), 1);
        assert_eq!(fs::read(root.join("companion/revision")).unwrap(), b"1");
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, registry_rev);
        assert!(sink.revisions().is_empty() && sink.phases().is_empty() && sink.intents().is_empty());
        assert!(state.companion_turn_start(&main_caller(), &next.credential).is_ok());
        let dir2 = tempfile::tempdir().unwrap(); let root2 = dir2.path().join("host");
        let (state2, sink2, revision2) = companion_state(&root2, dir2.path()); sink2.clear();
        let rev2 = state2.snapshot(&main_caller()).unwrap().revision;
        let doc2 = confirmed_document(&state2, &main_caller(), now);
        let _ = state2.companion_turn_start(&main_caller(), &doc2.credential).unwrap();
        assert_eq!(state2.companion_apply(&main_caller(), COMPANION_ID, "list", revision2, "r1", false, None, None), Ok(()));
        assert!(matches!(pending_choice(&state2), Some(PendingCompanionChoice::Apply(_))));
        let next2 = state2.companion_document_confirm(&main_caller(), &challenge_document(&state2, &main_caller(), now).proof, now).unwrap();
        assert_eq!(state2.companion_turn_start(&main_caller(), &doc2.credential), Err("E_UNAUTHORIZED"));
        assert_eq!(pending_choice(&state2), None); assert_eq!(companion_snapshot_bytes(&root2), None); assert!(!root2.join("companion").exists());
        assert_eq!(state2.snapshot(&main_caller()).unwrap().revision, rev2);
        assert!(sink2.revisions().is_empty() && sink2.phases().is_empty() && sink2.intents().is_empty());
        assert!(state2.companion_turn_start(&main_caller(), &next2.credential).is_ok());
    }
    #[test]
    fn late_older_echo_and_late_unconfirmed_challenge_do_not_disturb_active_turn() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, sink, revision) = companion_state(&root, dir.path()); sink.clear();
        let now = Instant::now(); let registry_rev = state.snapshot(&main_caller()).unwrap().revision;
        let older = challenge_document(&state, &main_caller(), now);
        let newer = challenge_document(&state, &main_caller(), now);
        let ready = state.companion_document_confirm(&main_caller(), &newer.proof, now).unwrap();
        let token = state.companion_turn_start(&main_caller(), &ready.credential).unwrap();
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", revision, "r1", false, None, None), Ok(()));
        let pending = pending_choice(&state); assert!(matches!(pending, Some(PendingCompanionChoice::Apply(_))));
        assert_eq!(state.companion_document_confirm(&main_caller(), &older.proof, now), Err("E_UNAUTHORIZED"));
        assert_eq!(state.companion_document_confirm(&main_caller(), &newer.proof, now), Err("E_UNAUTHORIZED"));
        assert_eq!(pending_choice(&state), pending); assert_eq!(companion_snapshot_bytes(&root), None);
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, registry_rev);
        assert_eq!(state.companion_turn_end(&main_caller(), &ready.credential, OTHER_TURN_TOKEN), Ok(()));
        let late = challenge_document(&state, &main_caller(), now);
        assert!(late.sequence.parse::<u64>().unwrap() > newer.sequence.parse::<u64>().unwrap());
        assert_eq!(pending_choice(&state), pending); assert_eq!(companion_snapshot_bytes(&root), None);
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, registry_rev);
        assert_eq!(state.companion_turn_end(&main_caller(), &ready.credential, OTHER_TURN_TOKEN), Ok(()));
        assert!(sink.revisions().is_empty() && sink.phases().is_empty() && sink.intents().is_empty());
        assert_eq!(state.companion_turn_end(&main_caller(), &ready.credential, &token), Ok(()));
        assert_eq!(pending_choice(&state), None);
        let bytes = companion_snapshot_bytes(&root).unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&bytes).unwrap()["owner"]["id"], COMPANION_ID);
        assert_eq!(companion_snapshot_revision(&bytes), 1);
        assert_eq!(fs::read(root.join("companion/revision")).unwrap(), b"1");
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, registry_rev);
        assert!(sink.revisions().is_empty() && sink.phases().is_empty() && sink.intents().is_empty());
        assert_eq!(state.companion_turn_end(&main_caller(), &ready.credential, &token), Ok(()));
        assert_eq!(companion_snapshot_bytes(&root).unwrap(), bytes);
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, registry_rev);
    }
    #[test]
    fn document_destroyed_and_shutdown_clear_outstanding_proofs_and_keep_sequence() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, sink, revision) = companion_state(&root, dir.path()); sink.clear();
        let now = Instant::now(); let registry_rev = state.snapshot(&main_caller()).unwrap().revision;
        let old = confirmed_document(&state, &main_caller(), now);
        let old_token = state.companion_turn_start(&main_caller(), &old.credential).unwrap();
        let destroyed_challenge = challenge_document(&state, &main_caller(), now);
        let destroyed_seq = destroyed_challenge.sequence.parse::<u64>().unwrap();
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", revision, "r1", false, None, None), Ok(()));
        assert!(matches!(pending_choice(&state), Some(PendingCompanionChoice::Apply(_))));
        state.companion_document_destroyed("main");
        assert_eq!(pending_choice(&state), None); assert_eq!(companion_snapshot_bytes(&root), None); assert!(!root.join("companion").exists());
        assert_eq!(state.companion_document_confirm(&main_caller(), &destroyed_challenge.proof, now), Err("E_UNAUTHORIZED"));
        assert_eq!(state.companion_turn_start(&main_caller(), &old.credential), Err("E_UNAUTHORIZED"));
        assert_eq!(state.companion_turn_end(&main_caller(), &old.credential, &old_token), Err("E_UNAUTHORIZED"));
        let fresh_challenge = challenge_document(&state, &main_caller(), now);
        assert!(fresh_challenge.sequence.parse::<u64>().unwrap() > destroyed_seq);
        let fresh = state.companion_document_confirm(&main_caller(), &fresh_challenge.proof, now).unwrap();
        assert!(fresh.generation > old.generation); assert_ne!(fresh.credential, old.credential);
        assert_eq!(state.companion_turn_start(&main_caller(), &old.credential), Err("E_UNAUTHORIZED"));
        let _new_token = state.companion_turn_start(&main_caller(), &fresh.credential).unwrap();
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", revision, "r1", false, None, None), Ok(()));
        let pending = pending_choice(&state); assert!(matches!(pending, Some(PendingCompanionChoice::Apply(_))));
        assert_eq!(state.companion_turn_end(&main_caller(), &fresh.credential, &old_token), Ok(()));
        assert_eq!(pending_choice(&state), pending); assert_eq!(companion_snapshot_bytes(&root), None);
        let shutdown_challenge = challenge_document(&state, &main_caller(), now);
        state.shutdown();
        assert_eq!(state.companion_document_confirm(&main_caller(), &shutdown_challenge.proof, now), Err("E_UNAUTHORIZED"));
        assert_eq!(state.companion_document_challenge(&main_caller(), now), Err("E_UNAUTHORIZED"));
        assert_eq!(state.companion_turn_start(&main_caller(), &fresh.credential), Err("E_UNAUTHORIZED"));
        assert_eq!(pending_choice(&state), None); assert_eq!(companion_snapshot_bytes(&root), None); assert!(!root.join("companion").exists());
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, registry_rev);
        assert!(sink.revisions().is_empty() && sink.phases().is_empty() && sink.intents().is_empty());
    }
    #[test]
    fn concurrent_duplicate_document_confirmation_rotates_once_under_slot_lock() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, sink, revision) = companion_state(&root, dir.path()); sink.clear();
        let now = Instant::now(); let registry_rev = state.snapshot(&main_caller()).unwrap().revision;
        let old = confirmed_document(&state, &main_caller(), now);
        let old_token = state.companion_turn_start(&main_caller(), &old.credential).unwrap();
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", revision, "r1", false, None, None), Ok(()));
        let pending = pending_choice(&state); assert!(matches!(pending, Some(PendingCompanionChoice::Apply(_))));
        let proof = challenge_document(&state, &main_caller(), now).proof;
        let barrier = Arc::new(Barrier::new(3)); let mut handles = Vec::new();
        for _ in 0..2 {
            let state = Arc::clone(&state); let barrier = Arc::clone(&barrier); let proof = proof.clone();
            handles.push(thread::spawn(move || { barrier.wait(); state.companion_document_confirm(&main_caller(), &proof, now) }));
        }
        barrier.wait();
        let (mut winners, mut rejected) = (Vec::new(), 0);
        for handle in handles {
            match handle.join().unwrap() {
                Ok(ready) => winners.push(ready),
                Err("E_UNAUTHORIZED") => rejected += 1,
                Err(error) => panic!("unexpected {error}"),
            }
        }
        assert_eq!((winners.len(), rejected), (1, 1));
        assert!(winners[0].generation > old.generation);
        assert_eq!(state.companion_turn_start(&main_caller(), &old.credential), Err("E_UNAUTHORIZED"));
        assert_eq!(state.companion_turn_end(&main_caller(), &old.credential, &old_token), Err("E_UNAUTHORIZED"));
        assert_eq!(pending_choice(&state), None); assert_eq!(companion_snapshot_bytes(&root), None);
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, registry_rev);
        assert!(state.companion_turn_start(&main_caller(), &winners[0].credential).is_ok());
        assert!(sink.revisions().is_empty() && sink.phases().is_empty() && sink.intents().is_empty());
    }
    #[test]
    fn document_handshake_overflow_failures_leave_owner_intact_and_fail_closed() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, sink, revision) = companion_state(&root, dir.path()); sink.clear();
        let now = Instant::now(); let registry_rev = state.snapshot(&main_caller()).unwrap().revision;
        let old = confirmed_document(&state, &main_caller(), now);
        let _old_token = state.companion_turn_start(&main_caller(), &old.credential).unwrap();
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", revision, "r1", false, None, None), Ok(()));
        let pending = pending_choice(&state); assert!(matches!(pending, Some(PendingCompanionChoice::Apply(_))));
        state.inner.lock().unwrap().host.as_mut().unwrap().force_challenge_sequence(TurnWindow::Main, u64::MAX);
        assert_eq!(state.companion_document_challenge(&main_caller(), now), Err("E_STORAGE"));
        assert_eq!(pending_choice(&state), pending); assert_eq!(companion_snapshot_bytes(&root), None);
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, registry_rev);
        assert_eq!(state.companion_turn_end(&main_caller(), &old.credential, OTHER_TURN_TOKEN), Ok(()));
        let dir2 = tempfile::tempdir().unwrap(); let root2 = dir2.path().join("host");
        let (state2, sink2, revision2) = companion_state(&root2, dir2.path()); sink2.clear();
        let rev2 = state2.snapshot(&main_caller()).unwrap().revision;
        let old2 = confirmed_document(&state2, &main_caller(), now);
        let old_token2 = state2.companion_turn_start(&main_caller(), &old2.credential).unwrap();
        assert_eq!(state2.companion_apply(&main_caller(), COMPANION_ID, "list", revision2, "r1", false, None, None), Ok(()));
        let pending2 = pending_choice(&state2); assert!(matches!(pending2, Some(PendingCompanionChoice::Apply(_))));
        let challenge2 = challenge_document(&state2, &main_caller(), now);
        state2.inner.lock().unwrap().host.as_mut().unwrap().force_next_generation(u64::MAX);
        assert_eq!(state2.companion_document_confirm(&main_caller(), &challenge2.proof, now), Err("E_STORAGE"));
        assert_eq!(pending_choice(&state2), pending2); assert_eq!(companion_snapshot_bytes(&root2), None);
        assert_eq!(state2.snapshot(&main_caller()).unwrap().revision, rev2);
        assert_eq!(state2.companion_turn_end(&main_caller(), &old2.credential, &old_token2), Ok(()));
        let bytes = companion_snapshot_bytes(&root2).unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&bytes).unwrap()["owner"]["id"], COMPANION_ID);
        assert_eq!(companion_snapshot_revision(&bytes), 1);
        assert_eq!(fs::read(root2.join("companion/revision")).unwrap(), b"1");
        assert_eq!(state2.snapshot(&main_caller()).unwrap().revision, rev2);
        assert!(sink2.revisions().is_empty() && sink2.phases().is_empty() && sink2.intents().is_empty());
    }
    #[test]
    fn companion_boundary_request_is_strict_bounded_and_returns_only_wire_fields() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, sink, _) = companion_state(&root, dir.path()); sink.clear();
        let now = Instant::now(); let registry_rev = state.snapshot(&main_caller()).unwrap().revision;
        for bad in [
            json!({"action":"challenge","label":"main"}),
            json!({"action":"challenge","unexpected":null}),
            json!({"action":"confirm","proof":"0".repeat(32),"sequence":"1"}),
            json!({"action":"confirm","proof":"0".repeat(32),"label":"main"}),
            json!({"action":"confirm","proof":"0".repeat(32),"time":1}),
            json!({"action":"start","credential":"0".repeat(32),"url":"tauri://localhost"}),
            json!({"action":"end","credential":"0".repeat(32),"token":"1","window":"main"}),
            json!({"action":"cancel"}),
            json!({"action":"confirm"}),
            json!({"action":"end","credential":"0".repeat(32)}),
        ] { assert!(serde_json::from_value::<CompanionTurnBoundaryRequest>(bad).is_err()); }
        let large = "a".repeat(129);
        for request in [
            CompanionTurnBoundaryRequest::Confirm { proof: "a".repeat(31) },
            CompanionTurnBoundaryRequest::Start { credential: large.clone() },
            CompanionTurnBoundaryRequest::End { credential: large.clone(), token: "1".to_owned() },
            CompanionTurnBoundaryRequest::End { credential: "a".repeat(32), token: "1".repeat(21) },
        ] { assert_eq!(boundary_request(&state, main_caller(), request, now).err(), Some("E_UNAUTHORIZED")); }
        assert_eq!(companion_snapshot_bytes(&root), None);
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, registry_rev);
        assert!(sink.revisions().is_empty() && sink.phases().is_empty() && sink.intents().is_empty());
        let parsed: CompanionTurnBoundaryRequest = serde_json::from_value(json!({"action":"challenge"})).unwrap();
        let value = serde_json::to_value(boundary_request(&state, main_caller(), parsed, now).unwrap()).unwrap();
        assert_eq!(value["action"], "challenge"); assert_eq!(value.as_object().unwrap().len(), 3);
        let proof = value["proof"].as_str().unwrap().to_owned(); assert_eq!(proof.len(), 32); assert!(proof.bytes().all(|byte| byte.is_ascii_hexdigit()));
        let sequence = value["sequence"].as_str().unwrap().to_owned(); let parsed_sequence = sequence.parse::<u64>().unwrap(); assert_eq!(parsed_sequence.to_string(), sequence);
        let parsed: CompanionTurnBoundaryRequest = serde_json::from_value(json!({"action":"confirm","proof":proof})).unwrap();
        let value = serde_json::to_value(boundary_request(&state, main_caller(), parsed, now).unwrap()).unwrap();
        assert_eq!(value["action"], "confirm"); assert_eq!(value.as_object().unwrap().len(), 2);
        let credential = value["credential"].as_str().unwrap().to_owned(); assert_eq!(credential.len(), 32);
        let parsed: CompanionTurnBoundaryRequest = serde_json::from_value(json!({"action":"start","credential":credential})).unwrap();
        let value = serde_json::to_value(boundary_request(&state, main_caller(), parsed, now).unwrap()).unwrap();
        assert_eq!(value["action"], "start"); assert_eq!(value.as_object().unwrap().len(), 2);
        let token = value["token"].as_str().unwrap().to_owned(); let parsed_token = token.parse::<u64>().unwrap(); assert_eq!(parsed_token.to_string(), token);
        let parsed: CompanionTurnBoundaryRequest = serde_json::from_value(json!({"action":"end","credential":credential,"token":token})).unwrap();
        let value = serde_json::to_value(boundary_request(&state, main_caller(), parsed, now).unwrap()).unwrap();
        assert_eq!(value["action"], "end"); assert_eq!(value.as_object().unwrap().len(), 1);
        let parsed: CompanionTurnBoundaryRequest = serde_json::from_value(json!({"action":"end","credential":credential,"token":token})).unwrap();
        assert!(boundary_request(&state, main_caller(), parsed, now).is_ok());
        assert_eq!(companion_snapshot_bytes(&root), None);
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, registry_rev);
        assert!(sink.revisions().is_empty() && sink.phases().is_empty() && sink.intents().is_empty());
    }
    #[test]
    fn companion_boundary_authenticates_windows_and_rejects_stale_duplicate_and_foreign_actions() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, sink, revision) = companion_state(&root, dir.path()); sink.clear();
        let now = Instant::now(); let registry_rev = state.snapshot(&main_caller()).unwrap().revision;
        let other = Caller::from_parts("settings", &trusted_url(), &policy()).unwrap();
        for request in [
            CompanionTurnBoundaryRequest::Challenge,
            CompanionTurnBoundaryRequest::Confirm { proof: "0".repeat(32) },
            CompanionTurnBoundaryRequest::Start { credential: "0".repeat(32) },
            CompanionTurnBoundaryRequest::End { credential: "0".repeat(32), token: "1".to_owned() },
        ] { assert_eq!(boundary_request(&state, other, request, now).err(), Some("E_UNAUTHORIZED")); }
        let external = Url::parse("https://example.invalid/app").unwrap();
        for label in ["main", "overlay"] { assert_eq!(Caller::from_parts(label, &external, &policy()).err(), Some("E_UNAUTHORIZED")); }
        assert_eq!(state.companion_apply(&caller("overlay"), COMPANION_ID, "list", revision, "r1", false, None, None).err(), Some("E_UNAUTHORIZED"));
        assert_eq!(state.companion_clear(&caller("overlay")).err(), Some("E_UNAUTHORIZED"));
        let older = boundary_proof(&state, main_caller(), now); let newer = boundary_proof(&state, main_caller(), now);
        assert_eq!(boundary_request(&state, caller("overlay"), CompanionTurnBoundaryRequest::Confirm { proof: newer.clone() }, now).err(), Some("E_UNAUTHORIZED"));
        let credential = boundary_confirm(&state, main_caller(), &newer, now);
        assert_eq!(boundary_request(&state, main_caller(), CompanionTurnBoundaryRequest::Confirm { proof: older }, now).err(), Some("E_UNAUTHORIZED"));
        assert_eq!(boundary_request(&state, main_caller(), CompanionTurnBoundaryRequest::Confirm { proof: newer }, now).err(), Some("E_UNAUTHORIZED"));
        let token = boundary_token(&state, main_caller(), &credential, now);
        assert_eq!(boundary_request(&state, caller("overlay"), CompanionTurnBoundaryRequest::Start { credential: credential.clone() }, now).err(), Some("E_UNAUTHORIZED"));
        assert_eq!(boundary_request(&state, caller("overlay"), CompanionTurnBoundaryRequest::End { credential: credential.clone(), token: token.clone() }, now).err(), Some("E_UNAUTHORIZED"));
        assert!(boundary_request(&state, main_caller(), CompanionTurnBoundaryRequest::End { credential: credential.clone(), token: token.clone() }, now).is_ok());
        assert!(boundary_request(&state, main_caller(), CompanionTurnBoundaryRequest::End { credential: credential.clone(), token: token.clone() }, now).is_ok());
        assert_eq!(companion_snapshot_bytes(&root), None);
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, registry_rev);
        assert!(sink.revisions().is_empty() && sink.phases().is_empty() && sink.intents().is_empty());
        let overlay_proof = boundary_proof(&state, caller("overlay"), now);
        assert_eq!(boundary_request(&state, main_caller(), CompanionTurnBoundaryRequest::Confirm { proof: overlay_proof.clone() }, now).err(), Some("E_UNAUTHORIZED"));
        let overlay_credential = boundary_confirm(&state, caller("overlay"), &overlay_proof, now);
        let overlay_token = boundary_token(&state, caller("overlay"), &overlay_credential, now);
        assert_eq!(boundary_request(&state, main_caller(), CompanionTurnBoundaryRequest::Start { credential: overlay_credential.clone() }, now).err(), Some("E_UNAUTHORIZED"));
        assert_eq!(boundary_request(&state, main_caller(), CompanionTurnBoundaryRequest::End { credential: overlay_credential.clone(), token: overlay_token.clone() }, now).err(), Some("E_UNAUTHORIZED"));
        assert!(boundary_request(&state, caller("overlay"), CompanionTurnBoundaryRequest::End { credential: overlay_credential, token: overlay_token }, now).is_ok());
        assert_eq!(companion_snapshot_bytes(&root), None);
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, registry_rev);
        assert!(sink.revisions().is_empty() && sink.phases().is_empty() && sink.intents().is_empty());
    }
    #[test]
    fn companion_boundary_destroyed_invalidates_without_write_while_hide_is_no_op() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, sink, revision) = companion_state(&root, dir.path()); sink.clear();
        let now = Instant::now(); let registry_rev = state.snapshot(&main_caller()).unwrap().revision;
        let credential = boundary_confirm(&state, main_caller(), &boundary_proof(&state, main_caller(), now), now);
        let token = boundary_token(&state, main_caller(), &credential, now);
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", revision, "r1", false, None, None), Ok(()));
        let pending = pending_choice(&state); assert!(matches!(pending, Some(PendingCompanionChoice::Apply(_))));
        assert_eq!(state.companion_turn_end(&main_caller(), &credential, OTHER_TURN_TOKEN), Ok(()));
        assert_eq!(pending_choice(&state), pending); assert_eq!(companion_snapshot_bytes(&root), None);
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, registry_rev);
        assert!(sink.revisions().is_empty() && sink.phases().is_empty() && sink.intents().is_empty());
        let outstanding = boundary_proof(&state, main_caller(), now);
        state.companion_document_destroyed("main");
        assert_eq!(pending_choice(&state), None); assert_eq!(companion_snapshot_bytes(&root), None); assert!(!root.join("companion").exists());
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, registry_rev);
        assert!(sink.revisions().is_empty() && sink.phases().is_empty() && sink.intents().is_empty());
        assert_eq!(boundary_request(&state, main_caller(), CompanionTurnBoundaryRequest::Confirm { proof: outstanding }, now).err(), Some("E_UNAUTHORIZED"));
        assert_eq!(boundary_request(&state, main_caller(), CompanionTurnBoundaryRequest::Start { credential: credential.clone() }, now).err(), Some("E_UNAUTHORIZED"));
        assert_eq!(boundary_request(&state, main_caller(), CompanionTurnBoundaryRequest::End { credential: credential.clone(), token }, now).err(), Some("E_UNAUTHORIZED"));
        let fresh = boundary_confirm(&state, main_caller(), &boundary_proof(&state, main_caller(), now), now);
        assert_ne!(fresh, credential);
        assert!(boundary_request(&state, main_caller(), CompanionTurnBoundaryRequest::Start { credential: fresh }, now).is_ok());
        assert_eq!(companion_snapshot_bytes(&root), None);
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, registry_rev);
        assert!(sink.revisions().is_empty() && sink.phases().is_empty() && sink.intents().is_empty());
    }
    #[test]
    fn companion_boundary_confirm_samples_clock_inside_inner_lock_after_waiting() {
        use std::sync::atomic::{AtomicBool, Ordering};
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, sink, revision) = companion_state(&root, dir.path()); sink.clear();
        let now = Instant::now(); let registry_rev = state.snapshot(&main_caller()).unwrap().revision;
        let old = boundary_confirm(&state, main_caller(), &boundary_proof(&state, main_caller(), now), now);
        let _ = boundary_token(&state, main_caller(), &old, now);
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", revision, "r1", false, None, None), Ok(()));
        let pending = pending_choice(&state); assert!(matches!(pending, Some(PendingCompanionChoice::Apply(_))));
        let proof = boundary_proof(&state, main_caller(), now);
        let advanced = Arc::new(AtomicBool::new(false));
        let (entered_tx, entered_rx) = mpsc::channel(); let (sampled_tx, sampled_rx) = mpsc::channel(); let (done_tx, done_rx) = mpsc::channel();
        let worker_state = Arc::clone(&state); let worker_advanced = Arc::clone(&advanced); let worker_proof = proof.clone();
        let guard = state.inner.lock().unwrap();
        let handle = thread::spawn(move || {
            entered_tx.send(()).unwrap();
            let result = dispatch_companion_turn_boundary_with_clock(&worker_state, main_caller(), CompanionTurnBoundaryRequest::Confirm { proof: worker_proof }, || {
                let _ = sampled_tx.send(());
                if worker_advanced.load(Ordering::SeqCst) { now + Duration::from_secs(10) } else { now }
            }).map(|_| ()).map_err(str::to_owned);
            done_tx.send(result).unwrap();
        });
        entered_rx.recv().unwrap();
        thread::sleep(Duration::from_millis(50));
        assert!(sampled_rx.try_recv().is_err());
        advanced.store(true, Ordering::SeqCst);
        drop(guard);
        assert_eq!(done_rx.recv_timeout(Duration::from_secs(5)).unwrap().err(), Some("E_UNAUTHORIZED".to_owned()));
        handle.join().unwrap();
        assert_eq!(pending_choice(&state), pending); assert_eq!(companion_snapshot_bytes(&root), None);
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, registry_rev);
        assert_eq!(state.companion_turn_end(&main_caller(), &old, OTHER_TURN_TOKEN), Ok(()));
        assert!(sink.revisions().is_empty() && sink.phases().is_empty() && sink.intents().is_empty());
        let fresh = boundary_confirm(&state, main_caller(), &proof, now);
        assert_ne!(fresh, old);
        assert_eq!(pending_choice(&state), None); assert_eq!(companion_snapshot_bytes(&root), None); assert!(!root.join("companion").exists());
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, registry_rev);
        assert!(sink.revisions().is_empty() && sink.phases().is_empty() && sink.intents().is_empty());
    }
    #[test]
    fn committed_page_load_retires_prior_document_without_touching_storage_or_overlay_turns() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, sink, revision) = companion_state(&root, dir.path()); sink.clear();
        let registry_before = state.snapshot(&main_caller()).unwrap();
        let record_path = root.join("data").join(COMPANION_ID).join("screens/list.json");
        let record_before = fs::read(&record_path).unwrap();
        let previous_ticket = state.companion_document_started("main").unwrap();
        let main_doc = state.companion_document_finished("main", &trusted_url(), previous_ticket).unwrap();
        let overlay_doc = ready_document(&state, "overlay");
        let main_token = state.companion_turn_start(&main_caller(), &main_doc.credential).unwrap();
        let _overlay_token = state.companion_turn_start(&caller("overlay"), &overlay_doc.credential).unwrap();
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", revision, "r1", false, None, None), Ok(()));
        let pending = pending_choice(&state); assert!(matches!(pending, Some(PendingCompanionChoice::Apply(_))));
        let stale_challenge = challenge_document(&state, &main_caller(), Instant::now());
        assert_eq!(state.companion_document_started("settings"), Err("E_UNAUTHORIZED"));
        assert_eq!(pending_choice(&state), pending);
        // Trusted page-load callback action on a committed navigation retires this window's document.
        let current_ticket = state.companion_document_started("main").unwrap();
        assert_ne!(current_ticket, previous_ticket);
        assert_eq!(state.companion_document_finished("main", &trusted_url(), previous_ticket), Err("E_UNAUTHORIZED"));
        assert_eq!(state.companion_turn_start(&main_caller(), &main_doc.credential), Err("E_UNAUTHORIZED"));
        assert_eq!(state.companion_turn_end(&main_caller(), &main_doc.credential, &main_token), Err("E_UNAUTHORIZED"));
        assert_eq!(state.companion_document_confirm(&main_caller(), &stale_challenge.proof, Instant::now()), Err("E_UNAUTHORIZED"));
        assert_eq!(pending_choice(&state), pending);
        assert_eq!(state.companion_turn_end(&caller("overlay"), &overlay_doc.credential, OTHER_TURN_TOKEN), Ok(()));
        assert_eq!(companion_snapshot_bytes(&root), None);
        assert_eq!(fs::read(&record_path).unwrap(), record_before);
        assert_eq!(state.snapshot(&main_caller()).unwrap(), registry_before);
        assert!(sink.revisions().is_empty() && sink.phases().is_empty() && sink.intents().is_empty());
        let fresh = confirmed_document(&state, &main_caller(), Instant::now());
        assert_ne!(fresh.credential, main_doc.credential);
        assert_eq!(pending_choice(&state), pending);
        assert_eq!(companion_snapshot_bytes(&root), None);
        assert!(sink.revisions().is_empty() && sink.phases().is_empty() && sink.intents().is_empty());
    }
    // T5B_END

    fn companion_view_json(state: &ModHostState, caller: Caller) -> Result<Value, &'static str> {
        state.companion_view(&caller).map(|view| serde_json::to_value(view).unwrap())
    }
    fn json_keys(value: &Value) -> Vec<String> {
        let mut keys: Vec<String> = value.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        keys
    }
    #[test]
    fn companion_view_is_redacted_minimal_and_distinguishes_unset_roles() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, sink, revision) = companion_state(&root, dir.path()); sink.clear();
        assert_eq!(companion_view_json(&state, caller("overlay")).unwrap(), json!({"revision":0,"roles":null,"warnings":[]}));
        assert_eq!(companion_view_json(&state, main_caller()).unwrap(), json!({"revision":0,"roles":null,"warnings":[],"owner":null,"provenance":null,"status":{"applied":false,"pending":null}}));
        for label in ["popup", "settings"] { assert_eq!(companion_view_json(&state, caller(label)).err(), Some("E_UNAUTHORIZED")); }
        let registry = state.snapshot(&main_caller()).unwrap();
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", revision, "r1", false, None, None), Ok(()));
        let roles = json!({"name":"Aki","personality":"Calm","avatar":"default-vita","animations.idle":["idle-1"]});
        let overlay = companion_view_json(&state, caller("overlay")).unwrap();
        assert_eq!(overlay, json!({"revision":1,"roles":roles.clone(),"warnings":[]}));
        let main = companion_view_json(&state, main_caller()).unwrap();
        assert_eq!(main, json!({"revision":1,"roles":roles,"warnings":[],"owner":COMPANION_ID,"provenance":"local","status":{"applied":true,"pending":null}}));
        assert_eq!(json_keys(&overlay), ["revision", "roles", "warnings"]);
        assert_eq!(json_keys(&main), ["owner", "provenance", "revision", "roles", "status", "warnings"]);
        let digest = sha256(&companion_manifest(COMPANION_ID));
        for forbidden in ["digest", digest.as_str(), "capabilities", "source", "record", "screen", "companion.profile", "ui.screens", "/", "ready", "r1"] {
            assert!(!overlay.to_string().contains(forbidden) && !main.to_string().contains(forbidden), "{forbidden}");
        }
        assert_eq!(state.snapshot(&main_caller()).unwrap(), registry);
        assert_eq!(sink.companion_revisions(), [1]);
        let edited = state.screen_edit(&main_caller(), COMPANION_ID, "list", revision, "r1", companion_values(json!({"personality":"","idle":[]}))).unwrap();
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", edited.revision, "r1", false, None, None), Ok(()));
        let unset = companion_view_json(&state, caller("overlay")).unwrap();
        assert_eq!(unset["roles"], json!({"name":"Aki","personality":null,"avatar":"default-vita","animations.idle":[]}));
        assert!(!unset["roles"].as_object().unwrap().contains_key("voice") && !unset["roles"].as_object().unwrap().contains_key("poses"));
        assert_eq!(sink.companion_revisions(), [1, 2]);
    }
    #[test]
    fn companion_view_pending_status_revision_events_and_restore_warnings() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, sink, revision) = companion_state(&root, dir.path()); sink.clear();
        assert_eq!(COMPANION_REVISION_EVENT, "mod-host-companion-revision");
        assert_ne!(COMPANION_REVISION_EVENT, REVISION_EVENT);
        assert_eq!(serde_json::to_value(Invalidation { revision: 7 }).unwrap(), json!({"revision":7}));
        let doc = ready_document(&state, "main");
        let token = state.companion_turn_start(&main_caller(), &doc.credential).unwrap();
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", revision, "r1", false, None, None), Ok(()));
        assert_eq!(companion_view_json(&state, caller("overlay")).unwrap(), json!({"revision":0,"roles":null,"warnings":[]}));
        assert_eq!(companion_view_json(&state, main_caller()).unwrap(), json!({"revision":0,"roles":null,"warnings":[],"owner":null,"provenance":null,"status":{"applied":false,"pending":"apply"}}));
        assert_eq!(companion_snapshot_bytes(&root), None); assert!(sink.companion_revisions().is_empty());
        assert_eq!(state.companion_turn_end(&main_caller(), &doc.credential, &token), Ok(()));
        assert_eq!(sink.companion_revisions(), [1]);
        let applied = companion_view_json(&state, caller("overlay")).unwrap();
        assert_eq!((&applied["revision"], &applied["roles"]["name"]), (&json!(1), &json!("Aki")));
        let doc = ready_document(&state, "main");
        let token = state.companion_turn_start(&main_caller(), &doc.credential).unwrap();
        assert_eq!(state.companion_clear(&main_caller()), Ok(()));
        let clearing = companion_view_json(&state, main_caller()).unwrap();
        assert_eq!(clearing["status"], json!({"applied":true,"pending":"clear"}));
        assert_eq!((&clearing["roles"], &clearing["revision"]), (&applied["roles"], &json!(1)));
        assert_eq!(state.companion_turn_end(&main_caller(), &doc.credential, &token), Ok(()));
        assert_eq!(sink.companion_revisions(), [1, 2]);
        assert_eq!(companion_view_json(&state, main_caller()).unwrap()["status"], json!({"applied":false,"pending":null}));
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", revision, "r1", false, None, None), Ok(()));
        assert_eq!(sink.companion_revisions(), [1, 2, 3]);
        let valid = companion_snapshot_bytes(&root).unwrap();
        let path = root.join("companion/snapshot.json");
        let oversized = vec![b'a'; MAX_BYTES + 1];
        for (bytes, code) in [
            (b"".as_slice(), "E_SNAPSHOT_EMPTY"), (b"{not json".as_slice(), "E_SNAPSHOT_JSON"),
            (b"{\"schema\":1,\"unknown\":true}".as_slice(), "E_SNAPSHOT_UNKNOWN_KEY"),
            (b"{\"schema\":2}".as_slice(), "E_SNAPSHOT_SCHEMA"), (oversized.as_slice(), "E_SNAPSHOT_LIMIT"),
        ] {
            fs::write(&path, bytes).unwrap();
            assert_eq!(companion_view_json(&state, caller("overlay")).unwrap(), json!({"revision":3,"roles":null,"warnings":[code]}));
        }
        fs::remove_file(&path).unwrap(); fs::create_dir(&path).unwrap();
        assert_eq!(companion_view_json(&state, caller("overlay")).unwrap(), json!({"revision":3,"roles":null,"warnings":["E_SNAPSHOT_UNREADABLE"]}));
        fs::remove_dir(&path).unwrap(); fs::write(&path, &valid).unwrap();
        drop(state);
        let (state, sink) = reopen(&root);
        let restored = companion_view_json(&state, caller("overlay")).unwrap();
        assert_eq!(restored, json!({"revision":3,"roles":{"name":"Aki","personality":"Calm","avatar":"default-vita","animations.idle":["idle-1"]},"warnings":[]}));
        assert!(sink.companion_revisions().is_empty());
    }
    #[test]
    fn companion_authorization_and_revision_fences_keep_events_exact() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, sink, revision) = companion_state(&root, dir.path()); sink.clear();
        let registry_rev = state.snapshot(&main_caller()).unwrap().revision;
        assert!(companion_view_json(&state, caller("overlay")).is_ok() && companion_view_json(&state, main_caller()).is_ok());
        for label in ["overlay", "popup", "settings"] {
            assert_eq!(state.companion_apply(&caller(label), COMPANION_ID, "list", revision, "r1", false, None, None).err(), Some("E_UNAUTHORIZED"));
            assert_eq!(state.companion_apply(&caller(label), COMPANION_ID, "list", revision, "r1", true, None, None).err(), Some("E_UNAUTHORIZED"));
            assert_eq!(state.companion_clear(&caller(label)).err(), Some("E_UNAUTHORIZED"));
        }
        assert_eq!(companion_snapshot_bytes(&root), None);
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", revision, "r1", false, None, None), Ok(()));
        let first = companion_view_json(&state, caller("overlay")).unwrap();
        assert_eq!(sink.companion_revisions(), [1]);
        assert_eq!(companion_view_json(&state, caller("overlay")).unwrap(), first);
        assert_eq!(state.companion_apply(&main_caller(), COMPANION_ID, "list", revision - 1, "r1", false, None, None).err(), Some("E_REVISION"));
        assert_eq!(sink.companion_revisions(), [1]);
        let deactivated = state.deactivate(&main_caller(), COMPANION_ID, registry_rev).unwrap();
        assert_eq!((deactivated.revision, sink.revisions()), (registry_rev + 1, vec![deactivated.revision]));
        assert_eq!(sink.companion_revisions(), [1, 2]);
        assert_eq!(companion_view_json(&state, caller("overlay")).unwrap(), json!({"revision":2,"roles":null,"warnings":[]}));
        assert_eq!(state.companion_clear(&main_caller()), Ok(()));
        assert_eq!(sink.companion_revisions(), [1, 2]);
        assert_eq!(state.snapshot(&main_caller()).unwrap().revision, deactivated.revision);
    }

    fn report_host_playback(
        caller: Caller,
        reports: &ConversationReports,
        conversation: &ConversationState,
        state: &ModHostState,
        speaking: bool,
        confirmation_pending: bool,
        generation: Option<u64>,
        instance: Option<&str>,
    ) -> Result<(), &'static str> {
        report_conversation_state_tracked(
            caller,
            reports,
            conversation,
            state,
            ConversationFlags {
                speaking,
                confirmation_pending,
            },
            generation,
            instance.map(str::to_owned),
            Instant::now(),
        )
    }

    #[test]
    fn wake_stop_playback_identity_validation_rejects_missing_and_invalid_values() {
        let valid = PlaybackIdentity::parse(Some(1), Some("mount-a".into())).unwrap();
        assert_eq!((valid.generation, valid.instance.as_str()), (1, "mount-a"));
        assert!(PlaybackIdentity::parse(
            Some(2),
            Some("4f0a8c1e-2f34-4d8a-9b0a-0123456789ab".into())
        )
        .is_some());
        for (generation, instance) in [
            (None, Some("mount-a".to_owned())),
            (Some(1), None),
            (Some(0), Some("mount-a".to_owned())),
            (Some(1), Some(String::new())),
            (Some(1), Some("has space".to_owned())),
            (Some(1), Some("line\nbreak".to_owned())),
            (Some(1), Some("non-ascii-\u{e9}".to_owned())),
            (Some(1), Some("x".repeat(129))),
        ] {
            let label = format!("{generation:?} / {instance:?}");
            assert!(PlaybackIdentity::parse(generation, instance).is_none(), "{label}");
        }
    }

    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    const WAKE_HOST_ID: &str = "modora.wake";

    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    struct WakeHost {
        state: Arc<ModHostState>,
        sink: Arc<RecordingSink>,
        worker: Arc<TestWorker>,
        reports: ConversationReports,
        conversation: ConversationState,
        _temp: tempfile::TempDir,
    }

    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    impl WakeHost {
        fn new(mode: &'static str) -> Self {
            use std::os::unix::fs::PermissionsExt;
            let temp = tempfile::tempdir().unwrap();
            let source = temp.path().join("source");
            fs::create_dir_all(source.join("bin")).unwrap();
            let entry = source.join("bin/worker");
            fs::write(&entry, b"fixture worker").unwrap();
            fs::set_permissions(&entry, fs::Permissions::from_mode(0o700)).unwrap();
            let bytes = serde_json::to_vec(&json!({
                "schemaVersion": 2, "kind": "process", "id": WAKE_HOST_ID,
                "version": "1.0.0", "hostApi": {"min": "1.0.0", "max": "1.0.0"},
                "entry": "bin/worker",
                "platforms": [{"os": "linux", "arch": std::env::consts::ARCH,
                    "digest": sha256(b"fixture worker")}],
                "capabilities": ["audio.frames", "status.publish", "conversation.intent"],
                "settings": {},
            }))
            .unwrap();
            let path = source.join("mod.json");
            fs::write(&path, &bytes).unwrap();
            let (state, sink) = start(&temp.path().join("host"));
            let installed = install_fixture(&state, &path, &bytes, 0);
            state.activate(&main_caller(), WAKE_HOST_ID, installed).unwrap();
            let worker = state.with_process(|runtime| {
                runtime.inject_fixture_for(
                    WAKE_HOST_ID,
                    move |_| mode,
                    &["status.publish", "conversation.intent"],
                )
            });
            let conversation = ConversationState::default();
            let reports = ConversationReports::default();
            attach_reports(&state, &reports);
            attach_conversation(&state, &conversation);
            Self {
                state,
                sink,
                worker,
                reports,
                conversation,
                _temp: temp,
            }
        }

        fn enabled(mode: &'static str) -> Self {
            let host = Self::new(mode);
            host.state.set_wake_barge_in(true);
            host
        }

        fn report(
            &self,
            label: &str,
            speaking: bool,
            confirmation_pending: bool,
            generation: Option<u64>,
            instance: Option<&str>,
        ) {
            report_host_playback(
                caller(label),
                &self.reports,
                &self.conversation,
                &self.state,
                speaking,
                confirmation_pending,
                generation,
                instance,
            )
            .unwrap();
        }

        fn ack(&self, label: &str, token: &str, now: Instant) -> Result<(), &'static str> {
            acknowledge_wake_stop_at(
                &caller(label),
                &self.reports,
                &self.state,
                token,
                now,
            )
        }

        fn ack_now(&self, label: &str, token: &str) -> Result<(), &'static str> {
            self.ack(label, token, Instant::now())
        }

        fn clear(&self, label: &str) {
            clear_conversation_window_at(
                label,
                &self.reports,
                &self.conversation,
                &self.state,
                Instant::now(),
            );
        }

        fn start(&self) {
            self.state.process_start(&main_caller(), WAKE_HOST_ID).unwrap();
        }

        fn stop(&self) {
            self.state.process_stop(&main_caller(), WAKE_HOST_ID).unwrap();
            self.worker.assert_reaped();
        }

        fn has(&self, name: &str) -> bool {
            self.worker.data().join(name).exists()
        }

        fn text(&self, name: &str) -> String {
            fs::read_to_string(self.worker.data().join(name)).unwrap()
        }

        fn until(&self, message: &str, mut ready: impl FnMut(&Self) -> bool) {
            let deadline = Instant::now() + Duration::from_secs(8);
            loop {
                self.state.advance_process(Instant::now());
                if ready(self) {
                    return;
                }
                assert!(Instant::now() < deadline, "{message}");
                std::thread::sleep(Duration::from_millis(10));
            }
        }

        fn quiet(&self, count: usize) {
            for _ in 0..count {
                self.state.advance_process(Instant::now());
                std::thread::sleep(Duration::from_millis(10));
            }
        }

        fn wait_file(&self, name: &str, message: &str) {
            self.until(message, |host| host.has(name));
        }

        fn wait_event(&self) -> (WakeStopTarget, WakeStopEvent) {
            self.until("wake-stop was not routed", |host| {
                !host.sink.wake_stops().is_empty()
            });
            self.sink.wake_stops()[0].clone()
        }
    }

    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn wait_until(state: &ModHostState, message: &str, mut ready: impl FnMut() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(8);
        loop {
            state.advance_process(Instant::now());
            if ready() {
                return;
            }
            assert!(Instant::now() < deadline, "{message}");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn wake_stop_routes_to_the_single_speaking_window_without_focus() {
        for (label, target) in [
            ("main", WakeStopTarget::Main),
            ("overlay", WakeStopTarget::Overlay),
        ] {
            let host = WakeHost::enabled("wake-handoff");
            host.report(label, true, false, Some(1), Some("mount-a"));
            host.start();
            host.wait_event();
            host.quiet(4);
            let stops = host.sink.wake_stops();
            assert_eq!(stops.len(), 1, "{label}");
            let (got_target, event) = stops[0].clone();
            assert_eq!(got_target, target, "{label}");
            assert_eq!(
                serde_json::to_value(&event).unwrap(),
                json!({
                    "token": event.token,
                    "playbackGeneration": 1,
                    "playbackInstance": "mount-a",
                })
            );
            assert!(!event.token.is_empty());
            assert_ne!(event.token, WAKE_HOST_ID);
            assert!(!event.token.contains("mount-a"));
            assert_eq!(host.text("wake-granted"), "1");
            assert_eq!(host.text("wake-emitted"), "1");
            assert!(!host.has("capture-received"));
            host.stop();
        }
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn wake_stop_default_off_and_missing_or_invalid_identity_are_not_eligible() {
        // Default-off gate: ordinary speaking never routes a wake stop.
        let host = WakeHost::new("wake-handoff");
        host.report("main", true, false, Some(1), Some("mount-a"));
        host.start();
        host.quiet(12);
        assert!(host.sink.wake_stops().is_empty());
        assert!(!host.has("wake-granted"));
        assert!(!host.has("capture-received"));
        host.stop();

        for (generation, instance) in [
            (None, None),
            (Some(1), None),
            (None, Some("mount-a")),
            (Some(0), Some("mount-a")),
            (Some(1), Some("")),
            (Some(1), Some("has space")),
            (Some(1), Some("non-ascii-\u{e9}")),
        ] {
            let host = WakeHost::enabled("wake-handoff");
            host.report("main", true, false, generation, instance);
            host.start();
            host.wait_file("wake-emitted", "fixture never emitted its wake");
            host.quiet(6);
            assert!(
                host.sink.wake_stops().is_empty(),
                "{generation:?} / {instance:?}"
            );
            assert!(!host.has("capture-received"));
            assert!(host.sink.intents().is_empty());
            assert_eq!(host.ack_now("main", "wake-stop-1"), Err("E_WAKE_STOP"));
            host.stop();
        }
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn wake_stop_ambiguous_owner_and_pending_confirmation_fail_closed() {
        // Both trusted chat windows reporting playback is ambiguous.
        let host = WakeHost::enabled("wake-handoff");
        host.report("main", true, false, Some(1), Some("main-instance"));
        host.report("overlay", true, false, Some(1), Some("overlay-instance"));
        host.start();
        host.wait_file("wake-emitted", "fixture never emitted its wake");
        host.quiet(6);
        assert!(host.sink.wake_stops().is_empty());
        assert!(!host.has("capture-received"));
        host.stop();

        // Pending confirmation before playback never admits wake-only.
        let host = WakeHost::enabled("wake-handoff");
        host.report("main", true, true, Some(1), Some("mount-a"));
        host.start();
        host.quiet(10);
        assert!(host.sink.wake_stops().is_empty());
        assert!(!host.has("wake-granted"));
        assert!(!host.has("capture-received"));
        host.stop();

        // Confirmation or a conflicting owner invalidates an already routed notice.
        for case in ["confirmation", "conflict"] {
            let host = WakeHost::enabled("wake-handoff");
            host.report("main", true, false, Some(1), Some("mount-a"));
            host.start();
            let (_, event) = host.wait_event();
            if case == "confirmation" {
                host.report("main", true, true, Some(1), Some("mount-a"));
            } else {
                host.report("overlay", true, false, Some(1), Some("overlay-instance"));
            }
            assert_eq!(
                host.ack_now("main", &event.token),
                Err("E_WAKE_STOP"),
                "{case}"
            );
            host.quiet(4);
            assert!(!host.has("capture-received"), "{case}");
            assert!(host.sink.intents().is_empty(), "{case}");
            host.stop();
        }
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn wake_stop_ack_is_window_authenticated_one_shot_and_preserves_speaking() {
        let host = WakeHost::enabled("wake-handoff");
        host.report("main", true, false, Some(1), Some("mount-a"));
        host.start();
        let (_, event) = host.wait_event();
        let token = event.token.clone();
        // A duplicate identical report is idempotent and keeps the pending token.
        host.report("main", true, false, Some(1), Some("mount-a"));
        host.quiet(2);
        assert_eq!(host.sink.wake_stops().len(), 1);
        let now = Instant::now();
        assert_eq!(host.ack("overlay", &token, now), Err("E_UNAUTHORIZED"));
        assert_eq!(host.ack("popup", &token, now), Err("E_UNAUTHORIZED"));
        assert_eq!(host.ack("main", "", now), Err("E_WAKE_STOP"));
        assert_eq!(host.ack("main", "stale-token", now), Err("E_WAKE_STOP"));
        assert!(!host.has("lease-revoked"));
        assert!(!host.has("capture-received"));

        assert_eq!(host.ack("main", &token, now), Ok(()));
        assert_eq!(host.ack("main", &token, now), Err("E_WAKE_STOP"));
        assert_eq!(
            host.conversation.flags(),
            ConversationFlags {
                speaking: true,
                confirmation_pending: false
            },
            "ack must preserve speaking until the trusted stop report"
        );
        host.wait_file("lease-revoked", "TTS revoke never reached the worker");
        host.quiet(6);
        assert_eq!(host.text("wake-granted"), "1");
        assert!(!host.has("capture-received"));
        assert!(host.sink.intents().is_empty());
        assert_eq!(host.conversation.flags().speaking, true);

        host.report("main", false, false, None, None);
        host.wait_file("capture-received", "handoff did not capture the fresh epoch");
        host.until("accepted intent was not published", |host| {
            !host.sink.intents().is_empty()
        });
        host.quiet(4);
        let intents = host.sink.intents();
        assert_eq!(intents.len(), 1);
        assert_eq!(
            (
                intents[0].mod_id.as_str(),
                intents[0].lease,
                intents[0].text.as_str()
            ),
            (WAKE_HOST_ID, 2, "  wake capture  ")
        );
        assert_eq!(host.text("capture-received"), "2");
        assert_eq!(host.text("capture-count"), "1");
        assert_eq!(host.text("wake-granted"), "2");
        assert_eq!(host.text("wake-emitted"), "1");
        assert_eq!(host.sink.wake_stops().len(), 1);
        assert_eq!(host.ack_now("main", &token), Err("E_WAKE_STOP"));
        host.stop();
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn wake_stop_pending_is_invalidated_by_new_generation_expiry_clear_and_worker_loss() {
        let armed = || {
            let host = WakeHost::enabled("wake-handoff");
            host.report("main", true, false, Some(1), Some("mount-a"));
            host.start();
            let (_, event) = host.wait_event();
            (host, event)
        };

        // True -> true playback identity change invalidates the pending notice.
        let (host, event) = armed();
        host.report("main", true, false, Some(2), Some("mount-a"));
        assert_eq!(host.ack_now("main", &event.token), Err("E_WAKE_STOP"));
        host.wait_file(
            "lease-revoked",
            "new playback did not revoke the old wake-only epoch",
        );
        host.report("main", false, false, None, None);
        host.quiet(8);
        assert!(!host.has("capture-received"));
        assert!(host.sink.intents().is_empty());
        host.stop();

        // Stopping the wake worker clears the pending token.
        let (host, event) = armed();
        host.stop();
        assert_eq!(host.ack_now("main", &event.token), Err("E_WAKE_STOP"));
        assert!(!host.has("capture-received"));

        // Registry invalidation (deactivation) also fences and clears the pending token.
        let (host, event) = armed();
        let revision = host.state.snapshot(&main_caller()).unwrap().revision;
        host.state
            .deactivate(&main_caller(), WAKE_HOST_ID, revision)
            .unwrap();
        host.worker.assert_reaped();
        assert_eq!(host.ack_now("main", &event.token), Err("E_WAKE_STOP"));
        assert!(!host.has("capture-received"));

        // Destroying the reporting window clears the pending token.
        let (host, event) = armed();
        host.clear("main");
        assert_eq!(host.ack_now("main", &event.token), Err("E_WAKE_STOP"));
        host.quiet(4);
        assert!(!host.has("capture-received"));
        host.stop();

        // Expiry bounds the one-shot acknowledgment before any T3 handoff.
        let (host, event) = armed();
        let expired = Instant::now()
            + crate::mod_host::process::broker::WAKE_HANDOFF_TIMEOUT
            + Duration::from_secs(1);
        assert_eq!(host.ack("main", &event.token, expired), Err("E_WAKE_STOP"));
        host.quiet(4);
        assert!(!host.has("lease-revoked"));
        assert!(!host.has("capture-received"));
        host.stop();
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn wake_stop_handoff_is_invalidated_by_new_playback_conflict_and_clear() {
        let armed = || {
            let host = WakeHost::enabled("wake-handoff");
            host.report("main", true, false, Some(1), Some("mount-a"));
            host.start();
            let (_, event) = host.wait_event();
            (host, event)
        };
        let acked = || {
            let (host, event) = armed();
            assert_eq!(host.ack_now("main", &event.token), Ok(()));
            (host, event)
        };

        // A true -> true playback change while the old revoke is still finishing.
        let (host, event) = acked();
        host.report("main", true, false, Some(2), Some("mount-a"));
        host.report("main", false, false, None, None);
        host.quiet(10);
        assert!(!host.has("capture-received"));
        assert!(host.sink.intents().is_empty());
        assert_eq!(host.ack_now("main", &event.token), Err("E_WAKE_STOP"));
        host.stop();

        // A new playback after the suspend/handoff state is already materialized.
        let (host, _) = acked();
        host.wait_file("lease-revoked", "TTS revoke never reached the worker");
        host.quiet(4);
        host.report("main", true, false, Some(2), Some("mount-a"));
        host.report("main", false, false, None, None);
        host.quiet(10);
        assert!(!host.has("capture-received"));
        assert!(host.sink.intents().is_empty());
        host.stop();

        // A conflicting speaking owner cancels the accepted handoff.
        let (host, _) = acked();
        host.report("overlay", true, false, Some(1), Some("overlay-instance"));
        host.report("main", false, false, None, None);
        host.quiet(10);
        assert!(!host.has("capture-received"));
        assert!(host.sink.intents().is_empty());
        host.stop();

        // Closing the target window cancels the accepted handoff.
        let (host, _) = acked();
        host.clear("main");
        host.quiet(10);
        assert!(!host.has("capture-received"));
        assert!(host.sink.intents().is_empty());
        host.stop();
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn wake_stop_reload_identity_change_on_stop_cancels_accepted_handoff() {
        let host = WakeHost::enabled("wake-handoff");
        host.report("main", true, false, Some(1), Some("mount-a"));
        host.start();
        let (_, event) = host.wait_event();
        assert_eq!(host.ack_now("main", &event.token), Ok(()));
        // A reloaded/mounted window reports idle with a new playback identity.
        host.report("main", false, false, Some(1), Some("mount-b"));
        host.quiet(10);
        assert!(!host.has("capture-received"));
        assert!(host.sink.intents().is_empty());
        host.stop();
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn wake_stop_legacy_conversation_reporting_dedupe_and_routing_are_unchanged() {
        let (_process, state, sink, worker) = conversation_fixture("conversation");
        let conversation = ConversationState::default();
        let reports = ConversationReports::default();
        attach_reports(&state, &reports);
        attach_conversation(&state, &conversation);
        let report = |label: &str, speaking: bool, confirmation_pending: bool| {
            report_host_playback(
                caller(label),
                &reports,
                &conversation,
                &state,
                speaking,
                confirmation_pending,
                None,
                None,
            )
            .unwrap();
        };
        state.process_start(&main_caller(), "fixture.worker").unwrap();
        wait_until(&state, "first ordinary intent never arrived", || {
            sink.intents().len() >= 1
        });
        // Legacy flags without playback identity still suspend and fence TTS.
        report("main", true, false);
        state.advance_process(Instant::now());
        state.with_process(|runtime| runtime.ping("fixture.worker", 1));
        wait_until(&state, "legacy TTS suspension never settled", || {
            state.process_status(&main_caller()).unwrap().processes[0]
                .process
                .mic
                == "tts-suspended"
        });
        assert_eq!(sink.intents().len(), 1);
        assert!(sink.wake_stops().is_empty());
        // An idle report from the other window does not clear the speaking slot.
        report("overlay", false, false);
        assert!(conversation.flags().speaking);
        report("main", false, false);
        wait_until(&state, "ordinary routing did not resume", || {
            sink.intents().len() >= 2
        });
        assert_eq!(
            sink.intents()
                .iter()
                .map(|intent| (intent.lease, intent.text.as_str()))
                .collect::<Vec<_>>(),
            [(1, "  synthetic transcript  "), (2, "  synthetic transcript  ")]
        );
        assert!(sink.wake_stops().is_empty());
        state.process_stop(&main_caller(), "fixture.worker").unwrap();
        worker.assert_reaped();
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn wake_barge_in_command_is_default_off_main_only_and_clears_when_disabled() {
        fn gate_open(state: &ModHostState) -> bool {
            state
                .read(|host, process| Ok(process.wake_barge_in_authorized(Some(host))))
                .unwrap()
        }

        // Default stays off: speaking playback never routes a wake stop until a trusted command.
        let host = WakeHost::new("wake-handoff");
        host.report("main", true, false, Some(1), Some("mount-a"));
        host.start();
        host.quiet(8);
        assert!(host.sink.wake_stops().is_empty());
        assert!(!host.has("wake-granted"));
        assert!(!gate_open(&host.state));

        // Non-main window labels are rejected before the gate can change.
        for label in ["popup", "overlay"] {
            assert_eq!(
                set_wake_barge_in_for(caller(label), &host.state, true),
                Err("E_UNAUTHORIZED"),
                "{label}"
            );
        }
        host.quiet(8);
        assert!(!gate_open(&host.state));
        assert!(host.sink.wake_stops().is_empty());

        // The authoritative main caller enables the gate and the speaking window routes.
        assert_eq!(
            set_wake_barge_in_for(caller("main"), &host.state, true),
            Ok(())
        );
        let (target, event) = host.wait_event();
        assert_eq!(target, WakeStopTarget::Main);
        assert!(gate_open(&host.state));

        // Non-main callers cannot disable the open gate either.
        assert_eq!(
            set_wake_barge_in_for(caller("overlay"), &host.state, false),
            Err("E_UNAUTHORIZED")
        );
        assert!(gate_open(&host.state));

        // Main disabling takes effect immediately and clears the pending stop.
        assert_eq!(
            set_wake_barge_in_for(caller("main"), &host.state, false),
            Ok(())
        );
        assert!(!gate_open(&host.state));
        assert_eq!(host.ack_now("main", &event.token), Err("E_WAKE_STOP"));
        host.stop();

        // Overlay cannot change the gate, while a main-enabled gate still routes overlay playback.
        let overlay = WakeHost::new("wake-handoff");
        assert_eq!(
            set_wake_barge_in_for(caller("overlay"), &overlay.state, true),
            Err("E_UNAUTHORIZED")
        );
        assert!(!gate_open(&overlay.state));
        assert_eq!(
            set_wake_barge_in_for(caller("main"), &overlay.state, true),
            Ok(())
        );
        overlay.report("overlay", true, false, Some(1), Some("mount-a"));
        overlay.start();
        let (target, event) = overlay.wait_event();
        assert_eq!(target, WakeStopTarget::Overlay);
        assert_eq!(overlay.ack_now("overlay", &event.token), Ok(()));
        overlay.stop();
    }

    const T15A_PROFILE: &str = include_str!("../../../tests/browser/fixtures/v4-profile-manager.json");
    const T15A_STUDIO: &str = include_str!("../../../tests/browser/fixtures/v4-persona-studio.json");
    fn t15a_install(state: &ModHostState, dir: &Path, name: &str, bytes: &[u8]) -> (String, String, u64) {
        let doc: Value = serde_json::from_slice(bytes).unwrap();
        let id = doc["id"].as_str().unwrap().to_owned();
        let screen = doc["screen"]["id"].as_str().unwrap().to_owned();
        let path = input(dir, name, bytes);
        let installed = install_fixture(state, &path, bytes, state.snapshot(&main_caller()).unwrap().revision);
        let active = state.activate(&main_caller(), &id, installed).unwrap().revision;
        (id, screen, active)
    }
    fn t15a_select(state: &ModHostState, id: &str, screen: &str, values: Value) -> u64 {
        let made = state.screen_create(&main_caller(), id, screen, 0, values.as_object().unwrap().clone()).unwrap();
        state.screen_select(&main_caller(), id, screen, made.revision, &made.id).unwrap().revision
    }
    fn t15a_view(state: &ModHostState, label: &str) -> Value { companion_view_json(state, caller(label)).unwrap() }
    fn t15a_profile_values() -> Value {
        json!({"display-name":"Aki","character-brief":"Calm","voice-id":"voice-1","avatar-id":"default-vita","idle-set":["idle-1"],"thinking-clip":"think-1","gesture-set":["gesture-1"],"photo-poses":["pose-1"],"enabled":true})
    }
    fn t15a_studio_values() -> Value {
        json!({"alias":"Yuki","backstory":"Bold","speaker":"voice-bo","model":"default-vita","fidgets":["idle-2"],"active":true})
    }
    #[test]
    fn t15a_two_v4_fixture_layouts_apply_takeover_and_never_restore_stale_owner() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, sink) = start(&root);
        let (profile_id, profile_screen, _profile_active) = t15a_install(&state, dir.path(), "profile.json", T15A_PROFILE.as_bytes());
        let profile_rev = t15a_select(&state, &profile_id, &profile_screen, t15a_profile_values());
        let profile_roles = json!({"name":"Aki","personality":"Calm","voice":"voice-1","avatar":"default-vita","animations.idle":["idle-1"],"animations.thinking":"think-1","animations.gesture":["gesture-1"],"poses":["pose-1"]});
        let profile_doc = root.join("data").join(&profile_id).join(format!("screens/{profile_screen}.json"));
        let profile_records = fs::read(&profile_doc).unwrap();
        let registry_before = state.snapshot(&main_caller()).unwrap();
        assert_eq!(state.companion_apply(&main_caller(), &profile_id, &profile_screen, profile_rev, "r1", false, None, None), Ok(()));
        assert_eq!(t15a_view(&state, "overlay"), json!({"revision":1,"roles":profile_roles,"warnings":[]}));
        assert_eq!(t15a_view(&state, "main")["owner"], json!(profile_id));
        assert_eq!(t15a_view(&state, "main")["status"], json!({"applied":true,"pending":null}));
        assert_eq!(sink.companion_revisions(), [1]);
        assert_eq!(fs::read(&profile_doc).unwrap(), profile_records);
        assert_eq!(state.snapshot(&main_caller()).unwrap(), registry_before);
        let (studio_id, studio_screen, studio_active) = t15a_install(&state, dir.path(), "studio.json", T15A_STUDIO.as_bytes());
        let studio_rev = t15a_select(&state, &studio_id, &studio_screen, t15a_studio_values());
        let studio_roles = json!({"name":"Yuki","personality":"Bold","voice":"voice-bo","avatar":"default-vita","animations.idle":["idle-2"]});
        let studio_doc = root.join("data").join(&studio_id).join(format!("screens/{studio_screen}.json"));
        let studio_records = fs::read(&studio_doc).unwrap();
        let profile_snapshot = companion_snapshot_bytes(&root).unwrap();
        assert_eq!(state.companion_apply(&main_caller(), &studio_id, &studio_screen, studio_rev, "r1", false, None, None).err(), Some("E_CONFLICT"));
        assert_eq!(companion_snapshot_bytes(&root).unwrap(), profile_snapshot);
        assert_eq!(state.companion_apply(&main_caller(), &studio_id, &studio_screen, studio_rev, "r1", true, Some(&profile_id), Some(1)), Ok(()));
        assert_eq!(t15a_view(&state, "overlay"), json!({"revision":2,"roles":studio_roles,"warnings":[]}));
        let studio_snapshot: Value = serde_json::from_slice(&companion_snapshot_bytes(&root).unwrap()).unwrap();
        assert_eq!(studio_snapshot["roles"], studio_roles);
        assert_eq!(json_keys(&studio_snapshot), ["appliedRevision", "owner", "roles", "schema", "source"]);
        let serialized_snapshot = studio_snapshot.to_string();
        for field in ["alias", "backstory", "speaker", "model", "fidgets", "active"] {
            assert!(!serialized_snapshot.contains(&format!("\"{field}\"")), "{field}");
        }
        assert_eq!(fs::read(&profile_doc).unwrap(), profile_records);
        assert_eq!(fs::read(&studio_doc).unwrap(), studio_records);
        assert_eq!(sink.companion_revisions(), [1, 2]);
        let deactivated = state.deactivate(&main_caller(), &studio_id, studio_active).unwrap();
        assert_eq!(deactivated.revision, studio_active + 1);
        assert_eq!(t15a_view(&state, "overlay"), json!({"revision":3,"roles":null,"warnings":[]}));
        assert_eq!(t15a_view(&state, "main")["owner"], Value::Null);
        assert_eq!(t15a_view(&state, "main")["status"], json!({"applied":false,"pending":null}));
        assert_eq!(sink.companion_revisions(), [1, 2, 3]);
        assert_eq!(state.companion_apply(&main_caller(), &profile_id, &profile_screen, profile_rev, "r1", false, None, None), Ok(()));
        assert_eq!(t15a_view(&state, "overlay"), json!({"revision":4,"roles":profile_roles,"warnings":[]}));
        assert_eq!(sink.companion_revisions(), [1, 2, 3, 4]);
        assert_eq!(fs::read(&profile_doc).unwrap(), profile_records);
        assert_eq!(fs::read(&studio_doc).unwrap(), studio_records);
    }
    #[test]
    fn t15a_digest_lifecycle_invalidates_preserves_records_and_requires_explicit_reapply() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, _sink) = start(&root);
        let (id, screen, _active) = t15a_install(&state, dir.path(), "profile.json", T15A_PROFILE.as_bytes());
        let rev = t15a_select(&state, &id, &screen, t15a_profile_values());
        assert_eq!(state.companion_apply(&main_caller(), &id, &screen, rev, "r1", false, None, None), Ok(()));
        let records_path = root.join("data").join(&id).join(format!("screens/{screen}.json"));
        let records = fs::read(&records_path).unwrap();
        let settings_path = root.join("data").join(&id).join("settings.json");
        let settings = fs::read(&settings_path).ok();
        let mut doc: Value = serde_json::from_slice(T15A_PROFILE.as_bytes()).unwrap();
        doc["version"] = json!("1.1.0");
        let updated_bytes = serde_json::to_vec(&doc).unwrap();
        let path = input(dir.path(), "profile-1.1.json", &updated_bytes);
        let digest = sha256(&updated_bytes);
        let approved = state.approve_import(&main_caller(), path_string(&path), state.snapshot(&main_caller()).unwrap().revision, &digest).unwrap();
        let updated = state.update(&main_caller(), path_string(&path), approved.revision, &digest, false).unwrap();
        assert_eq!(updated.mods.iter().find(|m| m.id == id).unwrap().version, "1.1.0");
        assert_eq!(companion_snapshot_bytes(&root), None);
        assert_eq!(t15a_view(&state, "overlay")["roles"], Value::Null);
        assert_eq!(fs::read(&records_path).unwrap(), records);
        assert_eq!(fs::read(&settings_path).ok(), settings);
        assert_eq!(state.companion_apply(&main_caller(), &id, &screen, rev, "r1", false, None, None), Ok(()));
        let old_path = input(dir.path(), "profile-1.0.json", T15A_PROFILE.as_bytes());
        let old_digest = sha256(T15A_PROFILE.as_bytes());
        let grant = state.approve_import(&main_caller(), path_string(&old_path), state.snapshot(&main_caller()).unwrap().revision, &old_digest).unwrap();
        let rolled = state.rollback(&main_caller(), &id, grant.revision).unwrap();
        assert_eq!(rolled.mods.iter().find(|m| m.id == id).unwrap().version, "1.0.0");
        assert_eq!(companion_snapshot_bytes(&root), None);
        assert_eq!(fs::read(&records_path).unwrap(), records);
        assert_eq!(state.companion_apply(&main_caller(), &id, &screen, rev, "r1", false, None, None), Ok(()));
        doc["version"] = json!("1.2.0");
        let reinstalled_bytes = serde_json::to_vec(&doc).unwrap();
        state.uninstall(&main_caller(), &id, state.snapshot(&main_caller()).unwrap().revision).unwrap();
        assert_eq!(companion_snapshot_bytes(&root), None);
        assert_eq!(fs::read(&records_path).unwrap(), records);
        let reinstalled_path = input(dir.path(), "profile-1.2.json", &reinstalled_bytes);
        let installed = install_fixture(&state, &reinstalled_path, &reinstalled_bytes, state.snapshot(&main_caller()).unwrap().revision);
        state.activate(&main_caller(), &id, installed).unwrap();
        assert_eq!(companion_snapshot_bytes(&root), None);
        assert_eq!(fs::read(&records_path).unwrap(), records);
        assert_eq!(state.companion_apply(&main_caller(), &id, &screen, rev, "r1", false, None, None), Ok(()));
        let revoked = state.revoke(&main_caller(), &id, state.snapshot(&main_caller()).unwrap().revision).unwrap();
        assert_eq!(companion_snapshot_bytes(&root), None);
        assert_eq!(t15a_view(&state, "overlay")["roles"], Value::Null);
        assert_eq!(fs::read(&records_path).unwrap(), records);
        assert_eq!(state.activate(&main_caller(), &id, revoked.revision).err(), Some("E_TRUST"));
        let removed = state.uninstall(&main_caller(), &id, revoked.revision).unwrap();
        assert_eq!(fs::read(&records_path).unwrap(), records);
        let data = root.join("data").join(&id);
        assert_eq!(state.purge(&main_caller(), &id, removed.revision, false).err(), Some("E_UNAUTHORIZED"));
        assert!(data.exists());
        state.purge(&main_caller(), &id, removed.revision, true).unwrap();
        assert!(!data.exists());
        assert_eq!(companion_snapshot_bytes(&root), None);
    }
    #[test]
    fn t15a_restart_restores_valid_only_warns_on_unreadable_and_safe_mode_stays_base() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, _sink) = start(&root);
        let (id, screen, _active) = t15a_install(&state, dir.path(), "studio.json", T15A_STUDIO.as_bytes());
        let rev = t15a_select(&state, &id, &screen, t15a_studio_values());
        assert_eq!(state.companion_apply(&main_caller(), &id, &screen, rev, "r1", false, None, None), Ok(()));
        let roles = t15a_view(&state, "overlay")["roles"].clone();
        let records_path = root.join("data").join(&id).join(format!("screens/{screen}.json"));
        let records = fs::read(&records_path).unwrap();
        let snapshot_path = root.join("companion/snapshot.json");
        let valid_snapshot = fs::read(&snapshot_path).unwrap();
        drop(state);
        let (state, sink) = reopen(&root);
        assert_eq!(t15a_view(&state, "overlay"), json!({"revision":1,"roles":roles,"warnings":[]}));
        assert_eq!(t15a_view(&state, "main")["owner"], json!(id));
        assert_eq!(t15a_view(&state, "main")["status"], json!({"applied":true,"pending":null}));
        assert_eq!(fs::read(&snapshot_path).unwrap(), valid_snapshot);
        assert_eq!(fs::read(&records_path).unwrap(), records);
        assert!(sink.companion_revisions().is_empty());
        drop(state);
        fs::remove_file(&snapshot_path).unwrap(); fs::create_dir(&snapshot_path).unwrap();
        let (state, sink) = reopen(&root);
        assert_eq!(t15a_view(&state, "overlay"), json!({"revision":1,"roles":null,"warnings":["E_SNAPSHOT_UNREADABLE"]}));
        assert_eq!(t15a_view(&state, "main")["warnings"], json!(["E_SNAPSHOT_UNREADABLE"]));
        assert!(snapshot_path.is_dir());
        assert_eq!(fs::read(&records_path).unwrap(), records);
        assert!(sink.companion_revisions().is_empty());
        drop(state);
        let dir2 = tempfile::tempdir().unwrap(); let root2 = dir2.path().join("host");
        let (state, _) = start(&root2);
        let (id2, screen2, _) = t15a_install(&state, dir2.path(), "profile.json", T15A_PROFILE.as_bytes());
        let rev2 = t15a_select(&state, &id2, &screen2, t15a_profile_values());
        assert_eq!(state.companion_apply(&main_caller(), &id2, &screen2, rev2, "r1", false, None, None), Ok(()));
        let records2_path = root2.join("data").join(&id2).join(format!("screens/{screen2}.json"));
        let records2 = fs::read(&records2_path).unwrap();
        drop(state);
        fs::write(root2.join("packages").join(&id2).join("1.0.0/mod.json"), b"tampered").unwrap();
        let (state, sink) = reopen_at(&root2, true);
        assert_eq!(t15a_view(&state, "overlay"), json!({"revision":2,"roles":null,"warnings":[]}));
        assert_eq!(companion_snapshot_bytes(&root2), None);
        assert_eq!(state.companion_apply(&main_caller(), &id2, &screen2, rev2, "r1", false, None, None).err(), Some("E_SAFE_MODE"));
        assert_eq!(state.companion_clear(&main_caller()).err(), Some("E_SAFE_MODE"));
        assert_eq!(fs::read(&records2_path).unwrap(), records2);
        assert_eq!(state.snapshot(&main_caller()).unwrap().mods.iter().find(|m| m.id == id2).map(|m| m.active), Some(false));
        assert!(sink.companion_revisions().is_empty());
    }
    #[test]
    fn t15b_two_v4_fixtures_keep_absence_unset_and_unresolved_roles_distinct_without_global_writes() {
        let cases = [
            ("profile.json", T15A_PROFILE.as_bytes(),
                json!({"display-name":"Aki","character-brief":"Calm","voice-id":"ghost-voice","avatar-id":"ghost-model","idle-set":["idle-1","ghost-idle"],"thinking-clip":"ghost-think","gesture-set":["vrma_02","ghost-gesture"],"photo-poses":["wave","ghost-pose"],"enabled":true}),
                json!({"name":"Aki","personality":"Calm","voice":"ghost-voice","avatar":"ghost-model","animations.idle":["idle-1","ghost-idle"],"animations.thinking":"ghost-think","animations.gesture":["vrma_02","ghost-gesture"],"poses":["wave","ghost-pose"]})),
            ("studio.json", T15A_STUDIO.as_bytes(),
                json!({"alias":"Yuki","backstory":"Bold","speaker":"voice-bo","model":"default-sample-b","fidgets":["idle-2","ghost-idle"],"active":true}),
                json!({"name":"Yuki","personality":"Bold","voice":"voice-bo","avatar":"default-sample-b","animations.idle":["idle-2","ghost-idle"]})),
        ];
        for (name, bytes, unresolved_values, unresolved_roles) in cases {
            let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
            let (state, sink) = start(&root);
            assert_eq!(t15a_view(&state, "overlay"), json!({"revision":0,"roles":null,"warnings":[]}));
            let (id, screen, _) = t15a_install(&state, dir.path(), name, bytes);
            let registry = state.snapshot(&main_caller()).unwrap();
            let records_path = root.join("data").join(&id).join(format!("screens/{screen}.json"));
            let settings_path = root.join("data").join(&id).join("settings.json");
            let declared: Value = serde_json::from_slice(bytes).unwrap();
            let fields = declared["screen"]["fields"].as_array().unwrap();
            let mut unset_values = serde_json::Map::new();
            let mut unset_roles = serde_json::Map::new();
            for (role, field) in declared["companion"].as_object().unwrap() {
                let field_id = field.as_str().unwrap();
                let is_set = matches!(role.as_str(), "animations.idle" | "animations.gesture" | "poses");
                let is_enum = fields.iter().any(|declared| declared["id"] == json!(field_id) && declared["type"] == json!("enum"));
                if !is_enum { unset_values.insert(field_id.to_owned(), if is_set { json!([]) } else { json!("") }); }
                unset_roles.insert(role.clone(), if is_set { json!([]) } else { Value::Null });
            }
            unset_values.insert(fields.last().unwrap()["id"].as_str().unwrap().to_owned(), json!(true));
            let unset_rev = t15a_select(&state, &id, &screen, Value::Object(unset_values));
            let records = fs::read(&records_path).unwrap();
            let settings = fs::read(&settings_path).ok();
            assert_eq!(state.companion_apply(&main_caller(), &id, &screen, unset_rev, "r1", false, None, None), Ok(()));
            assert_eq!(t15a_view(&state, "overlay"), json!({"revision":1,"roles":unset_roles,"warnings":[]}), "{name}");
            assert_eq!(t15a_view(&state, "main")["status"], json!({"applied":true,"pending":null}));
            assert_eq!(state.snapshot(&main_caller()).unwrap(), registry, "{name}");
            assert_eq!(fs::read(&records_path).unwrap(), records, "{name}");
            assert_eq!(fs::read(&settings_path).ok(), settings, "{name}");
            let snapshot_doc: Value = serde_json::from_slice(&companion_snapshot_bytes(&root).unwrap()).unwrap();
            assert_eq!(snapshot_doc["roles"], Value::Object(unset_roles), "{name}");
            let serialized_snapshot = snapshot_doc.to_string();
            for field in declared["screen"]["fields"].as_array().unwrap() {
                let field_id = field["id"].as_str().unwrap();
                assert!(!serialized_snapshot.contains(&format!("\"{field_id}\"")), "{name}:{field_id}");
            }
            let created = state.screen_create(&main_caller(), &id, &screen, unset_rev, unresolved_values.as_object().unwrap().clone()).unwrap();
            let selected = state.screen_select(&main_caller(), &id, &screen, created.revision, &created.id).unwrap();
            let records_after_select = fs::read(&records_path).unwrap();
            assert_eq!(state.companion_apply(&main_caller(), &id, &screen, selected.revision, "r2", false, None, None), Ok(()));
            assert_eq!(t15a_view(&state, "overlay"), json!({"revision":2,"roles":unresolved_roles,"warnings":[]}), "{name}");
            assert_eq!(state.snapshot(&main_caller()).unwrap(), registry, "{name}");
            assert_eq!(fs::read(&records_path).unwrap(), records_after_select, "{name}");
            assert_eq!(fs::read(&settings_path).ok(), settings, "{name}");
            assert_eq!(sink.companion_revisions(), [1, 2], "{name}");
        }
    }
    #[test]
    fn t15b_restart_without_safe_mode_refuses_digest_and_grant_mismatch_and_keeps_records() {
        for tamper in ["digest", "grant"] {
            let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
            let (state, _) = start(&root);
            let (id, screen, _) = t15a_install(&state, dir.path(), "studio.json", T15A_STUDIO.as_bytes());
            let rev = t15a_select(&state, &id, &screen, t15a_studio_values());
            assert_eq!(state.companion_apply(&main_caller(), &id, &screen, rev, "r1", false, None, None), Ok(()));
            let records_path = root.join("data").join(&id).join(format!("screens/{screen}.json"));
            let records = fs::read(&records_path).unwrap();
            let settings_path = root.join("data").join(&id).join("settings.json");
            let settings = fs::read(&settings_path).ok();
            let snapshot_path = root.join("companion/snapshot.json");
            let mut snapshot: Value = serde_json::from_slice(&fs::read(&snapshot_path).unwrap()).unwrap();
            drop(state);
            match tamper {
                "digest" => snapshot["owner"]["digest"] = json!("b".repeat(64)),
                _ => snapshot["owner"]["provenance"] = json!("curated"),
            }
            fs::write(&snapshot_path, serde_json::to_vec(&snapshot).unwrap()).unwrap();
            let (state, sink) = reopen(&root);
            let view = t15a_view(&state, "overlay");
            assert_eq!(view["roles"], Value::Null, "{tamper}");
            assert_eq!(view["warnings"], json!(["E_SNAPSHOT_STALE"]), "{tamper}");
            assert_eq!(t15a_view(&state, "main")["owner"], Value::Null, "{tamper}");
            assert_eq!(companion_snapshot_bytes(&root), None, "{tamper}");
            assert_eq!(fs::read(&records_path).unwrap(), records, "{tamper}");
            assert_eq!(fs::read(&settings_path).ok(), settings, "{tamper}");
            assert!(sink.companion_revisions().is_empty(), "{tamper}");
        }
    }
    #[test]
    fn t15d_stale_restore_warning_repeats_for_both_callers_until_apply() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (state, _sink) = start(&root);
        let (id, screen, _active) = t15a_install(&state, dir.path(), "studio.json", T15A_STUDIO.as_bytes());
        let rev = t15a_select(&state, &id, &screen, t15a_studio_values());
        assert_eq!(state.companion_apply(&main_caller(), &id, &screen, rev, "r1", false, None, None), Ok(()));
        drop(state);
        let snapshot_path = root.join("companion/snapshot.json");
        let mut snapshot: Value = serde_json::from_slice(&fs::read(&snapshot_path).unwrap()).unwrap();
        snapshot["owner"]["digest"] = json!("b".repeat(64));
        fs::write(&snapshot_path, serde_json::to_vec(&snapshot).unwrap()).unwrap();
        let (state, _sink) = reopen(&root);
        for round in 0..3 {
            for label in ["overlay", "main"] {
                let view = t15a_view(&state, label);
                assert_eq!(view["roles"], Value::Null, "round {round} {label}");
                assert_eq!(view["warnings"], json!(["E_SNAPSHOT_STALE"]), "round {round} {label}");
            }
        }
        assert_eq!(companion_snapshot_bytes(&root), None);
        assert_eq!(state.companion_apply(&main_caller(), &id, &screen, rev, "r1", false, None, None), Ok(()));
        for round in 0..2 {
            for label in ["overlay", "main"] {
                let view = t15a_view(&state, label);
                assert_eq!(view["warnings"], json!([]), "round {round} {label}");
                assert_eq!(view["roles"]["name"], json!("Yuki"), "round {round} {label}");
            }
        }
        drop(state);
        let (state, _sink) = reopen(&root);
        assert_eq!(t15a_view(&state, "overlay")["warnings"], json!([]));
        assert_eq!(t15a_view(&state, "main")["warnings"], json!([]));
    }
    #[test]
    fn t15d_stale_warning_clears_on_clear_lifecycle_or_restart_and_never_persists() {
        for mode in ["clear", "deactivate", "restart"] {
            let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
            let (state, _sink) = start(&root);
            let (id, screen, _active) = t15a_install(&state, dir.path(), "studio.json", T15A_STUDIO.as_bytes());
            let rev = t15a_select(&state, &id, &screen, t15a_studio_values());
            assert_eq!(state.companion_apply(&main_caller(), &id, &screen, rev, "r1", false, None, None), Ok(()));
            drop(state);
            let snapshot_path = root.join("companion/snapshot.json");
            let mut snapshot: Value = serde_json::from_slice(&fs::read(&snapshot_path).unwrap()).unwrap();
            snapshot["owner"]["provenance"] = json!("curated");
            fs::write(&snapshot_path, serde_json::to_vec(&snapshot).unwrap()).unwrap();
            let (state, _sink) = reopen(&root);
            assert_eq!(t15a_view(&state, "overlay")["warnings"], json!(["E_SNAPSHOT_STALE"]), "{mode}");
            match mode {
                "clear" => assert_eq!(state.companion_clear(&main_caller()), Ok(())),
                "deactivate" => {
                    let revision = state.snapshot(&main_caller()).unwrap().revision;
                    assert!(state.deactivate(&main_caller(), &id, revision).is_ok(), "{mode}");
                }
                _ => {
                    drop(state);
                    let (state, _sink) = reopen(&root);
                    assert_eq!(t15a_view(&state, "main")["warnings"], json!([]), "{mode}");
                    assert_eq!(t15a_view(&state, "overlay")["warnings"], json!([]), "{mode}");
                    continue;
                }
            }
            assert_eq!(t15a_view(&state, "main")["warnings"], json!([]), "{mode}");
            assert_eq!(t15a_view(&state, "overlay")["warnings"], json!([]), "{mode}");
            assert_eq!(t15a_view(&state, "main")["roles"], Value::Null, "{mode}");
        }
    }
}
