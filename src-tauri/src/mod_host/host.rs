use super::{
    companion::{self, AppliedBaseline, AppliedSnapshot, CompanionPending, CompanionWarning, PendingApply, PendingCompanionChoice, RoleValue, SnapshotOwner, SnapshotSource},
    import::{self, Candidate},
    manifest::{self, CompanionRole, Manifest, ModKind, ProcessManifest, Setting, UiSpec},
    process::runtime::ProcessView,
    records::{self, RecordsDocument},
    screen::{Action, Screen},
    store::{AppliedSnapshotState, RecordsLoad, Store},
    trust::{self, Approval, ApprovalKind, Pin, Provenance},
};
use semver::Version;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    cell::Cell,
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

const ACTION_UNDECLARED: &str = "E_ACTION_UNDECLARED";
const CAPABILITY: &str = "E_CAPABILITY";
const CONFLICT: &str = "E_CONFLICT";
const DATA_INCOMPATIBLE: &str = "E_DATA_INCOMPATIBLE";
const DIGEST: &str = "E_DIGEST";
const NOT_FOUND: &str = "E_NOT_FOUND";
const NOT_ACTIVE: &str = "E_NOT_ACTIVE";
const NOT_PROCESS: &str = "E_NOT_PROCESS";
const NOT_SCREEN: &str = "E_NOT_SCREEN";
const RECORD_FIELD: &str = "E_RECORD_FIELD";
const RECORD_MISSING: &str = "E_RECORD_MISSING";
const RECORD_REQUIRED: &str = "E_RECORD_REQUIRED";
const RECORD_SELECTION: &str = "E_RECORD_SELECTION";
const RECORD_VALUE: &str = "E_RECORD_VALUE";
const REVISION: &str = "E_REVISION";
const SCHEMA: &str = "E_SCHEMA";
const STORAGE: &str = "E_STORAGE";
const UNCERTAIN: &str = "E_UNCERTAIN";
const UNAUTHORIZED: &str = "E_UNAUTHORIZED";
const SAFE_MODE: &str = "E_SAFE_MODE";
const TRUST: &str = "E_TRUST";
const ROLLBACK: &str = "E_ROLLBACK_UNAVAILABLE";
const DEFAULT_MODE: &str = "observe";
/// Host-owned provenance label for an explicit local import. Command payloads
/// never supply or influence it.
pub(super) const LOCAL_SOURCE: &str = "local-import";
const CURATED_SOURCE: &str = "curated";
const SAFE_MODE_AFTER_UNCLEAN_STARTS: u32 = 2;
/// Per-window outstanding handshake attempts; live attempts are never displaced.
const DOCUMENT_CHALLENGE_LIMIT: usize = 4;
/// A challenge is live while `now < expires_at`; at the boundary it is expired.
const DOCUMENT_CHALLENGE_TTL: Duration = Duration::from_secs(10);

/// Read-only host projection. `revision` moves only on committed transitions.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Snapshot {
    pub(crate) revision: u64,
    pub(crate) mods: Vec<ModView>,
    pub(crate) bubble: BubbleView,
}

/// Resolved global Bubble policy: at most one active owner and its global mode.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct BubbleView {
    pub(crate) owner: Option<String>,
    pub(crate) mode: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ModView {
    pub(crate) id: String,
    pub(crate) version: String,
    pub(crate) kind: ModKind,
    pub(crate) active: bool,
    pub(crate) capabilities: Vec<String>,
    pub(crate) settings: BTreeMap<String, Value>,
    pub(crate) settings_schema: BTreeMap<String, Setting>,
    pub(crate) disabled: Option<String>,
    pub(crate) provenance: Provenance,
    /// Runtime-only projection; absent for v1 mods.
    #[serde(skip_serializing_if = "Option::is_none", skip_deserializing)]
    pub(crate) process: Option<ProcessView>,
    /// Declared v5 `ui/` entry; omitted for v1-v4 and for mods without a ui
    /// bundle, matching the existing optional projection fields. A v5 package
    /// always carries one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) ui_entry: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct State {
    #[serde(default)]
    revision: u64,
    #[serde(default)]
    mods: BTreeMap<String, Installed>,
    #[serde(default)]
    approvals: BTreeMap<String, Approval>,
    /// Revoked exact-byte digests per mod; revoking again must never forget one.
    #[serde(default)]
    revocations: BTreeMap<String, BTreeSet<String>>,
}

impl State {
    /// Exact id+version digest of a committed active screens package, for the
    /// store-level read API; runtime-only gates are applied by `Host`.
    pub(super) fn active_screens_digest(&self, id: &str, version: &str) -> Option<&str> {
        let installed = self.mods.get(id)?;
        (installed.active && installed.kind == ModKind::Screens && installed.version == version)
            .then_some(installed.digest.as_str())
    }
}

fn is_contribution_kind(kind: &ModKind) -> bool {
    matches!(kind, ModKind::Contribution)
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Installed {
    version: String,
    digest: String,
    /// Missing in v1 storage; v1 records stay byte-identical on commit.
    #[serde(default, skip_serializing_if = "is_contribution_kind")]
    kind: ModKind,
    active: bool,
    provenance: Provenance,
    capabilities: Vec<String>,
    exclusive: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    bubble: Option<Bubble>,
    schema: BTreeMap<String, Setting>,
    settings: BTreeMap<String, Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ui_entry: Option<String>,
    /// Validated v5 `ui/` declaration carried with the committed record so the
    /// read-only protocol can resolve the active bundle without hashing or
    /// touching the filesystem under the host lock. Startup, import and
    /// rollback re-verify the full stored bundle against this declaration.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ui_spec: Option<UiSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    previous: Option<Prior>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Prior {
    version: String,
    digest: String,
    #[serde(default, skip_serializing_if = "is_contribution_kind")]
    kind: ModKind,
    provenance: Provenance,
    capabilities: Vec<String>,
    exclusive: bool,
    bubble: Option<Bubble>,
    schema: BTreeMap<String, Setting>,
    settings: BTreeMap<String, Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ui_entry: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ui_spec: Option<UiSpec>,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Bubble {
    mode_setting: String,
}

impl Prior {
    fn capture(installed: &Installed) -> Self {
        Self {
            version: installed.version.clone(),
            digest: installed.digest.clone(),
            kind: installed.kind,
            provenance: installed.provenance.clone(),
            capabilities: installed.capabilities.clone(),
            exclusive: installed.exclusive,
            bubble: installed.bubble.clone(),
            schema: installed.schema.clone(),
            settings: installed.settings.clone(),
            ui_entry: installed.ui_entry.clone(),
            ui_spec: installed.ui_spec.clone(),
        }
    }
}

fn provenance(candidate: &Candidate, grant: ApprovalKind, imported_at: u64) -> Provenance {
    Provenance {
        source: match grant {
            ApprovalKind::CuratedPin => CURATED_SOURCE,
            ApprovalKind::LocalApproval => LOCAL_SOURCE,
        }
        .to_owned(),
        digest: candidate.digest.clone(),
        imported_at,
        approval: grant,
    }
}

fn exclusive(manifest: &Manifest) -> bool {
    !manifest.exclusive.is_empty()
}

fn bubble(manifest: &Manifest) -> Option<Bubble> {
    manifest.contribution.as_ref().map(|contribution| Bubble {
        mode_setting: contribution.mode_setting.clone(),
    })
}

/// Keeps only schema-declared fields, accepting typed values and defaulting the
/// rest. No coercion and no undeclared key ever reaches the projection.
fn sanitize(
    schema: &BTreeMap<String, Setting>,
    values: &BTreeMap<String, Value>,
) -> BTreeMap<String, Value> {
    schema
        .iter()
        .map(|(key, field)| {
            let value = values
                .get(key)
                .filter(|value| field.accepts(value))
                .cloned()
                .unwrap_or_else(|| field.default_value());
            (key.clone(), value)
        })
        .collect()
}

/// Everything one process launch needs from committed state. The package root
/// and the private data directory (the worker's cwd) are host-owned paths.
#[derive(Debug)]
pub(super) struct LaunchInput {
    pub(super) manifest: ProcessManifest,
    pub(super) package_dir: PathBuf,
    pub(super) data_dir: PathBuf,
    /// The exact installed digest the executable bytes were verified against.
    pub(super) digest: String,
}

/// Result of one record write: the record the host addressed and the document
/// revision the write produced. The registry revision never moves here.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RecordWrite {
    pub(super) id: String,
    pub(super) revision: u64,
}

/// Outcome of revalidating the persisted applied snapshot at startup.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum RestoreOutcome {
    Base,
    BaseWithWarning(&'static str),
    Restored(AppliedSnapshot),
}

/// Effective companion read sampled under the caller's serialized host lock.
pub(super) struct CompanionRead {
    pub(super) revision: u64,
    pub(super) applied: Option<AppliedSnapshot>,
    pub(super) warning: Option<CompanionWarning>,
    pub(super) pending: Option<CompanionPending>,
}

/// Distinct logical turn windows; T7-3b derives this from authenticated callers,
/// never from serialized user input.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum TurnWindow {
    Main,
    Overlay,
}

/// Host-issued per-Host non-reusable turn token; T7-3b binds lifetime to the
/// trusted webview lifecycle (tokens alone do not fence reload or late start).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct TurnToken(u64);

impl TurnToken {
    pub(super) fn encode(self) -> String {
        self.0.to_string()
    }

    pub(super) fn decode(encoded: &str) -> Option<Self> {
        if encoded.is_empty()
            || encoded.len() > 20
            || encoded.starts_with('0')
            || !encoded.bytes().all(|byte| byte.is_ascii_digit())
        {
            return None;
        }
        encoded.parse::<u64>().ok().map(Self)
    }
}

/// Per-window document generation; refreshed on every page lifecycle transition.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct DocumentGeneration(u64);

/// Fresh per-document credential issued for trusted local window completion.
#[derive(Clone, PartialEq, Eq)]
pub(super) struct DocumentReady {
    pub(super) generation: DocumentGeneration,
    pub(super) credential: String,
}

impl std::fmt::Debug for DocumentReady {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DocumentReady")
            .field("generation", &self.generation)
            .field("credential", &"<redacted>")
            .finish()
    }
}

/// Host-issued handshake challenge; sequence is decimal string metadata only.
#[derive(Clone, PartialEq, Eq)]
pub(super) struct DocumentChallenge {
    pub(super) sequence: String,
    pub(super) proof: String,
}

impl std::fmt::Debug for DocumentChallenge {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DocumentChallenge")
            .field("sequence", &self.sequence)
            .field("proof", &"<redacted>")
            .finish()
    }
}

/// Result of ending a turn token; A2 consumes last-active boundary readiness.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum TurnEndOutcome {
    NoOp,
    StillActive,
    LastActiveEnded,
}

impl TurnEndOutcome {
    #[allow(dead_code)] // T7-3a2 consumes boundary readiness.
    pub(super) fn last_active_ended(self) -> bool {
        matches!(self, Self::LastActiveEnded)
    }
}

impl TurnWindow {
    fn slot(self) -> usize {
        match self {
            Self::Main => 0,
            Self::Overlay => 1,
        }
    }
}

struct PendingDocumentChallenge {
    sequence: u64,
    proof: String,
    expires_at: Instant,
}

#[derive(Default)]
struct WindowTurnState {
    generation: u64,
    pending_finish: Option<u64>,
    credential: Option<String>,
    turn: Option<TurnToken>,
    next_challenge_sequence: u64,
    confirmed_sequence: u64,
    challenges: Vec<PendingDocumentChallenge>,
}

#[derive(Default)]
struct TurnRegistry {
    next_token: u64,
    next_generation: u64,
    documents_closed: bool,
    windows: [WindowTurnState; 2],
}

impl TurnRegistry {
    fn is_active(&self) -> bool {
        self.windows.iter().any(|window| window.turn.is_some())
    }

    fn start(&mut self, window: TurnWindow) -> Result<TurnToken, &'static str> {
        let next = self.next_token.checked_add(1).ok_or(STORAGE)?;
        let token = TurnToken(next);
        self.next_token = next;
        self.windows[window.slot()].turn = Some(token);
        Ok(token)
    }

    fn end(&mut self, window: TurnWindow, token: TurnToken) -> TurnEndOutcome {
        let state = &mut self.windows[window.slot()];
        if state.turn != Some(token) {
            return TurnEndOutcome::NoOp;
        }
        state.turn = None;
        if self.is_active() {
            TurnEndOutcome::StillActive
        } else {
            TurnEndOutcome::LastActiveEnded
        }
    }

    fn start_document(&mut self, window: TurnWindow) -> Result<DocumentGeneration, &'static str> {
        let next = self.next_generation.checked_add(1).ok_or(STORAGE)?;
        self.next_generation = next;
        let state = &mut self.windows[window.slot()];
        state.generation = next;
        state.pending_finish = Some(next);
        state.credential = None;
        state.turn = None;
        state.challenges.clear();
        Ok(DocumentGeneration(next))
    }

    fn is_outstanding(&self, window: TurnWindow, ticket: DocumentGeneration) -> bool {
        let state = &self.windows[window.slot()];
        state.generation == ticket.0 && state.pending_finish == Some(ticket.0)
    }

    fn take_finish(&mut self, window: TurnWindow, ticket: DocumentGeneration) -> Result<(), &'static str> {
        if !self.is_outstanding(window, ticket) { return Err(UNAUTHORIZED); }
        self.windows[window.slot()].pending_finish = None;
        Ok(())
    }

    fn invalidate_document(&mut self, window: TurnWindow) -> Result<(), &'static str> {
        let next = self.next_generation.checked_add(1);
        let state = &mut self.windows[window.slot()];
        state.pending_finish = None;
        state.credential = None;
        state.turn = None;
        state.challenges.clear();
        match next {
            Some(next) => { self.next_generation = next; state.generation = next; Ok(()) }
            None => Err(STORAGE),
        }
    }

    fn issue_challenge(&mut self, window: TurnWindow, now: Instant) -> Result<DocumentChallenge, &'static str> {
        if self.documents_closed { return Err(UNAUTHORIZED); }
        let state = &mut self.windows[window.slot()];
        state.challenges.retain(|challenge| now < challenge.expires_at);
        if state.challenges.len() >= DOCUMENT_CHALLENGE_LIMIT { return Err(UNAUTHORIZED); }
        let sequence = state.next_challenge_sequence.checked_add(1).ok_or(STORAGE)?;
        let proof = fresh_document_proof()?;
        let expires_at = now.checked_add(DOCUMENT_CHALLENGE_TTL).ok_or(STORAGE)?;
        state.next_challenge_sequence = sequence;
        state.challenges.push(PendingDocumentChallenge { sequence, proof: proof.clone(), expires_at });
        Ok(DocumentChallenge { sequence: sequence.to_string(), proof })
    }

    fn confirm_challenge(&mut self, window: TurnWindow, proof: &str, now: Instant) -> Result<DocumentReady, &'static str> {
        if self.documents_closed || proof.len() != 32 { return Err(UNAUTHORIZED); }
        let slot = window.slot();
        let sequence = {
            let state = &self.windows[slot];
            let challenge = state.challenges.iter().find(|challenge| challenge.proof == proof).ok_or(UNAUTHORIZED)?;
            if now >= challenge.expires_at || challenge.sequence <= state.confirmed_sequence { return Err(UNAUTHORIZED); }
            challenge.sequence
        };
        let next = self.next_generation.checked_add(1).ok_or(STORAGE)?;
        let credential = fresh_document_credential()?;
        self.next_generation = next;
        let state = &mut self.windows[slot];
        state.generation = next;
        state.pending_finish = None;
        state.credential = Some(credential.clone());
        state.turn = None;
        state.confirmed_sequence = sequence;
        state.challenges.retain(|challenge| challenge.sequence > sequence);
        Ok(DocumentReady { generation: DocumentGeneration(next), credential })
    }

    fn set_credential(&mut self, window: TurnWindow, credential: String) {
        self.windows[window.slot()].credential = Some(credential);
    }

    fn credential(&self, window: TurnWindow) -> Option<&str> {
        self.windows[window.slot()].credential.as_deref()
    }

    fn generation(&self, window: TurnWindow) -> DocumentGeneration {
        DocumentGeneration(self.windows[window.slot()].generation)
    }

    fn clear_all(&mut self) {
        for window in &mut self.windows {
            window.pending_finish = None;
            window.credential = None;
            window.turn = None;
            window.challenges.clear();
        }
        self.documents_closed = true;
    }
}

fn read_credential_bytes(mut source: impl std::io::Read, bytes: &mut [u8]) -> Result<(), &'static str> {
    source.read_exact(bytes).map_err(|_| STORAGE)
}

fn random_hex_16() -> Result<String, &'static str> {
    let mut bytes = [0u8; 16];
    #[cfg(unix)]
    {
        let mut source = std::fs::File::open("/dev/urandom").map_err(|_| STORAGE)?;
        read_credential_bytes(&mut source, &mut bytes)?;
    }
    #[cfg(windows)]
    {
        // SAFETY: `bytes` is a valid writable buffer for `bytes.len()` bytes; null algorithm with
        // BCRYPT_USE_SYSTEM_PREFERRED_RNG asks Windows for the system CSPRNG.
        let status = unsafe {
            bcrypt::BCryptGenRandom(
                std::ptr::null_mut(),
                bytes.as_mut_ptr(),
                bytes.len() as u32,
                bcrypt::BCRYPT_USE_SYSTEM_PREFERRED_RNG,
            )
        };
        if status != 0 {
            return Err(STORAGE);
        }
    }
    #[cfg(not(any(unix, windows)))]
    {
        return Err(STORAGE);
    }
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

fn fresh_document_credential() -> Result<String, &'static str> {
    random_hex_16()
}

fn fresh_document_proof() -> Result<String, &'static str> {
    random_hex_16()
}

#[cfg(windows)]
mod bcrypt {
    use std::ffi::c_void;
    pub(super) const BCRYPT_USE_SYSTEM_PREFERRED_RNG: u32 = 0x0000_0002;
    #[link(name = "bcrypt")]
    extern "system" {
        pub(super) fn BCryptGenRandom(algorithm: *mut c_void, buffer: *mut u8, length: u32, flags: u32) -> i32;
    }
}

/// Single-writer lifecycle owner over committed host storage.
pub(super) struct Host {
    store: Store,
    state: State,
    pins: Vec<Pin>,
    safe_mode: bool,
    writable: bool,
    disabled: BTreeMap<String, &'static str>,
    pending_choice: Option<PendingCompanionChoice>,
    /// Non-persisted stale restore notice anchored to the effective revision
    /// observed when the rejected snapshot was cleared.
    stale_snapshot_revision: Cell<Option<u64>>,
    turns: TurnRegistry,
    #[cfg(test)]
    clean_on_drop: bool,
}

impl Host {
    /// Curated pins are supplied by compiled host initialization, never by an
    /// admin command or by a package.
    pub(super) fn open(root: &Path, pins: Vec<Pin>) -> Result<Self, &'static str> {
        Self::open_with(root, pins, false)
    }

    pub(super) fn open_in_safe_mode(root: &Path, pins: Vec<Pin>) -> Result<Self, &'static str> {
        Self::open_with(root, pins, true)
    }

    fn open_with(
        root: &Path,
        pins: Vec<Pin>,
        requested_safe_mode: bool,
    ) -> Result<Self, &'static str> {
        let store = Store::open(root)?;
        let state = store.load::<State>()?.unwrap_or_default();
        recover_packages(&store, &state)?;
        reconcile_settings(&store, &state);
        let unclean_starts = store.unclean_starts()?;
        let safe_mode = requested_safe_mode || unclean_starts >= SAFE_MODE_AFTER_UNCLEAN_STARTS;
        let mut host = Self {
            store,
            state,
            pins,
            safe_mode,
            writable: true,
            disabled: BTreeMap::new(),
            pending_choice: None,
            stale_snapshot_revision: Cell::new(None),
            turns: TurnRegistry::default(),
            #[cfg(test)]
            clean_on_drop: true,
        };
        // Safe mode must not resurrect a stale projection: clear it before any
        // claim reconciliation or run marker; a removal failure fails closed,
        // while an auxiliary counter bump failure must not block safe mode.
        if safe_mode {
            host.store.clear_applied_snapshot_best_effort()?;
        }
        host.disabled = host.verify_installed();
        host.reconcile_exclusive_claims()?;
        // Only a fully opened host records a run in progress. Open failures stay
        // nonfatal to Core and do not manufacture an unclean-start count.
        host.store.begin_run(unclean_starts)?;
        Ok(host)
    }

    /// Temporary internal turn API for T7-3a1; T7-3b maps authenticated
    /// caller windows and trusted webview lifecycle onto it. No boundary
    /// commit, discard or drain happens here.
    #[allow(dead_code)] // T7-3b wires the trusted-window turn signal.
    pub(super) fn start_turn(&mut self, window: TurnWindow) -> Result<TurnToken, &'static str> {
        self.turns.start(window)
    }

    #[allow(dead_code)] // T7-3b wires the trusted-window turn signal.
    pub(super) fn end_turn(&mut self, window: TurnWindow, token: TurnToken) -> Result<TurnEndOutcome, &'static str> {
        let outcome = self.turns.end(window, token);
        if outcome == TurnEndOutcome::LastActiveEnded {
            self.commit_pending_at_boundary()?;
        }
        Ok(outcome)
    }

    pub(super) fn turn_active(&self) -> bool {
        self.turns.is_active()
    }

    fn cancel_pending_if_turns_idle(&mut self) {
        if !self.turns.is_active() {
            self.pending_choice = None;
        }
    }

    pub(super) fn start_document(&mut self, window: TurnWindow) -> Result<DocumentGeneration, &'static str> {
        let ticket = self.turns.start_document(window)?;
        self.cancel_pending_if_turns_idle();
        Ok(ticket)
    }

    pub(super) fn finish_document(&mut self, window: TurnWindow, ticket: DocumentGeneration, trusted: bool) -> Result<DocumentReady, &'static str> {
        if !self.turns.is_outstanding(window, ticket) { return Err(UNAUTHORIZED); }
        if !trusted { self.invalidate_document(window)?; return Err(UNAUTHORIZED); }
        self.turns.take_finish(window, ticket)?;
        let credential = fresh_document_credential()?;
        self.turns.set_credential(window, credential.clone());
        Ok(DocumentReady { generation: ticket, credential })
    }

    fn invalidate_document(&mut self, window: TurnWindow) -> Result<(), &'static str> {
        self.turns.invalidate_document(window)?;
        self.cancel_pending_if_turns_idle();
        Ok(())
    }

    pub(super) fn fail_document(&mut self, window: TurnWindow, generation: DocumentGeneration) -> Result<bool, &'static str> {
        if self.turns.generation(window) != generation { return Ok(false); }
        self.invalidate_document(window)?;
        Ok(true)
    }

    pub(super) fn destroy_document(&mut self, window: TurnWindow) -> Result<(), &'static str> {
        self.invalidate_document(window)
    }

    pub(super) fn challenge_document(&mut self, window: TurnWindow, now: Instant) -> Result<DocumentChallenge, &'static str> {
        self.turns.issue_challenge(window, now)
    }

    pub(super) fn confirm_document(&mut self, window: TurnWindow, proof: &str, now: Instant) -> Result<DocumentReady, &'static str> {
        let ready = self.turns.confirm_challenge(window, proof, now)?;
        self.cancel_pending_if_turns_idle();
        Ok(ready)
    }

    #[cfg(test)]
    pub(super) fn force_challenge_sequence(&mut self, window: TurnWindow, sequence: u64) {
        self.turns.windows[window.slot()].next_challenge_sequence = sequence;
    }

    #[cfg(test)]
    pub(super) fn force_next_generation(&mut self, generation: u64) {
        self.turns.next_generation = generation;
    }

    pub(super) fn start_turn_authenticated(&mut self, window: TurnWindow, credential: &str) -> Result<TurnToken, &'static str> {
        if self.turns.credential(window) != Some(credential) {
            return Err(UNAUTHORIZED);
        }
        self.turns.start(window)
    }

    pub(super) fn end_turn_authenticated(&mut self, window: TurnWindow, credential: &str, token: &str) -> Result<(), &'static str> {
        if self.turns.credential(window) != Some(credential) {
            return Err(UNAUTHORIZED);
        }
        let token = TurnToken::decode(token).ok_or(UNAUTHORIZED)?;
        self.end_turn(window, token)?;
        Ok(())
    }

    pub(super) fn abandon_all_documents(&mut self) {
        self.turns.clear_all();
        self.pending_choice = None;
    }

    /// Internal pending-choice read seam; pending lives in host memory only.
    pub(super) fn pending_companion_choice(&self) -> Option<&PendingCompanionChoice> {
        self.pending_choice.as_ref()
    }

    /// Explicit internal cancel: drops the pending choice, never the snapshot.
    #[allow(dead_code)] // T7-3a2/UI wiring consumes cancel.
    pub(super) fn cancel_pending_companion_choice(&mut self) -> bool {
        self.pending_choice.take().is_some()
    }

    /// Drains the newest pending choice once on the last active turn end.
    fn commit_pending_at_boundary(&mut self) -> Result<(), &'static str> {
        match self.pending_choice.take() {
            None => Ok(()),
            Some(PendingCompanionChoice::Apply(pending)) => self.commit_pending_apply(pending),
            Some(PendingCompanionChoice::Clear) => {
                if self.safe_mode { return Ok(()); }
                self.clear_companion_snapshot()
            }
        }
    }

    /// Revalidates the queued Apply against the exact queued baseline, submitted
    /// takeover fence and current grant/document/package state; any mismatch is
    /// silently discarded and only the exact queued snapshot may be written.
    fn commit_pending_apply(&mut self, pending: PendingApply) -> Result<(), &'static str> {
        if self.safe_mode { return Ok(()); }
        let previous = self.store.load_applied_snapshot();
        let baseline_matches = match (&pending.baseline, &previous) {
            (AppliedBaseline::Absent, AppliedSnapshotState::Absent) => true,
            (AppliedBaseline::Valid { owner, applied_revision }, AppliedSnapshotState::Valid(current)) =>
                &current.owner.id == owner && current.applied_revision == *applied_revision,
            _ => false,
        };
        if !baseline_matches { return Ok(()); }
        let id = pending.snapshot.owner.id.as_str();
        if self.companion_owner_gate(&previous, id, pending.takeover).is_err() { return Ok(()); }
        if !pending.takeover && (pending.expected_owner.is_some() || pending.expected_applied_revision.is_some()) { return Ok(()); }
        if pending.takeover && !companion_takeover_matches(&previous, pending.expected_owner.as_deref(), pending.expected_applied_revision) { return Ok(()); }
        let screens = match self.installed_companion_manifest(id, &pending.snapshot.source.screen) { Ok(screens) => screens, Err(_) => return Ok(()) };
        let Some(installed) = self.state.mods.get(id) else { return Ok(()); };
        if pending.snapshot.owner.digest != installed.digest
            || !same_capabilities(&pending.snapshot.owner.capabilities, &installed.capabilities)
            || pending.snapshot.owner.provenance != installed.provenance.approval
        {
            return Ok(());
        }
        let document = match self.record_document(id, &screens.screen) { Ok(document) => document, Err(_) => return Ok(()) };
        if document.revision != pending.snapshot.source.revision { return Ok(()); }
        let Some(record) = document.records.iter().find(|record| record.id == pending.snapshot.source.record) else { return Ok(()); };
        if document.selection.as_deref() != Some(pending.snapshot.source.record.as_str()) { return Ok(()); }
        if validate_record(&screens.screen, &record.values).is_err() { return Ok(()); }
        let rebuilt = match build_companion_snapshot(id, installed, &screens, &pending.snapshot.source.record, document.revision, &record.values) { Ok(snapshot) => snapshot, Err(_) => return Ok(()) };
        if rebuilt != pending.snapshot { return Ok(()); }
        match self.store.write_applied_snapshot(&pending.snapshot) {
            Ok(()) => { self.stale_snapshot_revision.set(None); Ok(()) }
            Err(error) => {
                let after = self.store.load_applied_snapshot();
                Err(companion_apply_error(&previous, error, after))
            }
        }
    }

    /// Owner-scoped pending invalidation for `id`; `include_clear` also drops an
    /// owner-agnostic pending Clear.
    fn invalidate_pending_companion_choice(&mut self, id: &str, include_clear: bool) {
        let clear = match &self.pending_choice {
            Some(PendingCompanionChoice::Apply(pending)) => pending.snapshot.owner.id == id,
            Some(PendingCompanionChoice::Clear) => include_clear,
            None => false,
        };
        if clear { self.pending_choice = None; }
    }

    fn invalidate_pending_companion_choice_if_changed(&mut self, id: &str, digest: &str, capabilities: &[String]) {
        if self.state.mods.get(id).is_none_or(|after| after.digest != digest || !same_capabilities(&after.capabilities, capabilities)) {
            self.invalidate_pending_companion_choice(id, true);
        }
    }

    fn invalidate_pending_if_visible(&mut self, id: &str, previous_revision: u64, include_clear: bool, visible: impl FnOnce(&State) -> bool) {
        if self.state.revision == previous_revision + 1 && visible(&self.state) { self.invalidate_pending_companion_choice(id, include_clear); }
    }

    /// A persisted activation on an unusable mod is not an effective claim, but
    /// a later repair must not resurrect it over the mod that took the key. Keep
    /// exactly one requested exclusive owner, preferring a currently usable one,
    /// and commit the settled state so a restart cannot switch owners again.
    fn reconcile_exclusive_claims(&mut self) -> Result<(), &'static str> {
        let claims: Vec<String> = self
            .state
            .mods
            .iter()
            .filter(|(_, installed)| installed.active && installed.exclusive)
            .map(|(id, _)| id.clone())
            .collect();
        if claims.len() <= 1 {
            return Ok(());
        }
        let keep = claims
            .iter()
            .find(|id| !self.disabled.contains_key(*id))
            .cloned()
            .unwrap_or_else(|| claims[0].clone());
        let mut next = self.state.clone();
        for id in &claims {
            if *id != keep {
                if let Some(record) = next.mods.get_mut(id) {
                    record.active = false;
                }
            }
        }
        self.commit(next)?;
        Ok(())
    }

    /// Rebuilds the projection from committed storage. Only the offending mod is
    /// disabled; the committed revision and every other mod are left untouched.
    fn verify_installed(&self) -> BTreeMap<String, &'static str> {
        let mut disabled = BTreeMap::new();
        for (id, installed) in &self.state.mods {
            let reason = if !manifest::valid_id(id) || !valid_version(&installed.version) {
                Some(STORAGE)
            } else {
                match self.store.package_bytes(id, &installed.version) {
                    Ok(bytes) if import::sha256(&bytes) != installed.digest => Some(DIGEST),
                    Ok(bytes) => match manifest::validate_candidate(&bytes) {
                        Err(error) => Some(error),
                        // A tampered record kind must not change what can run.
                        Ok(parsed) if parsed.kind() != installed.kind => Some(SCHEMA),
                        Ok(parsed)
                            if parsed.ui() != installed.ui_spec.as_ref()
                                || parsed.ui().map(|ui| ui.entry.as_str())
                                    != installed.ui_entry.as_deref() =>
                        {
                            Some(SCHEMA)
                        }
                        Ok(parsed) => {
                            if let Some(ui) = parsed.ui() {
                                import::verify_ui_bundle(
                                    &self.store.package_dir(id, &installed.version),
                                    ui,
                                )
                                .map(|_| ())
                                .err()
                            } else {
                                parsed.process().and_then(|process| {
                                    self.store
                                        .verify_process_entry(id, &installed.version, process)
                                        .err()
                                })
                            }
                        }
                    },
                    Err(_) => Some(STORAGE),
                }
            };
            if let Some(reason) = reason {
                disabled.insert(id.clone(), reason);
            }
        }
        disabled
    }

    /// Kind lookup for the runtime commands, which must not use the active
    /// launch gate to serve a stop or status read.
    pub(super) fn installed_kind(&self, id: &str) -> Result<ModKind, &'static str> {
        self.state
            .mods
            .get(id)
            .map(|installed| installed.kind)
            .ok_or(NOT_FOUND)
    }

    /// Resolves one installed active v5 screens version to its validated ui
    /// declaration and package `ui/` root without touching the filesystem.
    /// "Active" is the same claimed activation the screen and process gates
    /// use: `Installed.active` and not in the disabled map, and safe mode
    /// suspends it. Full-bundle verification belongs to import, startup
    /// (`verify_installed`) and rollback; the protocol verifies each requested
    /// file's length and sha256 at serve time outside the host lock, and opens
    /// the root with O_NOFOLLOW plus every path component with
    /// `openat(O_NOFOLLOW)`.
    pub(super) fn active_ui_bundle(
        &self,
        id: &str,
        version: &str,
    ) -> Result<Option<(PathBuf, manifest::UiSpec)>, &'static str> {
        if self.safe_mode {
            return Ok(None);
        }
        let Some(installed) = self.state.mods.get(id) else {
            return Ok(None);
        };
        if installed.kind != ModKind::Screens
            || installed.version != version
            || !self.claimed_active(id, installed)
        {
            return Ok(None);
        }
        let Some(spec) = installed.ui_spec.clone() else {
            return Ok(None);
        };
        Ok(Some((self.store.package_dir(id, version).join("ui"), spec)))
    }

    pub(super) fn get_snapshot(&self) -> Snapshot {
        self.snapshot()
    }

    pub(super) fn list(&self) -> Snapshot {
        self.snapshot()
    }

    /// Per-tick gate for one started worker: the committed registry record and
    /// that worker's immutable launch identity only. The approved digest was
    /// verified when the executable was prepared, so a tick reads no package
    /// bytes under the lock, and a newer install or approval makes the old
    /// generation ineligible. Readiness is not authorization and stays separate.
    pub(super) fn launch_eligible(
        &self,
        id: &str,
        version: &str,
        capabilities: &[String],
        digest: &str,
    ) -> bool {
        let Some(installed) = self.state.mods.get(id) else {
            return false;
        };
        installed.kind == ModKind::Process
            && installed.version == version
            && installed.capabilities == capabilities
            && installed.digest == digest
            && !self.safe_mode
            && self.claimed_active(id, installed)
            && installed
                .capabilities
                .iter()
                .any(|capability| capability == "audio.frames")
            && self
                .check_grant(id, &installed.digest, installed.provenance.approval)
                .is_ok()
    }

    /// Read-only launch gate. Every failure that makes the installed process
    /// unusable as approved is `E_NOT_ACTIVE`; only an unknown id is
    /// `E_NOT_FOUND`. The caller must hold the serialized host access that owns
    /// this instance, so the registry cannot change between gate and launch.
    #[allow(dead_code)] // The I6b owner wires the launch seam.
    pub(super) fn launch_input(&self, id: &str) -> Result<LaunchInput, &'static str> {
        let installed = self.state.mods.get(id).ok_or(NOT_FOUND)?;
        if installed.kind != ModKind::Process {
            return Err(NOT_PROCESS);
        }
        if self.safe_mode {
            return Err(SAFE_MODE);
        }
        if !self.claimed_active(id, installed) {
            return Err(NOT_ACTIVE);
        }
        // A revoked or missing grant, a damaged package and capabilities that
        // no longer match the exact approved manifest are all the same refusal.
        self.check_grant(id, &installed.digest, installed.provenance.approval)
            .map_err(|_| NOT_ACTIVE)?;
        let bytes = self
            .store
            .package_bytes(id, &installed.version)
            .map_err(|_| NOT_ACTIVE)?;
        if import::sha256(&bytes) != installed.digest {
            return Err(NOT_ACTIVE);
        }
        let process = match manifest::validate_candidate(&bytes).map_err(|_| NOT_ACTIVE)? {
            manifest::ParsedManifest::Process(process) => process,
            // Only a v2 process manifest can supply a launch; a screens package
            // has no executable and is never launched as a contribution either.
            manifest::ParsedManifest::Contribution(_) | manifest::ParsedManifest::Screens(_) => {
                return Err(NOT_ACTIVE)
            }
        };
        if process.id != id
            || process.version.to_string() != installed.version
            || process.capabilities != installed.capabilities
        {
            return Err(NOT_ACTIVE);
        }
        Ok(LaunchInput {
            manifest: process,
            package_dir: self.store.package_dir(id, &installed.version),
            data_dir: self.store.data_dir(id),
            digest: installed.digest.clone(),
        })
    }

    /// Gate plus atomic prelaunch settings delivery. A failing write is
    /// `E_STORAGE` and must leave nothing launched. The caller holds the same
    /// serialized access; this method never mutates committed registry state.
    #[allow(dead_code)] // The I6b owner wires the launch seam.
    pub(super) fn prepare_launch(&self, id: &str) -> Result<LaunchInput, &'static str> {
        let input = self.launch_input(id)?;
        let installed = self.state.mods.get(id).ok_or(NOT_FOUND)?;
        self.store.write_launch_settings(
            &input.manifest.id,
            &input.manifest.settings,
            &installed.settings,
        )?;
        Ok(input)
    }

    /// Revalidates the installed package and returns the one screen its manifest
    /// declares, which is both the only addressable screen id and the source of
    /// the record bound. An explicit `screen_id` must match the declared id; an
    /// absent one resolves the one declared screen. The bytes are rechecked on
    /// every call exactly as `verify_installed` checks them at open, so a
    /// tampered package or registry digest can never serve records. A damaged
    /// package names its own failure — unreadable bytes, a digest that does not
    /// match the registry or a manifest that does not validate as the recorded
    /// kind — while an unknown id, an inactive or disabled mod and an undeclared
    /// screen id are the same non-disclosing answer.
    fn installed_screen(&self, id: &str, screen_id: Option<&str>) -> Result<Screen, &'static str> {
        self.installed_screens(id, screen_id).map(|screens| screens.screen)
    }

    fn installed_screens(&self, id: &str, screen_id: Option<&str>) -> Result<manifest::ScreensManifest, &'static str> {
        // Safe mode is inspecting, not serving mod data: every record accessor,
        // read or write, refuses before a byte is read. It is host-wide state
        // and already public in the projection, so answering it before the id
        // check discloses nothing about any one mod.
        if self.safe_mode {
            return Err(SAFE_MODE);
        }
        let installed = self.state.mods.get(id).ok_or(NOT_FOUND)?;
        // Only a screens package has a screen at all, and its kind is already
        // public in the projection, so naming this refusal discloses nothing.
        if installed.kind != ModKind::Screens {
            return Err(NOT_SCREEN);
        }
        if !self.claimed_active(id, installed) {
            return Err(NOT_FOUND);
        }
        let bytes = self.store.package_bytes(id, &installed.version)?;
        if import::sha256(&bytes) != installed.digest {
            return Err(DIGEST);
        }
        let parsed = manifest::validate_candidate(&bytes).map_err(|_| SCHEMA)?;
        // A tampered registry kind must not change which manifest is trusted.
        if parsed.kind() != installed.kind {
            return Err(SCHEMA);
        }
        match parsed {
            manifest::ParsedManifest::Screens(screens)
                if screen_id.is_none_or(|declared| screens.screen.id() == declared) =>
            {
                Ok(screens)
            }
            _ => Err(NOT_FOUND),
        }
    }

    /// Same order/errors as `installed_screen`, plus the exact v4 capability pair and grant.
    fn installed_companion_manifest(&self, id: &str, screen_id: &str) -> Result<manifest::ScreensManifest, &'static str> {
        let screens = self.installed_screens(id, Some(screen_id))?;
        let installed = self.state.mods.get(id).ok_or(NOT_FOUND)?;
        let both = screens.capabilities.len() == 2
            && screens.capabilities.iter().any(|cap| cap == "ui.screens")
            && screens.capabilities.iter().any(|cap| cap == "companion.profile");
        if !both || screens.capabilities != installed.capabilities { return Err(CAPABILITY); }
        self.check_grant(id, &installed.digest, installed.provenance.approval)?;
        Ok(screens)
    }

    /// One `installed_screen` validation for both the declaration and its stored
    /// document: the IPC read needs both, and validating twice would re-read and
    /// re-hash the package. The bound handed to the store is the screen's
    /// declared `maxRecords`, so a document over a lowered bound is reported as
    /// incompatible, never truncated.
    pub(super) fn load_records_with_screen(
        &self,
        id: &str,
        screen_id: Option<&str>,
    ) -> Result<(Screen, RecordsLoad), &'static str> {
        let screen = self.installed_screen(id, screen_id)?;
        let load = self
            .store
            .load_records(id, screen.id(), screen.max_records())?;
        Ok((screen, load))
    }

    /// The document alone, for the host tests that do not need the declaration.
    /// The IPC read validates once through `load_records_with_screen`, so this
    /// has no production caller and is not built outside tests.
    #[cfg(test)]
    pub(super) fn load_records(
        &self,
        id: &str,
        screen_id: &str,
    ) -> Result<RecordsLoad, &'static str> {
        self.load_records_with_screen(id, Some(screen_id))
            .map(|(_, load)| load)
    }

    /// Writes the next revision of one screen document. Documents carry their
    /// own revision, so this never takes part in the registry `guard` and never
    /// moves `State::revision`; a document the store refuses stays on disk.
    #[allow(dead_code)] // test seeding only (no production caller)
    pub(super) fn save_records(
        &mut self,
        id: &str,
        screen_id: &str,
        expected_revision: u64,
        document: &RecordsDocument,
    ) -> Result<u64, &'static str> {
        let screen = self.installed_screen(id, Some(screen_id))?;
        self.store.save_records(
            id,
            screen.id(),
            screen.max_records(),
            expected_revision,
            document,
        )
    }

    /// The current document of a validated screen. An absent file is the empty
    /// pre-write state; an unreadable or incompatible one is refused, so no
    /// write can silently replace a document it could not read.
    fn record_document(&self, id: &str, screen: &Screen) -> Result<RecordsDocument, &'static str> {
        match self
            .store
            .load_records(id, screen.id(), screen.max_records())?
        {
            RecordsLoad::Missing => Ok(records::empty()),
            RecordsLoad::Loaded(document) => Ok(document),
            RecordsLoad::Incompatible(_) => Err(DATA_INCOMPATIBLE),
        }
    }

    /// Creates one record from exactly `values`. The validated manifest must
    /// declare `create`, the expected revision must match the stored document
    /// and every declared rule is judged before the one atomic write.
    pub(super) fn create_record(
        &mut self,
        id: &str,
        screen_id: &str,
        expected_revision: u64,
        values: BTreeMap<String, Value>,
    ) -> Result<RecordWrite, &'static str> {
        let screen = self.installed_screen(id, Some(screen_id))?;
        if !screen.allows(Action::Create) {
            return Err(ACTION_UNDECLARED);
        }
        let mut document = self.record_document(id, &screen)?;
        // The store fences again under its lock; this earlier check keeps a
        // stale write from being judged against a document it never saw.
        if document.revision != expected_revision {
            return Err(REVISION);
        }
        let record = records::create(&screen, &mut document, values)?;
        let revision = self.store.save_records(
            id,
            screen.id(),
            screen.max_records(),
            expected_revision,
            &document,
        )?;
        Ok(RecordWrite {
            id: record,
            revision,
        })
    }

    /// Replaces the whole value set of one stored record, under the same gates
    /// and fence as `create_record`.
    pub(super) fn edit_record(
        &mut self,
        id: &str,
        screen_id: &str,
        expected_revision: u64,
        record_id: &str,
        values: BTreeMap<String, Value>,
    ) -> Result<RecordWrite, &'static str> {
        let screen = self.installed_screen(id, Some(screen_id))?;
        if !screen.allows(Action::Edit) {
            return Err(ACTION_UNDECLARED);
        }
        let mut document = self.record_document(id, &screen)?;
        if document.revision != expected_revision {
            return Err(REVISION);
        }
        records::edit(&screen, &mut document, record_id, values)?;
        let revision = self.store.save_records(
            id,
            screen.id(),
            screen.max_records(),
            expected_revision,
            &document,
        )?;
        Ok(RecordWrite {
            id: record_id.to_owned(),
            revision,
        })
    }

    /// Removes one stored record under the same gates and fence as
    /// `create_record`. The selection is cleared only when it named the removed
    /// record, and the persisted id counter is never lowered, so a removed id is
    /// never issued again.
    pub(super) fn delete_record(
        &mut self,
        id: &str,
        screen_id: &str,
        expected_revision: u64,
        record_id: &str,
    ) -> Result<RecordWrite, &'static str> {
        let screen = self.installed_screen(id, Some(screen_id))?;
        if !screen.allows(Action::Delete) {
            return Err(ACTION_UNDECLARED);
        }
        let mut document = self.record_document(id, &screen)?;
        if document.revision != expected_revision {
            return Err(REVISION);
        }
        records::delete(&mut document, record_id)?;
        let revision = self.store.save_records(
            id,
            screen.id(),
            screen.max_records(),
            expected_revision,
            &document,
        )?;
        Ok(RecordWrite {
            id: record_id.to_owned(),
            revision,
        })
    }

    /// Stores one stored record id as the selection of this mod's own document,
    /// under the same gates and fence as `create_record`. Nothing outside that
    /// document takes part in a select.
    pub(super) fn select_record(
        &mut self,
        id: &str,
        screen_id: &str,
        expected_revision: u64,
        record_id: &str,
    ) -> Result<RecordWrite, &'static str> {
        let screen = self.installed_screen(id, Some(screen_id))?;
        if !screen.allows(Action::Select) {
            return Err(ACTION_UNDECLARED);
        }
        let mut document = self.record_document(id, &screen)?;
        if document.revision != expected_revision {
            return Err(REVISION);
        }
        records::select(&mut document, record_id)?;
        let revision = self.store.save_records(
            id,
            screen.id(),
            screen.max_records(),
            expected_revision,
            &document,
        )?;
        Ok(RecordWrite {
            id: record_id.to_owned(),
            revision,
        })
    }

    #[cfg(test)]
    pub(super) fn apply_companion_snapshot(&mut self, id: &str, screen_id: &str, expected_revision: u64, record_id: &str) -> Result<(), &'static str> {
        self.apply_companion_snapshot_with_takeover(id, screen_id, expected_revision, record_id, false, None, None)
    }

    /// Persists one applied snapshot from the selected record of a validated v4
    /// package; refusals leave snapshot, records, revisions and settings untouched.
    pub(super) fn apply_companion_snapshot_with_takeover(&mut self, id: &str, screen_id: &str, expected_revision: u64, record_id: &str, takeover: bool, expected_owner: Option<&str>, expected_applied_revision: Option<u64>) -> Result<(), &'static str> {
        let screens = self.installed_companion_manifest(id, screen_id)?;
        let installed = self.state.mods.get(id).ok_or(NOT_FOUND)?.clone();
        let document = self.record_document(id, &screens.screen)?;
        if document.revision != expected_revision { return Err(REVISION); }
        let record = document.records.iter().find(|record| record.id == record_id).ok_or(RECORD_MISSING)?;
        if document.selection.as_deref() != Some(record_id) { return Err(RECORD_SELECTION); }
        validate_record(&screens.screen, &record.values)?;
        let snapshot = build_companion_snapshot(id, &installed, &screens, record_id, document.revision, &record.values)?;
        let previous = self.store.load_applied_snapshot();
        self.companion_owner_gate(&previous, id, takeover)?;
        if !takeover && (expected_owner.is_some() || expected_applied_revision.is_some()) {
            return Err(CONFLICT);
        }
        if takeover && !companion_takeover_matches(&previous, expected_owner, expected_applied_revision) {
            return Err(CONFLICT);
        }
        if self.turn_active() {
            let baseline = match &previous {
                AppliedSnapshotState::Absent => AppliedBaseline::Absent,
                AppliedSnapshotState::Valid(snapshot) => AppliedBaseline::Valid { owner: snapshot.owner.id.clone(), applied_revision: snapshot.applied_revision },
                _ => return Err(STORAGE),
            };
            self.pending_choice = Some(PendingCompanionChoice::Apply(PendingApply {
                snapshot,
                baseline,
                takeover,
                expected_owner: expected_owner.map(str::to_owned),
                expected_applied_revision,
            }));
            return Ok(());
        }
        match self.store.write_applied_snapshot(&snapshot) {
            Ok(()) => { self.pending_choice = None; self.stale_snapshot_revision.set(None); Ok(()) }
            // R3-001: compare the re-read with the captured previous state.
            Err(error) => {
                let after = self.store.load_applied_snapshot();
                Err(companion_apply_error(&previous, error, after))
            }
        }
    }

    /// One owner: Absent/same-owner writable; a different owner needs deliberate
    /// `takeover` (after every gate) and invalid stored state is always STORAGE.
    fn companion_owner_gate(&self, state: &AppliedSnapshotState, id: &str, takeover: bool) -> Result<(), &'static str> {
        match state {
            AppliedSnapshotState::Absent => Ok(()),
            AppliedSnapshotState::Valid(current) if current.owner.id == id || takeover => Ok(()),
            AppliedSnapshotState::Valid(_) => Err(CONFLICT),
            _ => Err(STORAGE),
        }
    }

    /// Explicit owner-agnostic Clear; refuses in safe mode and never touches records/settings/registry.
    pub(super) fn clear_companion_snapshot(&mut self) -> Result<(), &'static str> {
        if self.safe_mode { return Err(SAFE_MODE); }
        if self.turn_active() {
            self.pending_choice = Some(PendingCompanionChoice::Clear);
            return Ok(());
        }
        let previous = self.store.load_applied_snapshot();
        match self.store.clear_applied_snapshot() {
            Ok(()) => { self.pending_choice = None; self.stale_snapshot_revision.set(None); Ok(()) }
            Err(error) => {
                let after = self.store.load_applied_snapshot();
                Err(companion_clear_error(&previous, error, after))
            }
        }
    }

    /// Eagerly clears only a valid snapshot owned by `id`; absent and other-owner
    /// state are untouched, while every non-attributable state is `E_UNCERTAIN`.
    fn invalidate_companion_snapshot_owned(&self, id: &str) -> Result<(), &'static str> {
        let result = match self.store.load_applied_snapshot() {
            AppliedSnapshotState::Absent => Ok(()),
            AppliedSnapshotState::Valid(snapshot) if snapshot.owner.id != id => return Ok(()),
            AppliedSnapshotState::Valid(_) => self.store.clear_applied_snapshot(),
            _ => Err(UNCERTAIN),
        };
        if result.is_ok() {
            self.stale_snapshot_revision.set(None);
        }
        result
    }

    /// Purge invalidation: non-attributable snapshots still abort, while a
    /// counter bump failure must not block the snapshot removal.
    fn invalidate_companion_snapshot_owned_best_effort(&self, id: &str) -> Result<(), &'static str> {
        let result = match self.store.load_applied_snapshot() {
            AppliedSnapshotState::Absent => Ok(()),
            AppliedSnapshotState::Valid(snapshot) if snapshot.owner.id != id => return Ok(()),
            AppliedSnapshotState::Valid(_) => self.store.clear_applied_snapshot_best_effort(),
            _ => Err(UNCERTAIN),
        };
        if result.is_ok() {
            self.stale_snapshot_revision.set(None);
        }
        result
    }

    /// Clears only an owner snapshot when the post-commit identity differs from
    /// the `digest`/`capabilities` captured before the commit.
    fn invalidate_companion_snapshot_if_changed(&self, id: &str, digest: &str, capabilities: &[String]) -> Result<(), &'static str> {
        if self.state.mods.get(id).is_none_or(|after| after.digest != digest || !same_capabilities(&after.capabilities, capabilities)) {
            self.invalidate_companion_snapshot_owned(id)?;
        }
        Ok(())
    }

    /// Startup restore: safe mode, absence and unreadable state never read
    /// records or touch the registry; only a revalidated owner snapshot restores.
    /// `E_SNAPSHOT_STALE` covers every revalidation rejection of a readable
    /// snapshot: owner, manifest/trust/grant, digest, provenance, capabilities.
    pub(super) fn restore_companion_snapshot(&self) -> RestoreOutcome {
        if self.safe_mode { return RestoreOutcome::Base; }
        let snapshot = match self.store.load_applied_snapshot() {
            AppliedSnapshotState::Absent => return RestoreOutcome::Base,
            AppliedSnapshotState::Valid(snapshot) => snapshot,
            AppliedSnapshotState::Empty => return RestoreOutcome::BaseWithWarning("E_SNAPSHOT_EMPTY"),
            AppliedSnapshotState::Corrupt => return RestoreOutcome::BaseWithWarning("E_SNAPSHOT_JSON"),
            AppliedSnapshotState::Unreadable => return RestoreOutcome::BaseWithWarning("E_SNAPSHOT_UNREADABLE"),
            AppliedSnapshotState::Oversized => return RestoreOutcome::BaseWithWarning("E_SNAPSHOT_LIMIT"),
            AppliedSnapshotState::UnknownKey => return RestoreOutcome::BaseWithWarning("E_SNAPSHOT_UNKNOWN_KEY"),
            AppliedSnapshotState::InvalidSchema => return RestoreOutcome::BaseWithWarning("E_SNAPSHOT_SCHEMA"),
        };
        let valid = self.state.mods.get(&snapshot.owner.id).is_some_and(|installed| {
            self.installed_companion_manifest(&snapshot.owner.id, &snapshot.source.screen).is_ok()
                && snapshot.owner.digest == installed.digest
                && snapshot.owner.provenance == installed.provenance.approval
                && same_capabilities(&snapshot.owner.capabilities, &installed.capabilities)
        });
        if !valid {
            let _ = self.store.clear_applied_snapshot();
            self.stale_snapshot_revision.set(self.store.effective_companion_revision().ok());
            return RestoreOutcome::BaseWithWarning("E_SNAPSHOT_STALE");
        }
        self.stale_snapshot_revision.set(None);
        RestoreOutcome::Restored(snapshot)
    }

    /// Monotonic effective companion revision: the max of the persisted counter
    /// and a valid snapshot's applied revision; reading never writes.
    pub(super) fn effective_companion_revision(&self) -> Result<u64, &'static str> {
        self.store.effective_companion_revision()
    }

    /// Effective read for the trusted windows: one restore validation, the
    /// current revision and the pending choice under the caller's lock. It
    /// exposes only typed roles; source identity, digest and raw records stay
    /// host-private.
    pub(super) fn companion_read(&self) -> Result<CompanionRead, &'static str> {
        let outcome = self.restore_companion_snapshot();
        let revision = self.effective_companion_revision()?;
        let mut warning = match &outcome {
            RestoreOutcome::BaseWithWarning(code) => Some(companion_warning(code)?),
            _ => None,
        };
        if let Some(stale_revision) = self.stale_snapshot_revision.get() {
            if self.safe_mode || stale_revision != revision {
                self.stale_snapshot_revision.set(None);
            } else if warning.is_none() {
                warning = Some(CompanionWarning::SnapshotStale);
            }
        }
        let applied = match outcome {
            RestoreOutcome::Restored(snapshot) => Some(snapshot),
            _ => None,
        };
        let pending = match self.pending_companion_choice() {
            Some(PendingCompanionChoice::Apply(_)) => Some(CompanionPending::Apply),
            Some(PendingCompanionChoice::Clear) => Some(CompanionPending::Clear),
            None => None,
        };
        Ok(CompanionRead { revision, applied, warning, pending })
    }

    /// Current committed capabilities for re-consent comparison before an update.
    pub(super) fn current_capabilities(&self, id: &str) -> Option<Vec<String>> {
        self.state
            .mods
            .get(id)
            .map(|installed| installed.capabilities.clone())
    }

    /// Records the integration's clean shutdown. Callers ignore errors.
    pub(super) fn mark_clean(&self) -> Result<(), &'static str> {
        self.store.mark_clean()
    }

    /// The integration records a clean run only after every worker was reaped.
    /// A test that asked for an unclean run keeps its marker.
    #[allow(dead_code)] // I6b-1b shutdown calls this after a confirmed stop_all.
    pub(super) fn finish(&self, reaps_confirmed: bool) {
        if !reaps_confirmed {
            return;
        }
        #[cfg(test)]
        if !self.clean_on_drop {
            return;
        }
        let _ = self.mark_clean();
    }

    #[cfg(test)]
    pub(super) fn fail_after_rename(&self) {
        self.store.fail_after_rename();
    }

    #[cfg(test)]
    pub(super) fn fail_companion_snapshot_after_rename(&self) { self.store.fail_snapshot_after_rename(); }

    #[cfg(test)]
    pub(super) fn fail_companion_snapshot_clear_sync(&self) { self.store.fail_snapshot_clear_sync(); }

    #[cfg(test)]
    pub(super) fn leave_run_marker(&mut self) {
        self.clean_on_drop = false;
    }

    fn snapshot(&self) -> Snapshot {
        let mods = self
            .state
            .mods
            .iter()
            .map(|(id, installed)| ModView {
                id: id.clone(),
                version: installed.version.clone(),
                kind: installed.kind,
                active: self.effective_active(id, installed),
                capabilities: installed.capabilities.clone(),
                settings: sanitize(&installed.schema, &installed.settings),
                settings_schema: installed.schema.clone(),
                disabled: self.disabled.get(id).map(|reason| (*reason).to_owned()),
                provenance: installed.provenance.clone(),
                process: None,
                ui_entry: installed.ui_entry.clone(),
            })
            .collect();
        Snapshot {
            revision: self.state.revision,
            mods,
            bubble: self.bubble_view(),
        }
    }

    fn effective_active(&self, id: &str, installed: &Installed) -> bool {
        self.claimed_active(id, installed) && !self.safe_mode
    }

    /// An activation that still holds a claim: requested and not disabled. Safe
    /// mode only suspends the effect, so it must not consume the requested state.
    fn claimed_active(&self, id: &str, installed: &Installed) -> bool {
        installed.active && !self.disabled.contains_key(id)
    }

    /// Resolved global policy: the effective owner's mode setting, else observe.
    fn bubble_view(&self) -> BubbleView {
        let owner =
            self.state.mods.iter().find(|(id, installed)| {
                installed.exclusive && self.effective_active(id, installed)
            });
        match owner {
            Some((id, installed)) => {
                // Resolve from sanitized settings, never from raw registry values.
                let settings = sanitize(&installed.schema, &installed.settings);
                BubbleView {
                    owner: Some(id.clone()),
                    mode: installed
                        .bubble
                        .as_ref()
                        .and_then(|bubble| settings.get(&bubble.mode_setting))
                        .and_then(Value::as_str)
                        .map(str::to_owned)
                        .unwrap_or_else(|| DEFAULT_MODE.to_owned()),
                }
            }
            None => BubbleView {
                owner: None,
                mode: DEFAULT_MODE.to_owned(),
            },
        }
    }

    /// Another usable committed active owner of the fixed exclusive key, if any.
    fn conflicting_owner(&self, id: &str) -> Option<&str> {
        self.state.mods.iter().find_map(|(other, installed)| {
            (other != id && installed.exclusive && self.claimed_active(other, installed))
                .then_some(other.as_str())
        })
    }

    fn guard(&self, expected_revision: u64) -> Result<(), &'static str> {
        if !self.writable {
            return Err(STORAGE);
        }
        if expected_revision == self.state.revision {
            Ok(())
        } else {
            Err(CONFLICT)
        }
    }

    fn commit(&mut self, mut next: State) -> Result<Snapshot, &'static str> {
        next.revision = self.state.revision + 1;
        if let Err(error) = self.store.commit(&next) {
            // A failed commit may still be visible after the rename. Adopt the
            // committed state so a later write can never clobber it.
            match self.store.load::<State>() {
                Ok(state) => self.state = state.unwrap_or_default(),
                Err(_) => self.writable = false,
            }
            return Err(error);
        }
        self.state = next;
        Ok(self.snapshot())
    }

    /// The registry commit is authoritative and comes first, so a failed commit
    /// can never replace preserved data. The settings file is a derived mirror:
    /// once the registry is committed, a mirror failure must not turn the
    /// transition into an error. Startup repairs the mirror from the registry.
    fn commit_with_settings(
        &mut self,
        next: State,
        id: &str,
        settings: &BTreeMap<String, Value>,
    ) -> Result<Snapshot, &'static str> {
        let snapshot = self.commit(next)?;
        let _ = self.store.write_settings(id, settings);
        Ok(snapshot)
    }

    /// An explicit approval of these exact bytes, or an unrevoked curated pin,
    /// is required. Revocation is durable per exact-byte digest.
    fn check_grant(&self, id: &str, digest: &str, kind: ApprovalKind) -> Result<(), &'static str> {
        if self
            .state
            .approvals
            .get(id)
            .is_some_and(|approval| approval.digest == digest)
        {
            return Ok(());
        }
        let revoked = self
            .state
            .revocations
            .get(id)
            .is_some_and(|digests| digests.contains(digest));
        if !revoked && kind == ApprovalKind::CuratedPin {
            return Ok(());
        }
        Err(TRUST)
    }

    fn place(&self, candidate: &Candidate) -> Result<(), &'static str> {
        let id = candidate.manifest.id();
        let version = candidate.manifest.version().to_string();
        match candidate.manifest.kind() {
            // Only a process package carries an executable the host must verify.
            ModKind::Process => {
                let entry = candidate.entry.as_ref().ok_or("E_ENTRY")?;
                self.store
                    .place_process_package(id, &version, &candidate.bytes, entry)
            }
            // A screens package is its manifest only; there is no entry to verify
            // and the registry keeps it as its own kind, never a contribution.
            ModKind::Contribution | ModKind::Screens => {
                if let Some(ui) = candidate.ui.as_ref() {
                    self.store
                        .place_ui_package(id, &version, &candidate.bytes, ui)
                } else {
                    self.store.place_package(id, &version, &candidate.bytes)
                }
            }
        }
    }

    #[allow(dead_code)]
    pub(super) fn approve_import(
        &mut self,
        input: &Path,
        imported_at: u64,
        expected_revision: u64,
    ) -> Result<Snapshot, &'static str> {
        self.approve_import_checked(input, imported_at, expected_revision, None)
    }

    /// Approval can be bound to a previewed digest, so bytes that changed
    /// between consent and commit are never approved.
    pub(super) fn approve_import_checked(
        &mut self,
        input: &Path,
        imported_at: u64,
        expected_revision: u64,
        expected_digest: Option<&str>,
    ) -> Result<Snapshot, &'static str> {
        self.guard(expected_revision)?;
        let candidate = Candidate::read(input)?;
        require_digest(&candidate, expected_digest)?;
        let id = candidate.manifest.id().to_owned();
        let mut next = self.state.clone();
        next.approvals.insert(
            id.clone(),
            Approval {
                digest: candidate.digest.clone(),
                source: LOCAL_SOURCE.to_owned(),
                imported_at,
            },
        );
        if let Some(digests) = next.revocations.get_mut(&id) {
            digests.remove(&candidate.digest);
            if digests.is_empty() {
                next.revocations.remove(&id);
            }
        }
        self.commit(next)
    }

    #[allow(dead_code)]
    pub(super) fn install(
        &mut self,
        input: &Path,
        imported_at: u64,
        expected_revision: u64,
    ) -> Result<Snapshot, &'static str> {
        self.install_checked(input, imported_at, expected_revision, None)
    }

    pub(super) fn install_checked(
        &mut self,
        input: &Path,
        imported_at: u64,
        expected_revision: u64,
        expected_digest: Option<&str>,
    ) -> Result<Snapshot, &'static str> {
        self.guard(expected_revision)?;
        let candidate = Candidate::read(input)?;
        require_digest(&candidate, expected_digest)?;
        let kind = candidate.manifest.kind();
        let id = candidate.manifest.id().to_owned();
        if self.state.mods.contains_key(&id) {
            return Err(CONFLICT);
        }
        let grant = trust::check(
            &candidate,
            &self.pins,
            self.state.approvals.get(&id),
            None,
            false,
        )?;
        let preserved = self.store.load_settings(&id)?.unwrap_or_default();
        let settings = sanitize(candidate.manifest.settings(), &preserved);
        let contribution = candidate.manifest.contribution();
        self.place(&candidate)?;
        let mut next = self.state.clone();
        next.mods.insert(
            id.clone(),
            Installed {
                version: candidate.manifest.version().to_string(),
                digest: candidate.digest.clone(),
                kind,
                active: false,
                provenance: provenance(&candidate, grant, imported_at),
                capabilities: candidate.manifest.capabilities().to_vec(),
                exclusive: contribution.is_some_and(exclusive),
                bubble: contribution.and_then(bubble),
                schema: candidate.manifest.settings().clone(),
                settings: settings.clone(),
                ui_entry: candidate.manifest.ui().map(|ui| ui.entry.clone()),
                ui_spec: candidate.manifest.ui().cloned(),
                previous: None,
            },
        );
        let committed = self.commit_with_settings(next, &id, &settings);
        self.invalidate_pending_if_visible(&id, expected_revision, false, |state| state.mods.get(id.as_str()).is_some_and(|record| !record.active && record.digest == candidate.digest));
        committed?;
        self.disabled.remove(&id);
        self.invalidate_companion_snapshot_owned(&id).map_err(|_| UNCERTAIN)?;
        Ok(self.snapshot())
    }

    #[allow(clippy::too_many_arguments)]
    #[allow(dead_code)]
    pub(super) fn update(
        &mut self,
        input: &Path,
        imported_at: u64,
        expected_revision: u64,
        capability_consent: bool,
    ) -> Result<Snapshot, &'static str> {
        self.update_checked(
            input,
            imported_at,
            expected_revision,
            None,
            capability_consent,
            |_| Ok(()),
        )
    }

    /// The caller may bind the update to the previewed digest so capability
    /// consent cannot authorize different bytes at commit time.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn update_checked(
        &mut self,
        input: &Path,
        imported_at: u64,
        expected_revision: u64,
        expected_digest: Option<&str>,
        capability_consent: bool,
        stop_process: impl FnOnce(&str) -> Result<(), &'static str>,
    ) -> Result<Snapshot, &'static str> {
        self.guard(expected_revision)?;
        let candidate = Candidate::read(input)?;
        let kind = candidate.manifest.kind();
        let id = candidate.manifest.id().to_owned();
        // v0 deliberately has no cross-kind migration in either direction. This
        // decision precedes the digest check, trust and placement, so a same-id
        // kind change is always E_SCHEMA and never writes bytes.
        if self
            .state
            .mods
            .get(&id)
            .is_some_and(|installed| installed.kind != kind)
        {
            return Err(SCHEMA);
        }
        require_digest(&candidate, expected_digest)?;
        let installed = self.state.mods.get(&id).ok_or(NOT_FOUND)?.clone();
        let current = Version::parse(&installed.version).map_err(|_| STORAGE)?;
        if !candidate
            .manifest
            .version()
            .cmp_precedence(&current)
            .is_gt()
        {
            return Err(CONFLICT);
        }
        let contribution = candidate.manifest.contribution();
        let claimed_active = self.claimed_active(&id, &installed);
        if claimed_active && contribution.is_some_and(exclusive) {
            if self.conflicting_owner(&id).is_some() {
                return Err(CONFLICT);
            }
        }
        let grant = trust::check(
            &candidate,
            &self.pins,
            self.state.approvals.get(&id),
            Some(&installed.capabilities),
            capability_consent,
        )?;
        let settings = sanitize(candidate.manifest.settings(), &installed.settings);
        // Do not replace a process package while its old worker still runs.
        if kind == ModKind::Process {
            stop_process(&id)?;
        }
        self.place(&candidate)?;
        let previous = Prior::capture(&installed);
        let mut next = self.state.clone();
        next.mods.insert(
            id.clone(),
            Installed {
                version: candidate.manifest.version().to_string(),
                digest: candidate.digest.clone(),
                kind,
                active: claimed_active,
                provenance: provenance(&candidate, grant, imported_at),
                capabilities: candidate.manifest.capabilities().to_vec(),
                exclusive: contribution.is_some_and(exclusive),
                bubble: contribution.and_then(bubble),
                schema: candidate.manifest.settings().clone(),
                settings: settings.clone(),
                ui_entry: candidate.manifest.ui().map(|ui| ui.entry.clone()),
                ui_spec: candidate.manifest.ui().cloned(),
                previous: Some(previous),
            },
        );
        let before = self.state.mods.get(&id).ok_or(NOT_FOUND)?;
        let (before_digest, before_capabilities) = (before.digest.clone(), before.capabilities.clone());
        let committed = self.commit_with_settings(next, &id, &settings);
        let invalidated = self.invalidate_companion_snapshot_if_changed(&id, &before_digest, &before_capabilities);
        self.invalidate_pending_companion_choice_if_changed(&id, &before_digest, &before_capabilities);
        match committed {
            Ok(_) => {
                self.disabled.remove(&id);
                invalidated.map_err(|_| UNCERTAIN)?;
                Ok(self.snapshot())
            }
            Err(error) => match invalidated { Ok(()) => Err(error), Err(_) => Err(UNCERTAIN) },
        }
    }

    pub(super) fn set_settings(
        &mut self,
        id: &str,
        updates: BTreeMap<String, Value>,
        expected_revision: u64,
    ) -> Result<Snapshot, &'static str> {
        self.guard(expected_revision)?;
        let installed = self.state.mods.get(id).ok_or(NOT_FOUND)?;
        if updates.is_empty() {
            return Ok(self.snapshot());
        }
        if updates.iter().any(|(key, value)| {
            !installed
                .schema
                .get(key)
                .is_some_and(|field| field.accepts(value))
        }) {
            return Err(SCHEMA);
        }
        let mut settings = sanitize(&installed.schema, &installed.settings);
        settings.extend(updates);
        let mut next = self.state.clone();
        if let Some(record) = next.mods.get_mut(id) {
            record.settings = settings.clone();
        }
        self.commit_with_settings(next, id, &settings)
    }

    pub(super) fn activate(
        &mut self,
        id: &str,
        expected_revision: u64,
    ) -> Result<Snapshot, &'static str> {
        self.guard(expected_revision)?;
        let installed = self.state.mods.get(id).ok_or(NOT_FOUND)?.clone();
        if let Some(reason) = self.disabled.get(id).copied() {
            return Err(reason);
        }
        if self.safe_mode {
            return Err(SAFE_MODE);
        }
        self.check_grant(id, &installed.digest, installed.provenance.approval)?;
        if installed.active {
            return Ok(self.snapshot());
        }
        if installed.exclusive && self.conflicting_owner(id).is_some() {
            return Err(CONFLICT);
        }
        let mut next = self.state.clone();
        if installed.exclusive {
            // No usable owner conflicts. Release disabled owners in the same
            // commit so repairing their packages cannot revive their claims.
            for record in next.mods.values_mut().filter(|record| record.exclusive) {
                record.active = false;
            }
        }
        if let Some(record) = next.mods.get_mut(id) {
            record.active = true;
        }
        let committed = self.commit(next);
        self.invalidate_pending_if_visible(id, expected_revision, false, |state| state.mods.get(id).is_some_and(|record| record.active));
        let snapshot = committed?;
        self.invalidate_companion_snapshot_owned(id).map_err(|_| UNCERTAIN)?;
        Ok(snapshot)
    }

    pub(super) fn deactivate(
        &mut self,
        id: &str,
        expected_revision: u64,
    ) -> Result<Snapshot, &'static str> {
        self.deactivate_checked(id, expected_revision, || Ok(()))
    }

    /// The hook runs after every fail-closed check and before the commit, so a
    /// failed process stop blocks the transition and an `expectedRevision`
    /// conflict never stops a process.
    pub(super) fn deactivate_checked(
        &mut self,
        id: &str,
        expected_revision: u64,
        before_commit: impl FnOnce() -> Result<(), &'static str>,
    ) -> Result<Snapshot, &'static str> {
        self.guard(expected_revision)?;
        let installed = self.state.mods.get(id).ok_or(NOT_FOUND)?;
        if !installed.active {
            self.invalidate_pending_companion_choice(id, true);
            self.invalidate_companion_snapshot_owned(id).map_err(|_| UNCERTAIN)?;
            return Ok(self.snapshot());
        }
        // I6b: stop and reap the running process and release its leases here,
        // before the registry commit; a failed stop blocks the transition.
        before_commit()?;
        let mut next = self.state.clone();
        if let Some(record) = next.mods.get_mut(id) {
            record.active = false;
        }
        let committed = self.commit(next);
        self.invalidate_pending_if_visible(id, expected_revision, true, |state| state.mods.get(id).is_some_and(|record| !record.active));
        let snapshot = committed?;
        self.invalidate_companion_snapshot_owned(id).map_err(|_| UNCERTAIN)?;
        Ok(snapshot)
    }

    #[cfg(test)]
    pub(super) fn rollback(
        &mut self,
        id: &str,
        expected_revision: u64,
    ) -> Result<Snapshot, &'static str> {
        self.rollback_checked(id, expected_revision, || Ok(()))
    }

    /// Restores the retained prior version only when its settings schema matches
    /// the current one and any process worker has stopped.
    pub(super) fn rollback_checked(
        &mut self,
        id: &str,
        expected_revision: u64,
        stop_process: impl FnOnce() -> Result<(), &'static str>,
    ) -> Result<Snapshot, &'static str> {
        self.guard(expected_revision)?;
        let installed = self.state.mods.get(id).ok_or(NOT_FOUND)?.clone();
        let prior = installed.previous.clone().ok_or(ROLLBACK)?;
        if !manifest::valid_id(id) || !valid_version(&prior.version) {
            return Err(STORAGE);
        }
        let bytes = self.store.package_bytes(id, &prior.version)?;
        if import::sha256(&bytes) != prior.digest {
            return Err("E_DIGEST");
        }
        let prior_manifest = manifest::validate_candidate(&bytes).map_err(|_| ROLLBACK)?;
        // A tampered registry must not restore a different kind of mod.
        if prior_manifest.kind() != installed.kind || prior_manifest.kind() != prior.kind {
            return Err(SCHEMA);
        }
        // A tampered registry must not restore capabilities the prior package never declared.
        if !same_capabilities(prior_manifest.capabilities(), &prior.capabilities) {
            return Err(STORAGE);
        }
        let prior_contribution = prior_manifest.contribution();
        if prior_manifest.settings() != &prior.schema
            || prior_contribution.is_some_and(exclusive) != prior.exclusive
            || prior_contribution.and_then(bubble) != prior.bubble
            || prior_manifest.ui().map(|ui| ui.entry.as_str()) != prior.ui_entry.as_deref()
            || prior_manifest.ui() != prior.ui_spec.as_ref()
        {
            return Err(STORAGE);
        }
        // Verify the stored entry now; a bad prior package cannot be restored.
        if let Some(process) = prior_manifest.process() {
            self.store
                .verify_process_entry(id, &prior.version, process)?;
        }
        // A v5 prior restores only when its stored ui bundle still verifies.
        if let Some(ui) = prior_manifest.ui() {
            import::verify_ui_bundle(
                &self.store.package_dir(id, &prior.version),
                ui,
            )?;
        }
        if prior.schema != installed.schema {
            return Err(ROLLBACK);
        }
        let claimed_active = self.claimed_active(id, &installed)
            && self
                .check_grant(id, &prior.digest, prior.provenance.approval)
                .is_ok();
        if claimed_active && prior.exclusive && self.conflicting_owner(id).is_some() {
            return Err(CONFLICT);
        }
        let settings = sanitize(&prior.schema, &prior.settings);
        if installed.kind == ModKind::Process {
            stop_process()?;
        }
        let replaced = Prior::capture(&installed);
        let mut next = self.state.clone();
        next.mods.insert(
            id.to_owned(),
            Installed {
                version: prior.version,
                digest: prior.digest,
                kind: prior.kind,
                active: claimed_active,
                provenance: prior.provenance,
                capabilities: prior.capabilities,
                exclusive: prior.exclusive,
                bubble: prior.bubble,
                schema: prior.schema,
                settings: settings.clone(),
                ui_entry: prior.ui_entry,
                ui_spec: prior.ui_spec,
                previous: Some(replaced),
            },
        );
        let before = self.state.mods.get(id).ok_or(NOT_FOUND)?;
        let (before_digest, before_capabilities) = (before.digest.clone(), before.capabilities.clone());
        let committed = self.commit_with_settings(next, id, &settings);
        let invalidated = self.invalidate_companion_snapshot_if_changed(id, &before_digest, &before_capabilities);
        self.invalidate_pending_companion_choice_if_changed(id, &before_digest, &before_capabilities);
        match committed {
            Ok(_) => {
                self.disabled.remove(id);
                invalidated.map_err(|_| UNCERTAIN)?;
                Ok(self.snapshot())
            }
            Err(error) => match invalidated { Ok(()) => Err(error), Err(_) => Err(UNCERTAIN) },
        }
    }

    /// Removes installed package files but retains per-mod data.
    pub(super) fn uninstall(
        &mut self,
        id: &str,
        expected_revision: u64,
    ) -> Result<Snapshot, &'static str> {
        self.uninstall_checked(id, expected_revision, || Ok(()))
    }

    /// The process stop and runtime retirement happen before the settings
    /// rewrite, the package detach and the commit.
    pub(super) fn uninstall_checked(
        &mut self,
        id: &str,
        expected_revision: u64,
        before_commit: impl FnOnce() -> Result<(), &'static str>,
    ) -> Result<Snapshot, &'static str> {
        self.guard(expected_revision)?;
        let installed = self.state.mods.get(id).ok_or(NOT_FOUND)?.clone();
        if !manifest::valid_id(id) {
            return Err(STORAGE);
        }
        // I6b: stop the process and clear runtime state before any file moves.
        before_commit()?;
        self.store.write_settings(id, &installed.settings)?;
        let detached = self
            .store
            .detach_packages(id, &self.state.revision.to_string())?;
        let mut next = self.state.clone();
        next.mods.remove(id);
        match self.commit(next) {
            Ok(snapshot) => {
                self.disabled.remove(id);
                if let Some(path) = detached {
                    let _ = self.store.discard(&path);
                }
                self.invalidate_pending_companion_choice(id, true);
                self.invalidate_companion_snapshot_owned(id).map_err(|_| UNCERTAIN)?;
                Ok(snapshot)
            }
            Err(error) => {
                if let Some(path) = detached {
                    let _ = self.store.reattach_packages(id, &path);
                }
                self.invalidate_pending_if_visible(id, expected_revision, true, |state| !state.mods.contains_key(id));
                Err(error)
            }
        }
    }

    /// Deletes per-mod data only for an uninstalled mod and only when the caller
    /// confirms explicitly.
    pub(super) fn purge(
        &mut self,
        id: &str,
        expected_revision: u64,
        confirmed: bool,
    ) -> Result<Snapshot, &'static str> {
        self.guard(expected_revision)?;
        if !confirmed {
            return Err(UNAUTHORIZED);
        }
        if self.state.mods.contains_key(id) {
            return Err(CONFLICT);
        }
        if !manifest::valid_id(id) {
            return Err(STORAGE);
        }
        self.invalidate_companion_snapshot_owned_best_effort(id)?;
        self.store.remove_data(id)?;
        self.invalidate_pending_companion_choice(id, true);
        Ok(self.snapshot())
    }

    /// Revokes the approval and the mod's effect durably. Every revoked digest is
    /// retained; each exact-byte version needs its own fresh explicit approval.
    pub(super) fn revoke(
        &mut self,
        id: &str,
        expected_revision: u64,
    ) -> Result<Snapshot, &'static str> {
        self.revoke_checked(id, expected_revision, || Ok(()))
    }

    /// The process stop and lease release happen after the lookups and before
    /// any approval or activation change is committed.
    pub(super) fn revoke_checked(
        &mut self,
        id: &str,
        expected_revision: u64,
        before_commit: impl FnOnce() -> Result<(), &'static str>,
    ) -> Result<Snapshot, &'static str> {
        self.guard(expected_revision)?;
        let approval = self.state.approvals.get(id);
        let installed = self.state.mods.get(id);
        if approval.is_none() && installed.is_none() {
            return Err(NOT_FOUND);
        }
        let digest = installed
            .map(|record| record.digest.clone())
            .or_else(|| approval.map(|approval| approval.digest.clone()))
            .ok_or(NOT_FOUND)?;
        // I6b: stop the process, release the lease and clear queued events here.
        before_commit()?;
        let mut next = self.state.clone();
        let mut changed = next.approvals.remove(id).is_some();
        if let Some(record) = next.mods.get_mut(id) {
            if record.active {
                record.active = false;
                changed = true;
            }
        }
        let digests = next.revocations.entry(id.to_owned()).or_default();
        if digests.insert(digest.clone()) {
            changed = true;
        }
        if !changed {
            self.invalidate_pending_companion_choice(id, true);
            self.invalidate_companion_snapshot_owned(id).map_err(|_| UNCERTAIN)?;
            return Ok(self.snapshot());
        }
        let committed = self.commit(next);
        self.invalidate_pending_if_visible(id, expected_revision, true, |state| {
            state.approvals.get(id).is_none()
                && state.mods.get(id).is_none_or(|record| !record.active)
                && state.revocations.get(id).is_some_and(|digests| digests.contains(&digest))
        });
        let snapshot = committed?;
        self.invalidate_companion_snapshot_owned(id).map_err(|_| UNCERTAIN)?;
        Ok(snapshot)
    }
}

fn same_capabilities(left: &[String], right: &[String]) -> bool {
    let mut left = left.to_vec();
    let mut right = right.to_vec();
    left.sort();
    right.sort();
    left == right
}

fn companion_takeover_matches(state: &AppliedSnapshotState, expected_owner: Option<&str>, expected_applied_revision: Option<u64>) -> bool {
    match state {
        AppliedSnapshotState::Absent => expected_owner.is_none() && expected_applied_revision.is_none(),
        AppliedSnapshotState::Valid(current) => {
            expected_owner == Some(current.owner.id.as_str())
                && expected_applied_revision == Some(current.applied_revision)
        }
        _ => false,
    }
}

fn companion_warning(code: &'static str) -> Result<CompanionWarning, &'static str> {
    match code {
        "E_SNAPSHOT_EMPTY" => Ok(CompanionWarning::SnapshotEmpty),
        "E_SNAPSHOT_JSON" => Ok(CompanionWarning::SnapshotJson),
        "E_SNAPSHOT_UNREADABLE" => Ok(CompanionWarning::SnapshotUnreadable),
        "E_SNAPSHOT_STALE" => Ok(CompanionWarning::SnapshotStale),
        "E_SNAPSHOT_LIMIT" => Ok(CompanionWarning::SnapshotLimit),
        "E_SNAPSHOT_UNKNOWN_KEY" => Ok(CompanionWarning::SnapshotUnknownKey),
        "E_SNAPSHOT_SCHEMA" => Ok(CompanionWarning::SnapshotSchema),
        _ => Err(STORAGE),
    }
}

fn companion_apply_error(previous: &AppliedSnapshotState, error: &'static str, after: AppliedSnapshotState) -> &'static str {
    if after == *previous { error } else { UNCERTAIN }
}

fn companion_clear_error(previous: &AppliedSnapshotState, error: &'static str, after: AppliedSnapshotState) -> &'static str {
    if after == AppliedSnapshotState::Absent || after != *previous { UNCERTAIN } else { error }
}

fn validate_record(screen: &Screen, values: &BTreeMap<String, Value>) -> Result<(), &'static str> {
    for (key, value) in values {
        if !screen.field(key).ok_or(RECORD_FIELD)?.accepts(value) { return Err(RECORD_VALUE); }
    }
    if screen.missing_required(values) { return Err(RECORD_REQUIRED); }
    Ok(())
}

fn build_companion_snapshot(id: &str, installed: &Installed, screens: &manifest::ScreensManifest, record_id: &str, revision: u64, values: &BTreeMap<String, Value>) -> Result<AppliedSnapshot, &'static str> {
    let mut roles = BTreeMap::new();
    if let Some(companion) = &screens.companion {
        for (role, field) in &companion.roles {
            let value = match values.get(field) { None => None, Some(value) => role_value(*role, value)? };
            roles.insert(*role, value);
        }
    }
    let snapshot = AppliedSnapshot {
        schema: companion::SCHEMA_VERSION,
        owner: SnapshotOwner { id: id.to_owned(), digest: installed.digest.clone(), capabilities: installed.capabilities.clone(), provenance: installed.provenance.approval },
        source: SnapshotSource { screen: screens.screen.id().to_owned(), record: record_id.to_owned(), revision },
        applied_revision: 0,
        roles,
    };
    companion::serialize(&snapshot)?; // Validate before the ownership gate or any write.
    Ok(snapshot)
}

fn role_value(role: CompanionRole, value: &Value) -> Result<Option<RoleValue>, &'static str> {
    if matches!(role, CompanionRole::AnimationsIdle | CompanionRole::AnimationsGesture | CompanionRole::Poses) {
        let ids = value.as_array().ok_or(RECORD_VALUE)?.iter().map(|item| item.as_str().map(str::to_owned).ok_or(RECORD_VALUE)).collect::<Result<Vec<_>, _>>()?;
        return Ok(Some(RoleValue::IdSet(ids)));
    }
    let text = value.as_str().ok_or(RECORD_VALUE)?;
    if text.trim().is_empty() { Ok(None) } else { Ok(Some(RoleValue::Scalar(text.to_owned()))) }
}

#[cfg(test)]
impl Drop for Host {
    fn drop(&mut self) {
        if self.clean_on_drop {
            let _ = self.store.mark_clean();
        }
    }
}

fn valid_version(version: &str) -> bool {
    Version::parse(version).is_ok()
}

fn require_digest(candidate: &Candidate, expected: Option<&str>) -> Result<(), &'static str> {
    match expected {
        Some(digest) if digest != candidate.digest => Err("E_DIGEST"),
        _ => Ok(()),
    }
}

/// Recovers package storage before the projection is rebuilt. A committed
/// package detached by an interrupted uninstall is reattached; package versions
/// that the committed registry no longer references are quarantined so an
/// approved retry is never blocked by an orphan.
fn recover_packages(store: &Store, state: &State) -> Result<(), &'static str> {
    let transaction = state.revision.to_string();
    for id in state.mods.keys() {
        if !manifest::valid_id(id) {
            continue;
        }
        if !store.package_dir_exists(id)? {
            if let Some(detached) = store.detached_packages(id, &transaction)? {
                store.reattach_packages(id, &detached)?;
            }
        }
    }
    for id in store.packages()? {
        if !manifest::valid_id(&id) {
            continue;
        }
        let mut referenced: Vec<&str> = Vec::new();
        if let Some(installed) = state.mods.get(&id) {
            referenced.push(installed.version.as_str());
            if let Some(previous) = &installed.previous {
                referenced.push(previous.version.as_str());
            }
        }
        for version in store.package_versions(&id)? {
            if !referenced.contains(&version.as_str()) {
                store.quarantine_packages(&id, &version, &transaction)?;
            }
        }
    }
    Ok(())
}

/// The committed registry owns settings; the preserved mirror is repaired from
/// it so an uncommitted or tampered data file can never win. Repair is
/// best-effort because the mirror is derived: a storage fault must not fail the
/// host open or hide committed mods.
fn reconcile_settings(store: &Store, state: &State) {
    for (id, installed) in &state.mods {
        if manifest::valid_id(id) {
            let _ = store.ensure_settings(id, &installed.settings);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mod_host::{
        import,
        records::{self, Record},
        store::{retry_reopen_while_busy, RecordsLoad, REOPEN_BUSY_DEADLINE},
        trust::{ApprovalKind, Pin, Provenance},
    };
    use semver::Version;
    use serde_json::{json, Value};
    use std::{
        fs,
        path::{Path, PathBuf},
    };

    fn manifest(id: &str, version: &str, capabilities: &[&str], settings: Value) -> Vec<u8> {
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

    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn process_fixture(directory: &Path, settings: Value) -> (PathBuf, Vec<u8>) {
        use std::os::unix::fs::PermissionsExt;
        let source = directory.join("process");
        fs::create_dir_all(source.join("bin")).unwrap();
        let entry = source.join("bin/worker");
        fs::write(&entry, b"fixture worker").unwrap();
        fs::set_permissions(&entry, fs::Permissions::from_mode(0o700)).unwrap();
        let bytes = serde_json::to_vec(&json!({
            "schemaVersion": 2,
            "kind": "process",
            "id": "fixture.worker",
            "version": "1.0.0",
            "hostApi": {"min": "1.0.0", "max": "1.0.0"},
            "entry": "bin/worker",
            "platforms": [{
                "os": "linux",
                "arch": std::env::consts::ARCH,
                "digest": import::sha256(b"fixture worker"),
            }],
            "capabilities": ["status.publish"],
            "settings": settings,
        }))
        .unwrap();
        let path = source.join("mod.json");
        fs::write(&path, &bytes).unwrap();
        (path, bytes)
    }

    fn pin(id: &str, version: &str, bytes: &[u8]) -> Pin {
        Pin {
            id: id.to_owned(),
            version: Version::parse(version).unwrap(),
            digest: import::sha256(bytes),
        }
    }

    fn settings(pairs: &[(&str, Value)]) -> BTreeMap<String, Value> {
        pairs
            .iter()
            .map(|(key, value)| ((*key).to_owned(), value.clone()))
            .collect()
    }

    fn view<'a>(snapshot: &'a Snapshot, id: &str) -> &'a ModView {
        snapshot.mods.iter().find(|view| view.id == id).unwrap()
    }

    /// Reopens a host whose previous instance this test just dropped. A child
    /// forked by a concurrent test inherits `registry.lock` until it execs, so
    /// an immediate reopen can observe `E_BUSY`; the retry documents the
    /// deadline and reports real holders if it expires. Test-only: production
    /// opens the store once per process and never reopens it.
    fn reopen(root: &Path, pins: Vec<Pin>) -> Host {
        retry_reopen_while_busy(root, REOPEN_BUSY_DEADLINE, || Host::open(root, pins.clone()))
    }

    /// Same as `reopen`, preserving the explicit safe-mode open.
    fn reopen_in_safe_mode(root: &Path, pins: Vec<Pin>) -> Host {
        retry_reopen_while_busy(root, REOPEN_BUSY_DEADLINE, || {
            Host::open_in_safe_mode(root, pins.clone())
        })
    }

    #[test]
    fn approve_import_records_durable_host_owned_provenance() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let bytes = manifest("fixture.data", "1.0.0", &[], json!({}));
        let path = input(directory.path(), "input.json", &bytes);
        let mut host = Host::open(&root, Vec::new()).unwrap();
        assert_eq!(host.get_snapshot().revision, 0);
        assert_eq!(host.list(), host.get_snapshot());

        let approved = host.approve_import(&path, 1_700_000_000, 0).unwrap();
        assert_eq!(approved.revision, 1);
        assert!(approved.mods.is_empty());

        let installed = host.install(&path, 1_700_000_001, 1).unwrap();
        assert_eq!(installed.revision, 2);
        assert_eq!(installed.mods.len(), 1);
        assert!(!installed.mods[0].active);
        assert_eq!(
            installed.mods[0].provenance,
            Provenance {
                source: LOCAL_SOURCE.into(),
                digest: import::sha256(&bytes),
                imported_at: 1_700_000_001,
                approval: ApprovalKind::LocalApproval,
            }
        );
        drop(host);

        let mut host = reopen(&root, Vec::new());
        assert_eq!(host.get_snapshot(), installed);

        // The durable approval still binds 1.0.0's digest after restart.
        let next_version = manifest("fixture.data", "1.1.0", &[], json!({}));
        let changed = input(directory.path(), "changed.json", &next_version);
        assert_eq!(
            host.update(&changed, 3, installed.revision, false,),
            Err("E_DIGEST")
        );
        assert_eq!(host.get_snapshot(), installed);

        let other = input(
            directory.path(),
            "other.json",
            &manifest("fixture.other", "1.0.0", &[], json!({})),
        );
        assert_eq!(host.install(&other, 4, installed.revision), Err("E_TRUST"));
        assert_eq!(host.get_snapshot(), installed);
    }

    #[test]
    fn curated_pin_grants_exact_bytes_without_a_stored_approval() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let bytes = manifest("fixture.data", "1.0.0", &[], json!({}));
        let path = input(directory.path(), "input.json", &bytes);

        let mut host = Host::open(&root, Vec::new()).unwrap();
        assert_eq!(host.install(&path, 1, 0), Err("E_TRUST"));
        drop(host);

        let tampered = pin("fixture.data", "1.0.0", b"different bytes");
        let mut host = reopen(&root, vec![tampered]);
        assert_eq!(host.install(&path, 1, 0), Err("E_DIGEST"));
        assert!(host.get_snapshot().mods.is_empty());
        drop(host);

        let mut host = reopen(&root, vec![pin("fixture.data", "1.0.0", &bytes)]);
        let installed = host.install(&path, 7, 0).unwrap();
        assert_eq!(
            installed.mods[0].provenance.approval,
            ApprovalKind::CuratedPin
        );
        assert_eq!(installed.mods[0].provenance.source, CURATED_SOURCE);
        assert!(!installed.mods[0].active);
        assert!(
            host.activate("fixture.data", installed.revision)
                .unwrap()
                .mods[0]
                .active
        );
    }

    #[test]
    fn curated_pin_revocation_requires_fresh_exact_byte_approval() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let bytes = manifest("fixture.data", "1.0.0", &[], json!({}));
        let path = input(directory.path(), "input.json", &bytes);
        let mut host = Host::open(&root, vec![pin("fixture.data", "1.0.0", &bytes)]).unwrap();
        let installed = host.install(&path, 1, 0).unwrap();
        let active = host.activate("fixture.data", installed.revision).unwrap();
        assert!(active.mods[0].active);

        let revoked = host.revoke("fixture.data", active.revision).unwrap();
        assert!(!revoked.mods[0].active);
        assert_eq!(
            host.activate("fixture.data", revoked.revision),
            Err("E_TRUST")
        );
        assert_eq!(host.get_snapshot(), revoked);
        drop(host);

        // Revoking curated trust is durable even when the pin is supplied again.
        let mut host = reopen(&root, vec![pin("fixture.data", "1.0.0", &bytes)]);
        assert_eq!(
            host.activate("fixture.data", revoked.revision),
            Err("E_TRUST")
        );
        host.approve_import(&path, 2, revoked.revision).unwrap();
        assert!(
            host.activate("fixture.data", revoked.revision + 1)
                .unwrap()
                .mods[0]
                .active
        );
        drop(host);

        // A different curated version is not blocked by the old byte revocation.
        let next = manifest("fixture.data", "1.1.0", &[], json!({}));
        let next_path = input(directory.path(), "next.json", &next);
        let mut host = reopen(&root, vec![pin("fixture.data", "1.1.0", &next)]);
        let updated = host
            .update(&next_path, 3, revoked.revision + 2, false)
            .unwrap();
        assert_eq!(updated.mods[0].version, "1.1.0");
        assert!(updated.mods[0].active);
    }

    #[test]
    fn changed_capabilities_require_consent_before_any_write() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let first = manifest("fixture.data", "1.0.0", &[], json!({}));
        let second = manifest("fixture.data", "1.1.0", &["bubble.visibility"], json!({}));
        let first_path = input(directory.path(), "first.json", &first);
        let second_path = input(directory.path(), "second.json", &second);
        let mut host = Host::open(&root, Vec::new()).unwrap();
        host.approve_import(&first_path, 1, 0).unwrap();
        let installed = host.install(&first_path, 2, 1).unwrap();
        host.approve_import(&second_path, 3, installed.revision)
            .unwrap();
        let before = host.get_snapshot();
        assert_eq!(
            host.update(&second_path, 4, before.revision, false),
            Err("E_CAPABILITY")
        );
        assert_eq!(host.get_snapshot(), before);
        assert!(!root.join("packages/fixture.data/1.1.0/mod.json").exists());

        let updated = host.update(&second_path, 5, before.revision, true).unwrap();
        assert_eq!(updated.mods[0].version, "1.1.0");
        assert_eq!(updated.mods[0].capabilities, vec!["bubble.visibility"]);
    }

    #[test]
    fn activation_is_explicit_and_stale_revisions_cannot_win() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let bytes = manifest("fixture.data", "1.0.0", &[], json!({}));
        let path = input(directory.path(), "input.json", &bytes);
        let mut host = Host::open(&root, vec![pin("fixture.data", "1.0.0", &bytes)]).unwrap();
        let installed = host.install(&path, 1, 0).unwrap();
        assert_eq!(installed.revision, 1);
        assert!(!installed.mods[0].active);
        assert_eq!(
            host.rollback("fixture.data", installed.revision),
            Err("E_ROLLBACK_UNAVAILABLE")
        );

        let active = host.activate("fixture.data", 1).unwrap();
        assert_eq!(active.revision, 2);
        assert!(active.mods[0].active);
        assert_eq!(host.activate("fixture.data", 2).unwrap().revision, 2);

        let inactive = host.deactivate("fixture.data", 2).unwrap();
        assert_eq!(inactive.revision, 3);
        assert!(!inactive.mods[0].active);
        assert_eq!(host.deactivate("fixture.data", 3).unwrap().revision, 3);

        assert_eq!(host.activate("fixture.data", 2), Err("E_CONFLICT"));
        assert_eq!(host.get_snapshot(), inactive);
        assert_eq!(host.activate("fixture.missing", 3), Err("E_NOT_FOUND"));
        assert_eq!(host.get_snapshot().revision, 3);
    }

    #[test]
    fn update_requires_a_higher_version_and_retains_active_state() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let first = manifest("fixture.data", "1.0.0", &[], json!({}));
        let second = manifest("fixture.data", "1.1.0", &[], json!({}));
        let older = manifest("fixture.data", "0.9.0", &[], json!({}));
        let first_path = input(directory.path(), "first.json", &first);
        let second_path = input(directory.path(), "second.json", &second);
        let older_path = input(directory.path(), "older.json", &older);
        let mut host = Host::open(
            &root,
            vec![
                pin("fixture.data", "1.0.0", &first),
                pin("fixture.data", "1.1.0", &second),
                pin("fixture.data", "0.9.0", &older),
            ],
        )
        .unwrap();
        let installed = host.install(&first_path, 1, 0).unwrap();
        assert_eq!(
            host.install(&second_path, 2, installed.revision),
            Err("E_CONFLICT")
        );
        let active = host.activate("fixture.data", installed.revision).unwrap();
        assert_eq!(
            host.update(&older_path, 3, active.revision, false),
            Err("E_CONFLICT")
        );
        assert_eq!(host.get_snapshot(), active);

        let updated = host
            .update(&second_path, 4, active.revision, false)
            .unwrap();
        assert_eq!(updated.mods[0].version, "1.1.0");
        assert!(updated.mods[0].active);

        let rolled = host.rollback("fixture.data", updated.revision).unwrap();
        assert_eq!(rolled.mods[0].version, "1.0.0");
        assert!(rolled.mods[0].active);
    }

    #[test]
    fn set_settings_is_typed_revision_fenced_and_durable() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let bytes = manifest(
            "fixture.data",
            "1.0.0",
            &[],
            json!({
                "enabled": {"type": "boolean", "default": true},
                "limit": {"type": "integer", "min": 1, "max": 3, "default": 1},
                "label": {"type": "string", "maxLength": 4, "default": "auto"},
                "mode": {"type": "enum", "values": ["observe", "show-normal"], "default": "observe"}
            }),
        );
        let path = input(directory.path(), "input.json", &bytes);
        let pins = vec![pin("fixture.data", "1.0.0", &bytes)];
        let mut host = Host::open(&root, pins.clone()).unwrap();
        let installed = host.install(&path, 1, 0).unwrap();
        assert_eq!(
            installed.mods[0].settings,
            settings(&[
                ("enabled", json!(true)),
                ("limit", json!(1)),
                ("label", json!("auto")),
                ("mode", json!("observe")),
            ])
        );

        let updated = host
            .set_settings(
                "fixture.data",
                settings(&[("mode", json!("show-normal")), ("limit", json!(2))]),
                installed.revision,
            )
            .unwrap();
        assert_eq!(updated.revision, installed.revision + 1);
        assert_eq!(updated.mods[0].settings["mode"], json!("show-normal"));
        assert_eq!(updated.mods[0].settings["limit"], json!(2));

        assert_eq!(
            host.set_settings(
                "fixture.data",
                settings(&[("mode", json!("observe"))]),
                installed.revision,
            ),
            Err("E_CONFLICT")
        );
        assert_eq!(
            host.set_settings(
                "fixture.data",
                settings(&[("unknown", json!(true))]),
                updated.revision,
            ),
            Err("E_SCHEMA")
        );
        assert_eq!(
            host.set_settings(
                "fixture.data",
                settings(&[("limit", json!("2"))]),
                updated.revision,
            ),
            Err("E_SCHEMA")
        );
        assert_eq!(
            host.set_settings(
                "fixture.data",
                settings(&[("limit", json!(4))]),
                updated.revision,
            ),
            Err("E_SCHEMA")
        );
        assert_eq!(host.get_snapshot(), updated);
        assert_eq!(
            fs::read_to_string(root.join("data/fixture.data/settings.json")).unwrap(),
            r#"{"enabled":true,"label":"auto","limit":2,"mode":"show-normal"}"#
        );
        assert_eq!(
            host.set_settings("fixture.missing", settings(&[]), updated.revision),
            Err("E_NOT_FOUND")
        );
        drop(host);

        let host = reopen(&root, pins);
        assert_eq!(host.get_snapshot(), updated);
    }

    #[test]
    fn restart_restores_committed_settings_over_a_stale_data_mirror() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let bytes = manifest(
            "fixture.data",
            "1.0.0",
            &[],
            json!({"mode": {"type": "enum", "values": ["observe", "show-normal"], "default": "observe"}}),
        );
        let path = input(directory.path(), "input.json", &bytes);
        let pins = vec![pin("fixture.data", "1.0.0", &bytes)];
        let mut host = Host::open(&root, pins.clone()).unwrap();
        let installed = host.install(&path, 1, 0).unwrap();
        let committed = host
            .set_settings(
                "fixture.data",
                settings(&[("mode", json!("show-normal"))]),
                installed.revision,
            )
            .unwrap();
        let data = root.join("data/fixture.data/settings.json");
        drop(host);

        fs::write(&data, br#"{"mode":"observe"}"#).unwrap();
        let host = reopen(&root, pins);
        assert_eq!(host.get_snapshot(), committed);
        assert_eq!(
            fs::read_to_string(&data).unwrap(),
            r#"{"mode":"show-normal"}"#
        );
    }

    #[test]
    fn rollback_restores_the_persisted_settings_snapshot_when_the_schema_matches() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let schema = json!({"mode": {"type": "enum", "values": ["observe", "hide-when-present", "show-normal"], "default": "observe"}});
        let first = manifest("fixture.data", "1.0.0", &[], schema.clone());
        let second = manifest("fixture.data", "1.1.0", &[], schema);
        let first_path = input(directory.path(), "first.json", &first);
        let second_path = input(directory.path(), "second.json", &second);
        let pins = vec![
            pin("fixture.data", "1.0.0", &first),
            pin("fixture.data", "1.1.0", &second),
        ];
        let mut host = Host::open(&root, pins.clone()).unwrap();
        let installed = host.install(&first_path, 1, 0).unwrap();
        let active = host.activate("fixture.data", installed.revision).unwrap();
        let tuned = host
            .set_settings(
                "fixture.data",
                settings(&[("mode", json!("hide-when-present"))]),
                active.revision,
            )
            .unwrap();
        let updated = host.update(&second_path, 2, tuned.revision, false).unwrap();
        let changed = host
            .set_settings(
                "fixture.data",
                settings(&[("mode", json!("show-normal"))]),
                updated.revision,
            )
            .unwrap();
        assert_eq!(changed.mods[0].settings["mode"], json!("show-normal"));
        drop(host);

        // The rollback snapshot is persisted with the registry.
        let mut host = reopen(&root, pins);
        assert_eq!(host.get_snapshot(), changed);
        let rolled = host.rollback("fixture.data", changed.revision).unwrap();
        assert_eq!(rolled.mods[0].version, "1.0.0");
        assert_eq!(rolled.mods[0].settings["mode"], json!("hide-when-present"));
        assert!(rolled.mods[0].active);
    }

    #[test]
    fn rollback_fails_closed_and_keeps_current_settings_when_the_schema_changed() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let first = manifest(
            "fixture.data",
            "1.0.0",
            &[],
            json!({"mode": {"type": "enum", "values": ["observe", "hide-when-present"], "default": "observe"}}),
        );
        let second = manifest(
            "fixture.data",
            "1.1.0",
            &[],
            json!({"mode": {"type": "enum", "values": ["observe", "hide-when-present", "show-normal"], "default": "observe"}}),
        );
        let first_path = input(directory.path(), "first.json", &first);
        let second_path = input(directory.path(), "second.json", &second);
        let mut host = Host::open(
            &root,
            vec![
                pin("fixture.data", "1.0.0", &first),
                pin("fixture.data", "1.1.0", &second),
            ],
        )
        .unwrap();
        let installed = host.install(&first_path, 1, 0).unwrap();
        let updated = host
            .update(&second_path, 2, installed.revision, false)
            .unwrap();
        let before = host
            .set_settings(
                "fixture.data",
                settings(&[("mode", json!("show-normal"))]),
                updated.revision,
            )
            .unwrap();

        assert_eq!(
            host.rollback("fixture.data", before.revision),
            Err("E_ROLLBACK_UNAVAILABLE")
        );
        assert_eq!(host.get_snapshot(), before);
        assert_eq!(
            fs::read_to_string(root.join("data/fixture.data/settings.json")).unwrap(),
            r#"{"mode":"show-normal"}"#
        );
    }

    #[test]
    fn uninstall_preserves_settings_data_and_purge_requires_confirmation() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let bytes = manifest(
            "fixture.data",
            "1.0.0",
            &[],
            json!({"mode": {"type": "enum", "values": ["observe", "show-normal"], "default": "observe"}}),
        );
        let path = input(directory.path(), "input.json", &bytes);
        let data = root.join("data/fixture.data/settings.json");
        let mut host = Host::open(&root, vec![pin("fixture.data", "1.0.0", &bytes)]).unwrap();
        let installed = host.install(&path, 1, 0).unwrap();
        assert_eq!(fs::read_to_string(&data).unwrap(), r#"{"mode":"observe"}"#);

        let removed = host.uninstall("fixture.data", installed.revision).unwrap();
        assert!(removed.mods.is_empty());
        assert!(!root.join("packages/fixture.data").exists());
        assert_eq!(fs::read_to_string(&data).unwrap(), r#"{"mode":"observe"}"#);

        let revision = removed.revision;
        assert_eq!(
            host.purge("fixture.data", revision, false),
            Err("E_UNAUTHORIZED")
        );
        assert_eq!(host.get_snapshot().revision, revision);
        assert!(data.exists());

        let reinstalled = host.install(&path, 2, revision).unwrap();
        assert_eq!(
            host.purge("fixture.data", reinstalled.revision, true),
            Err("E_CONFLICT")
        );
        assert!(data.exists());

        let removed = host
            .uninstall("fixture.data", reinstalled.revision)
            .unwrap();
        let purged = host.purge("fixture.data", removed.revision, true).unwrap();
        assert_eq!(purged.revision, removed.revision);
        assert!(!root.join("data/fixture.data").exists());
    }

    #[test]
    fn uninstall_preserves_committed_settings_when_the_mirror_write_fails() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let id = "fixture.data";
        let bytes = manifest(
            id,
            "1.0.0",
            &[],
            json!({"note": {"type": "boolean", "default": false}}),
        );
        let path = input(directory.path(), "input.json", &bytes);
        let pins = vec![pin(id, "1.0.0", &bytes)];
        let mut host = Host::open(&root, pins.clone()).unwrap();
        let installed = host.install(&path, 1, 0).unwrap();
        let mirror = root.join("data/fixture.data/settings.json");
        let stale = mirror.with_extension("stale");
        fs::rename(&mirror, &stale).unwrap();
        // A file cannot replace a directory, even as a privileged user.
        fs::create_dir(&mirror).unwrap();

        let committed = host
            .set_settings(id, settings(&[("note", json!(true))]), installed.revision)
            .unwrap();
        assert_eq!(committed.revision, installed.revision + 1);
        assert_eq!(view(&committed, id).settings["note"], json!(true));
        assert!(mirror.is_dir());
        assert_eq!(fs::read(&stale).unwrap(), br#"{"note":false}"#);
        let registry = root.join("registry.json");
        let committed_registry = fs::read(&registry).unwrap();
        let package = root.join("packages/fixture.data/1.0.0/mod.json");

        assert_eq!(host.uninstall(id, committed.revision), Err("E_STORAGE"));
        assert_eq!(host.get_snapshot(), committed);
        assert_eq!(fs::read(&registry).unwrap(), committed_registry);
        assert_eq!(fs::read(&package).unwrap(), bytes);

        fs::remove_dir(&mirror).unwrap();
        fs::rename(stale, &mirror).unwrap();
        let removed = host.uninstall(id, committed.revision).unwrap();
        assert_eq!(removed.revision, committed.revision + 1);
        assert!(removed.mods.is_empty());
        assert!(!package.exists());
        assert_eq!(fs::read(&mirror).unwrap(), br#"{"note":true}"#);
        drop(host);

        let restarted = reopen(&root, pins);
        assert_eq!(restarted.get_snapshot(), removed);
        assert_eq!(fs::read(mirror).unwrap(), br#"{"note":true}"#);
    }

    #[test]
    fn revoke_stops_an_active_mod_and_requires_a_fresh_approval() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let bytes = manifest("fixture.data", "1.0.0", &[], json!({}));
        let path = input(directory.path(), "input.json", &bytes);
        let mut host = Host::open(&root, Vec::new()).unwrap();
        host.approve_import(&path, 1, 0).unwrap();
        let installed = host.install(&path, 2, 1).unwrap();
        let active = host.activate("fixture.data", installed.revision).unwrap();

        let revoked = host.revoke("fixture.data", active.revision).unwrap();
        assert!(!revoked.mods[0].active);
        assert_eq!(revoked.revision, active.revision + 1);
        assert_eq!(
            host.activate("fixture.data", revoked.revision),
            Err("E_TRUST")
        );
        assert_eq!(host.get_snapshot(), revoked);

        host.approve_import(&path, 3, revoked.revision).unwrap();
        assert!(
            host.activate("fixture.data", revoked.revision + 1)
                .unwrap()
                .mods[0]
                .active
        );
    }

    #[test]
    fn revocation_retains_every_revoked_digest_per_id() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let first = manifest("fixture.data", "1.0.0", &[], json!({}));
        let second = manifest("fixture.data", "1.1.0", &[], json!({}));
        let first_path = input(directory.path(), "first.json", &first);
        let second_path = input(directory.path(), "second.json", &second);
        let mut host = Host::open(
            &root,
            vec![
                pin("fixture.data", "1.0.0", &first),
                pin("fixture.data", "1.1.0", &second),
            ],
        )
        .unwrap();
        let installed = host.install(&first_path, 1, 0).unwrap();
        let active = host.activate("fixture.data", installed.revision).unwrap();
        let revoked_first = host.revoke("fixture.data", active.revision).unwrap();

        let updated = host
            .update(&second_path, 2, revoked_first.revision, false)
            .unwrap();
        let active_second = host.activate("fixture.data", updated.revision).unwrap();
        let revoked_second = host.revoke("fixture.data", active_second.revision).unwrap();
        assert_eq!(
            host.activate("fixture.data", revoked_second.revision),
            Err("E_TRUST")
        );

        // Both digests stay revoked: rolling back to the first version is blocked
        // until that exact digest is explicitly re-approved.
        let rolled = host
            .rollback("fixture.data", revoked_second.revision)
            .unwrap();
        assert_eq!(rolled.mods[0].version, "1.0.0");
        assert_eq!(
            host.activate("fixture.data", rolled.revision),
            Err("E_TRUST")
        );
        host.approve_import(&first_path, 3, rolled.revision)
            .unwrap();
        assert!(
            host.activate("fixture.data", rolled.revision + 1)
                .unwrap()
                .mods[0]
                .active
        );
        assert_eq!(
            host.activate("fixture.data", rolled.revision + 2),
            Ok(host.get_snapshot())
        );
    }

    #[test]
    fn exclusive_bubble_owner_is_unique_including_observe_and_revoke() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let first = bubble_manifest("fixture.bubble-one", "1.0.0", "observe");
        let second = bubble_manifest("fixture.bubble-two", "1.0.0", "hide-when-present");
        let first_path = input(directory.path(), "first.json", &first);
        let second_path = input(directory.path(), "second.json", &second);
        let mut host = Host::open(
            &root,
            vec![
                pin("fixture.bubble-one", "1.0.0", &first),
                pin("fixture.bubble-two", "1.0.0", &second),
            ],
        )
        .unwrap();
        let first_installed = host.install(&first_path, 1, 0).unwrap();
        let both = host
            .install(&second_path, 2, first_installed.revision)
            .unwrap();
        assert_eq!(both.bubble.owner, None);
        assert_eq!(both.bubble.mode, "observe");

        // Observe still holds the exclusive claim.
        let active = host.activate("fixture.bubble-one", both.revision).unwrap();
        assert_eq!(active.bubble.owner.as_deref(), Some("fixture.bubble-one"));
        assert_eq!(active.bubble.mode, "observe");
        let before = active;
        assert_eq!(
            host.activate("fixture.bubble-two", before.revision),
            Err("E_CONFLICT")
        );
        assert_eq!(host.get_snapshot(), before);

        let changed = host
            .set_settings(
                "fixture.bubble-one",
                settings(&[("mode", json!("hide-when-present"))]),
                before.revision,
            )
            .unwrap();
        assert_eq!(changed.bubble.owner.as_deref(), Some("fixture.bubble-one"));
        assert_eq!(changed.bubble.mode, "hide-when-present");
        let observed = host
            .set_settings(
                "fixture.bubble-one",
                settings(&[("mode", json!("observe"))]),
                changed.revision,
            )
            .unwrap();
        assert_eq!(observed.bubble.owner.as_deref(), Some("fixture.bubble-one"));
        assert_eq!(observed.bubble.mode, "observe");

        // Revoke removes the effect and releases the exclusive claim.
        let revoked = host
            .revoke("fixture.bubble-one", observed.revision)
            .unwrap();
        assert_eq!(revoked.bubble.owner, None);
        assert_eq!(revoked.bubble.mode, "observe");
        let second_active = host
            .activate("fixture.bubble-two", revoked.revision)
            .unwrap();
        assert_eq!(
            second_active.bubble.owner.as_deref(),
            Some("fixture.bubble-two")
        );
        assert_eq!(second_active.bubble.mode, "hide-when-present");
    }

    #[test]
    fn exclusive_update_conflict_is_atomic() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let owner = bubble_manifest("fixture.owner", "1.0.0", "observe");
        let other_first = manifest("fixture.other", "1.0.0", &[], json!({}));
        let other_second = bubble_manifest("fixture.other", "1.1.0", "show-normal");
        let owner_path = input(directory.path(), "owner.json", &owner);
        let other_first_path = input(directory.path(), "other-first.json", &other_first);
        let other_second_path = input(directory.path(), "other-second.json", &other_second);
        let mut host = Host::open(
            &root,
            vec![
                pin("fixture.owner", "1.0.0", &owner),
                pin("fixture.other", "1.0.0", &other_first),
                pin("fixture.other", "1.1.0", &other_second),
            ],
        )
        .unwrap();
        let installed_owner = host.install(&owner_path, 1, 0).unwrap();
        let installed_other = host
            .install(&other_first_path, 2, installed_owner.revision)
            .unwrap();
        let active_owner = host
            .activate("fixture.owner", installed_other.revision)
            .unwrap();
        let both_active = host
            .activate("fixture.other", active_owner.revision)
            .unwrap();
        assert_eq!(both_active.bubble.owner.as_deref(), Some("fixture.owner"));
        let before = both_active;

        // An active non-claiming package cannot be updated into a conflicting claim.
        assert_eq!(
            host.update(&other_second_path, 3, before.revision, true),
            Err("E_CONFLICT")
        );
        assert_eq!(host.get_snapshot(), before);
        assert_eq!(view(&host.get_snapshot(), "fixture.other").version, "1.0.0");

        let released = host.deactivate("fixture.owner", before.revision).unwrap();
        let updated = host
            .update(&other_second_path, 4, released.revision, true)
            .unwrap();
        assert_eq!(view(&updated, "fixture.other").version, "1.1.0");
        assert!(view(&updated, "fixture.other").active);
        assert_eq!(updated.bubble.owner.as_deref(), Some("fixture.other"));
        assert_eq!(updated.bubble.mode, "show-normal");
    }

    #[test]
    fn interrupted_install_orphan_does_not_block_an_approved_retry() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let first = manifest("fixture.data", "1.0.0", &[], json!({}));
        let corrected = manifest(
            "fixture.data",
            "1.0.0",
            &[],
            json!({"note": {"type": "boolean", "default": true}}),
        );
        let first_path = input(directory.path(), "first.json", &first);
        let corrected_path = input(directory.path(), "corrected.json", &corrected);
        let mut host = Host::open(&root, Vec::new()).unwrap();
        let approved = host.approve_import(&first_path, 1, 0).unwrap();
        fs::write(root.join("registry.pending"), b"{\"revision\":99").unwrap();
        assert_eq!(
            host.install(&first_path, 2, approved.revision),
            Err("E_STORAGE")
        );
        assert_eq!(host.get_snapshot(), approved);
        drop(host);

        // Restart quarantines the unreferenced package before a fresh approval.
        let mut host = reopen(&root, Vec::new());
        let revision = host.get_snapshot().revision;
        host.approve_import(&corrected_path, 3, revision).unwrap();
        let installed = host.install(&corrected_path, 4, revision + 1).unwrap();
        assert_eq!(
            installed.mods[0].provenance.digest,
            import::sha256(&corrected)
        );
        assert_eq!(
            fs::read(root.join("packages/fixture.data/1.0.0/mod.json")).unwrap(),
            corrected
        );
    }

    #[test]
    fn interrupted_update_orphan_does_not_block_an_approved_retry() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let first = manifest("fixture.data", "1.0.0", &[], json!({}));
        let next = manifest("fixture.data", "1.1.0", &[], json!({}));
        let corrected = manifest(
            "fixture.data",
            "1.1.0",
            &[],
            json!({"note": {"type": "boolean", "default": true}}),
        );
        let first_path = input(directory.path(), "first.json", &first);
        let next_path = input(directory.path(), "next.json", &next);
        let corrected_path = input(directory.path(), "corrected.json", &corrected);
        let mut host = Host::open(&root, Vec::new()).unwrap();
        host.approve_import(&first_path, 1, 0).unwrap();
        let installed = host.install(&first_path, 2, 1).unwrap();
        let active = host.activate("fixture.data", installed.revision).unwrap();
        assert!(active.mods[0].active);
        host.approve_import(&next_path, 3, active.revision).unwrap();
        let before = host.get_snapshot();
        fs::write(root.join("registry.pending"), b"{\"revision\":99").unwrap();
        assert_eq!(
            host.update(&next_path, 4, before.revision, false),
            Err("E_STORAGE")
        );
        assert_eq!(host.get_snapshot(), before);
        drop(host);

        let mut host = reopen(&root, Vec::new());
        let revision = host.get_snapshot().revision;
        assert_eq!(host.get_snapshot(), before);
        host.approve_import(&corrected_path, 5, revision).unwrap();
        let updated = host
            .update(&corrected_path, 6, revision + 1, false)
            .unwrap();
        assert_eq!(updated.mods[0].version, "1.1.0");
        assert!(updated.mods[0].active);
        assert_eq!(
            updated.mods[0].provenance.digest,
            import::sha256(&corrected)
        );
    }

    #[test]
    fn interrupted_uninstall_recovers_the_committed_package_after_restart() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let bytes = manifest("fixture.data", "1.0.0", &[], json!({}));
        let path = input(directory.path(), "input.json", &bytes);
        let mut host = Host::open(&root, vec![pin("fixture.data", "1.0.0", &bytes)]).unwrap();
        let installed = host.install(&path, 1, 0).unwrap();
        let active = host.activate("fixture.data", installed.revision).unwrap();
        let transaction = host.get_snapshot().revision.to_string();
        assert!(host
            .store
            .detach_packages("fixture.data", &transaction)
            .unwrap()
            .is_some());
        assert!(!root.join("packages/fixture.data").exists());
        drop(host);

        let host = reopen(&root, vec![pin("fixture.data", "1.0.0", &bytes)]);
        let snapshot = host.get_snapshot();
        assert_eq!(snapshot.revision, active.revision);
        assert_eq!(snapshot.mods.len(), 1);
        assert!(snapshot.mods[0].active);
        assert_eq!(snapshot.mods[0].disabled, None);
        assert_eq!(
            fs::read(root.join("packages/fixture.data/1.0.0/mod.json")).unwrap(),
            bytes
        );
    }

    #[test]
    fn failed_commit_keeps_the_last_committed_revision_and_recovers_on_restart() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let first = manifest("fixture.first", "1.0.0", &[], json!({}));
        let second = manifest("fixture.second", "1.0.0", &[], json!({}));
        let first_path = input(directory.path(), "first.json", &first);
        let second_path = input(directory.path(), "second.json", &second);
        let pins = vec![
            pin("fixture.first", "1.0.0", &first),
            pin("fixture.second", "1.0.0", &second),
        ];
        let mut host = Host::open(&root, pins.clone()).unwrap();
        let committed = host.install(&first_path, 1, 0).unwrap();

        fs::write(root.join("registry.pending"), b"{\"revision\":99").unwrap();
        assert_eq!(
            host.install(&second_path, 2, committed.revision),
            Err("E_STORAGE")
        );
        assert_eq!(host.get_snapshot(), committed);
        drop(host);

        let mut host = reopen(&root, pins);
        assert_eq!(host.get_snapshot(), committed);
        let recovered = host.install(&second_path, 3, committed.revision).unwrap();
        assert_eq!(recovered.revision, committed.revision + 1);
        assert_eq!(recovered.mods.len(), 2);
    }

    #[test]
    fn post_rename_durability_failure_adopts_the_visible_state() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let first = manifest("fixture.first", "1.0.0", &[], json!({}));
        let second = manifest("fixture.second", "1.0.0", &[], json!({}));
        let first_path = input(directory.path(), "first.json", &first);
        let second_path = input(directory.path(), "second.json", &second);
        let mut host = Host::open(&root, Vec::new()).unwrap();
        let approved = host.approve_import(&first_path, 1, 0).unwrap();
        host.store.fail_after_rename();
        assert_eq!(
            host.install(&first_path, 2, approved.revision),
            Err("E_SAFE_MODE")
        );
        let visible = host.get_snapshot();
        assert_eq!(visible.revision, approved.revision + 1);
        assert_eq!(visible.mods.len(), 1);
        assert_eq!(visible.mods[0].id, "fixture.first");

        host.approve_import(&second_path, 3, visible.revision)
            .unwrap();
        host.install(&second_path, 4, visible.revision + 1).unwrap();
        drop(host);

        let host = reopen(&root, Vec::new());
        let snapshot = host.get_snapshot();
        assert_eq!(snapshot.revision, visible.revision + 2);
        assert_eq!(snapshot.mods.len(), 2);
    }

    #[test]
    fn restart_rebuilds_the_projection_and_disables_only_the_corrupt_mod() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let first = manifest("fixture.first", "1.0.0", &[], json!({}));
        let second = manifest("fixture.second", "1.0.0", &[], json!({}));
        let first_path = input(directory.path(), "first.json", &first);
        let second_path = input(directory.path(), "second.json", &second);
        let pins = vec![
            pin("fixture.first", "1.0.0", &first),
            pin("fixture.second", "1.0.0", &second),
        ];
        let mut host = Host::open(&root, pins.clone()).unwrap();
        let installed = host.install(&first_path, 1, 0).unwrap();
        let both = host.install(&second_path, 2, installed.revision).unwrap();
        let active_first = host.activate("fixture.first", both.revision).unwrap();
        let active = host
            .activate("fixture.second", active_first.revision)
            .unwrap();
        drop(host);

        fs::write(
            root.join("packages/fixture.second/1.0.0/mod.json"),
            manifest(
                "fixture.second",
                "1.0.0",
                &[],
                json!({"tampered": {"type": "boolean", "default": true}}),
            ),
        )
        .unwrap();
        let mut host = reopen(&root, pins);
        let snapshot = host.get_snapshot();
        assert_eq!(snapshot.revision, active.revision);
        let first_view = view(&snapshot, "fixture.first");
        assert!(first_view.active);
        assert_eq!(first_view.disabled, None);
        let second_view = view(&snapshot, "fixture.second");
        assert!(!second_view.active);
        assert_eq!(second_view.disabled.as_deref(), Some("E_DIGEST"));
        assert_eq!(
            host.activate("fixture.second", snapshot.revision),
            Err("E_DIGEST")
        );
    }

    #[test]
    fn safe_mode_projects_everything_inactive_and_blocks_activation() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let bytes = manifest("fixture.data", "1.0.0", &[], json!({}));
        let path = input(directory.path(), "input.json", &bytes);
        let pins = vec![pin("fixture.data", "1.0.0", &bytes)];
        let mut host = Host::open(&root, pins.clone()).unwrap();
        let installed = host.install(&path, 1, 0).unwrap();
        let active = host.activate("fixture.data", installed.revision).unwrap();
        assert!(active.mods[0].active);
        drop(host);

        let mut host = reopen_in_safe_mode(&root, pins.clone());
        let snapshot = host.get_snapshot();
        assert_eq!(snapshot.revision, active.revision);
        assert_eq!(snapshot.mods.len(), 1);
        assert!(!snapshot.mods[0].active);
        assert_eq!(snapshot.bubble.owner, None);
        assert_eq!(
            host.activate("fixture.data", snapshot.revision),
            Err("E_SAFE_MODE")
        );
        assert_eq!(host.get_snapshot(), snapshot);
        drop(host);

        let host = reopen(&root, pins);
        assert!(host.get_snapshot().mods[0].active);
    }

    #[test]
    fn repeated_unclean_starts_enter_automatic_safe_mode_until_a_clean_shutdown() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let bytes = bubble_manifest("fixture.bubble", "1.0.0", "observe");
        let path = input(directory.path(), "bubble.json", &bytes);
        let pins = vec![pin("fixture.bubble", "1.0.0", &bytes)];

        let mut host = Host::open(&root, pins.clone()).unwrap();
        let installed = host.install(&path, 1, 0).unwrap();
        host.activate("fixture.bubble", installed.revision).unwrap();
        host.leave_run_marker();
        drop(host);

        // The first unclean recovery is still normal: the user may have killed
        // the app once. The second consecutive one enters automatic safe mode.
        let mut host = reopen(&root, pins.clone());
        let first_recovery = host.get_snapshot();
        assert!(first_recovery.mods[0].active);
        assert_eq!(
            first_recovery.bubble.owner.as_deref(),
            Some("fixture.bubble")
        );
        host.leave_run_marker();
        drop(host);

        let mut host = reopen(&root, pins.clone());
        let safe = host.get_snapshot();
        assert!(!safe.mods[0].active);
        assert_eq!(safe.bubble.owner, None);
        assert_eq!(
            host.activate("fixture.bubble", safe.revision),
            Err("E_SAFE_MODE")
        );

        host.mark_clean().unwrap();
        drop(host);

        let host = reopen(&root, pins);
        let restored = host.get_snapshot();
        assert!(restored.mods[0].active);
        assert_eq!(restored.bubble.owner.as_deref(), Some("fixture.bubble"));
    }

    #[test]
    fn disabled_exclusive_claim_releases_the_lock_without_auto_reactivation() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let owner = bubble_manifest("fixture.a-owner", "1.0.0", "observe");
        let challenger = bubble_manifest("fixture.b-challenger", "1.0.0", "hide-when-present");
        let owner_path = input(directory.path(), "owner.json", &owner);
        let challenger_path = input(directory.path(), "challenger.json", &challenger);
        let pins = vec![
            pin("fixture.a-owner", "1.0.0", &owner),
            pin("fixture.b-challenger", "1.0.0", &challenger),
        ];
        let mut host = Host::open(&root, pins.clone()).unwrap();
        let installed_owner = host.install(&owner_path, 1, 0).unwrap();
        let installed_challenger = host
            .install(&challenger_path, 2, installed_owner.revision)
            .unwrap();
        let active_owner = host
            .activate("fixture.a-owner", installed_challenger.revision)
            .unwrap();
        assert_eq!(
            active_owner.bubble.owner.as_deref(),
            Some("fixture.a-owner")
        );
        drop(host);

        // Corrupt the owner's committed bytes so the restart disables only it.
        fs::write(
            root.join("packages/fixture.a-owner/1.0.0/mod.json"),
            bubble_manifest("fixture.a-owner", "1.0.0", "show-normal"),
        )
        .unwrap();
        let mut host = reopen(&root, pins.clone());
        let disabled = host.get_snapshot();
        assert_eq!(disabled.bubble.owner, None);
        assert_eq!(
            view(&disabled, "fixture.a-owner").disabled.as_deref(),
            Some("E_DIGEST")
        );

        // The unreachable disabled claim must not keep the exclusive key locked.
        let challenged = host
            .activate("fixture.b-challenger", disabled.revision)
            .unwrap();
        assert_eq!(
            challenged.bubble.owner.as_deref(),
            Some("fixture.b-challenger")
        );
        drop(host);

        // Repair the earlier-sorting package before any startup reconciliation.
        fs::write(root.join("packages/fixture.a-owner/1.0.0/mod.json"), &owner).unwrap();
        let host = reopen(&root, pins);
        let repaired = host.get_snapshot();
        assert_eq!(repaired.bubble.owner, challenged.bubble.owner);
        assert_eq!(repaired.bubble.mode, challenged.bubble.mode);
        assert_eq!(repaired.revision, challenged.revision);
        assert_eq!(view(&repaired, "fixture.a-owner").disabled, None);
        assert!(!view(&repaired, "fixture.a-owner").active);
        assert_eq!(
            repaired.bubble.owner.as_deref(),
            Some("fixture.b-challenger")
        );
    }

    #[test]
    fn legacy_exclusive_claims_keep_the_usable_owner_and_commit_once() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let earlier = "fixture.a-owner";
        let usable = "fixture.z-owner";
        let earlier_bytes = bubble_manifest(earlier, "1.0.0", "observe");
        let usable_bytes = bubble_manifest(usable, "1.0.0", "hide-when-present");
        let earlier_path = input(directory.path(), "earlier.json", &earlier_bytes);
        let usable_path = input(directory.path(), "usable.json", &usable_bytes);
        let pins = vec![
            pin(earlier, "1.0.0", &earlier_bytes),
            pin(usable, "1.0.0", &usable_bytes),
        ];
        let mut host = Host::open(&root, pins.clone()).unwrap();
        let installed = host.install(&earlier_path, 1, 0).unwrap();
        let installed = host.install(&usable_path, 2, installed.revision).unwrap();
        let active = host.activate(usable, installed.revision).unwrap();
        drop(host);

        // Legacy state could persist both claims, even for the unusable mod.
        let registry = root.join("registry.json");
        let mut legacy: Value = serde_json::from_slice(&fs::read(&registry).unwrap()).unwrap();
        legacy["mods"][earlier]["active"] = json!(true);
        fs::write(&registry, serde_json::to_vec(&legacy).unwrap()).unwrap();
        let earlier_package = root.join("packages/fixture.a-owner/1.0.0/mod.json");
        fs::write(&earlier_package, b"{}").unwrap();

        let host = reopen(&root, pins.clone());
        let settled = host.get_snapshot();
        assert_eq!(settled.revision, active.revision + 1);
        assert_eq!(settled.bubble, active.bubble);
        assert!(view(&settled, usable).active);
        assert!(!view(&settled, earlier).active);
        assert_eq!(
            view(&settled, earlier).disabled.as_deref(),
            Some("E_DIGEST")
        );
        drop(host);

        // Even after repair, the earlier ID cannot displace the durable owner.
        fs::write(earlier_package, earlier_bytes).unwrap();
        let restarted = reopen(&root, pins).get_snapshot();
        assert_eq!(restarted.revision, settled.revision);
        assert_eq!(restarted.bubble, settled.bubble);
        assert!(view(&restarted, usable).active);
        assert!(!view(&restarted, earlier).active);
        assert_eq!(view(&restarted, earlier).disabled, None);
    }

    #[test]
    fn updating_a_disabled_exclusive_mod_does_not_reactivate_it() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let owner = bubble_manifest("fixture.a-owner", "1.0.0", "observe");
        let owner_next = bubble_manifest("fixture.a-owner", "1.1.0", "observe");
        let challenger = bubble_manifest("fixture.b-challenger", "1.0.0", "hide-when-present");
        let owner_path = input(directory.path(), "owner.json", &owner);
        let owner_next_path = input(directory.path(), "owner-next.json", &owner_next);
        let challenger_path = input(directory.path(), "challenger.json", &challenger);
        let pins = vec![
            pin("fixture.a-owner", "1.0.0", &owner),
            pin("fixture.a-owner", "1.1.0", &owner_next),
            pin("fixture.b-challenger", "1.0.0", &challenger),
        ];
        let mut host = Host::open(&root, pins.clone()).unwrap();
        let installed_owner = host.install(&owner_path, 1, 0).unwrap();
        let installed_challenger = host
            .install(&challenger_path, 2, installed_owner.revision)
            .unwrap();
        host.activate("fixture.a-owner", installed_challenger.revision)
            .unwrap();
        drop(host);

        fs::write(
            root.join("packages/fixture.a-owner/1.0.0/mod.json"),
            bubble_manifest("fixture.a-owner", "1.0.0", "show-normal"),
        )
        .unwrap();
        let mut host = reopen(&root, pins.clone());
        let disabled = host.get_snapshot();
        let challenged = host
            .activate("fixture.b-challenger", disabled.revision)
            .unwrap();

        // A repair update is allowed without a conflict and keeps the mod inactive.
        let updated = host
            .update(&owner_next_path, 3, challenged.revision, false)
            .unwrap();
        assert_eq!(view(&updated, "fixture.a-owner").version, "1.1.0");
        assert_eq!(view(&updated, "fixture.a-owner").disabled, None);
        assert!(!view(&updated, "fixture.a-owner").active);
        assert!(view(&updated, "fixture.b-challenger").active);
        assert_eq!(
            updated.bubble.owner.as_deref(),
            Some("fixture.b-challenger")
        );
        drop(host);

        let host = reopen(&root, pins);
        let restarted = host.get_snapshot();
        assert_eq!(restarted.revision, updated.revision);
        assert!(!view(&restarted, "fixture.a-owner").active);
        assert_eq!(
            restarted.bubble.owner.as_deref(),
            Some("fixture.b-challenger")
        );
    }

    #[test]
    fn wrong_host_api_rejects_only_the_offending_package() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let first = manifest("fixture.first", "1.0.0", &[], json!({}));
        let wrong = serde_json::to_vec(&json!({
            "schemaVersion": 1,
            "id": "fixture.wrong-api",
            "version": "1.0.0",
            "hostApi": {"min": "2.0.0", "max": "2.0.0"},
            "capabilities": [],
            "exclusive": [],
            "settings": {},
        }))
        .unwrap();
        let first_path = input(directory.path(), "first.json", &first);
        let wrong_path = input(directory.path(), "wrong.json", &wrong);
        let mut host = Host::open(&root, vec![pin("fixture.first", "1.0.0", &first)]).unwrap();
        let installed = host.install(&first_path, 1, 0).unwrap();
        let active = host.activate("fixture.first", installed.revision).unwrap();

        assert_eq!(
            host.install(&wrong_path, 2, active.revision),
            Err("E_UNSUPPORTED_API")
        );
        assert_eq!(host.get_snapshot(), active);
        assert!(!root.join("packages/fixture.wrong-api").exists());
    }

    #[test]
    fn rolling_back_a_disabled_exclusive_mod_repairs_it_without_reactivating_it() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let first = bubble_manifest("fixture.a-owner", "1.0.0", "observe");
        let second = bubble_manifest("fixture.a-owner", "1.1.0", "observe");
        let challenger = bubble_manifest("fixture.b-challenger", "1.0.0", "hide-when-present");
        let first_path = input(directory.path(), "first.json", &first);
        let second_path = input(directory.path(), "second.json", &second);
        let challenger_path = input(directory.path(), "challenger.json", &challenger);
        let pins = vec![
            pin("fixture.a-owner", "1.0.0", &first),
            pin("fixture.a-owner", "1.1.0", &second),
            pin("fixture.b-challenger", "1.0.0", &challenger),
        ];
        let mut host = Host::open(&root, pins.clone()).unwrap();
        let installed = host.install(&first_path, 1, 0).unwrap();
        let active = host
            .activate("fixture.a-owner", installed.revision)
            .unwrap();
        let updated = host
            .update(&second_path, 2, active.revision, false)
            .unwrap();
        let installed_challenger = host.install(&challenger_path, 3, updated.revision).unwrap();
        drop(host);

        fs::write(
            root.join("packages/fixture.a-owner/1.1.0/mod.json"),
            bubble_manifest("fixture.a-owner", "1.1.0", "show-normal"),
        )
        .unwrap();
        let mut host = reopen(&root, pins.clone());
        let disabled = host.get_snapshot();
        assert_eq!(
            view(&disabled, "fixture.a-owner").disabled.as_deref(),
            Some("E_DIGEST")
        );
        let challenged = host
            .activate("fixture.b-challenger", installed_challenger.revision)
            .unwrap();

        let rolled = host
            .rollback("fixture.a-owner", challenged.revision)
            .unwrap();
        assert_eq!(view(&rolled, "fixture.a-owner").version, "1.0.0");
        assert_eq!(view(&rolled, "fixture.a-owner").disabled, None);
        assert!(!view(&rolled, "fixture.a-owner").active);
        assert!(view(&rolled, "fixture.b-challenger").active);
        assert_eq!(rolled.bubble.owner.as_deref(), Some("fixture.b-challenger"));
    }

    #[test]
    fn failed_reinstall_commit_preserves_the_mirror_of_the_uninstalled_mod() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let data = root.join("data/fixture.data/settings.json");
        let schema = json!({"note": {"type": "boolean", "default": true}});
        let note = manifest("fixture.data", "1.0.0", &[], schema);
        let narrow = manifest("fixture.data", "1.0.0", &[], json!({}));
        let note_path = input(directory.path(), "note.json", &note);
        let narrow_path = input(directory.path(), "narrow.json", &narrow);
        let mut host = Host::open(&root, Vec::new()).unwrap();
        host.approve_import(&note_path, 1, 0).unwrap();
        let installed = host.install(&note_path, 2, 1).unwrap();
        let removed = host.uninstall("fixture.data", installed.revision).unwrap();
        let preserved = fs::read(&data).unwrap();
        assert_eq!(preserved, br#"{"note":true}"#.to_vec());
        let approved = host
            .approve_import(&narrow_path, 3, removed.revision)
            .unwrap();

        // A pre-rename commit failure must not replace data the registry still owns.
        fs::write(root.join("registry.pending"), b"{\"revision\":99").unwrap();
        let failed = host.install(&narrow_path, 4, approved.revision);
        assert_eq!(failed, Err("E_STORAGE"));
        assert_eq!(fs::read(&data).unwrap(), preserved);
        drop(host);

        // Only committed data is reconciled; nothing is committed for this id.
        assert_eq!(fs::read(&data).unwrap(), preserved);
        let reopened = reopen(&root, Vec::new());
        assert!(reopened.get_snapshot().mods.is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn committed_registry_wins_when_the_settings_mirror_cannot_be_written() {
        use std::os::unix::fs::PermissionsExt;
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let schema = json!({"note": {"type": "boolean", "default": true}});
        let first = manifest("fixture.data", "1.0.0", &[], schema.clone());
        let second = manifest("fixture.data", "1.1.0", &[], schema);
        let first_path = input(directory.path(), "first.json", &first);
        let second_path = input(directory.path(), "second.json", &second);
        let pins = vec![
            pin("fixture.data", "1.0.0", &first),
            pin("fixture.data", "1.1.0", &second),
        ];
        let mut host = Host::open(&root, pins.clone()).unwrap();
        let data = root.join("data");
        fs::create_dir(&data).unwrap();
        // A read-only data root makes every derived mirror write fail after the
        // registry transition has already committed.
        fs::set_permissions(&data, fs::Permissions::from_mode(0o500)).unwrap();

        let installed = host.install(&first_path, 1, 0).unwrap();
        assert_eq!(installed.revision, 1);
        assert_eq!(installed.mods[0].settings["note"], json!(true));
        let updated = host
            .update(&second_path, 2, installed.revision, false)
            .unwrap();
        assert_eq!(updated.mods[0].version, "1.1.0");
        let tuned = host
            .set_settings(
                "fixture.data",
                settings(&[("note", json!(false))]),
                updated.revision,
            )
            .unwrap();
        assert_eq!(tuned.mods[0].settings["note"], json!(false));
        let rolled = host.rollback("fixture.data", tuned.revision).unwrap();
        assert_eq!(rolled.mods[0].version, "1.0.0");
        assert_eq!(rolled.mods[0].settings["note"], json!(true));
        assert_eq!(rolled.revision, tuned.revision + 1);
        assert!(!root.join("data/fixture.data/settings.json").exists());
        drop(host);

        // A persistent fault must not fail startup or hide committed state.
        let host = reopen(&root, pins.clone());
        assert_eq!(host.get_snapshot(), rolled);
        drop(host);

        // Healing storage repairs the derived mirror from the registry.
        fs::set_permissions(&data, fs::Permissions::from_mode(0o700)).unwrap();
        let host = reopen(&root, pins);
        assert_eq!(host.get_snapshot(), rolled);
        assert_eq!(
            fs::read_to_string(root.join("data/fixture.data/settings.json")).unwrap(),
            r#"{"note":true}"#
        );
    }

    #[test]
    fn revoked_rollback_digest_stays_inactive_and_unprojected_across_restart() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let first = bubble_manifest("fixture.bubble", "1.0.0", "observe");
        let second = bubble_manifest("fixture.bubble", "1.1.0", "observe");
        let first_path = input(directory.path(), "first.json", &first);
        let second_path = input(directory.path(), "second.json", &second);
        let pins = vec![
            pin("fixture.bubble", "1.0.0", &first),
            pin("fixture.bubble", "1.1.0", &second),
        ];
        let mut host = Host::open(&root, pins.clone()).unwrap();
        let installed = host.install(&first_path, 1, 0).unwrap();
        let active = host.activate("fixture.bubble", installed.revision).unwrap();
        let revoked = host.revoke("fixture.bubble", active.revision).unwrap();
        assert!(!revoked.mods[0].active);
        let updated = host
            .update(&second_path, 2, revoked.revision, false)
            .unwrap();
        assert!(!updated.mods[0].active);
        let reactivated = host.activate("fixture.bubble", updated.revision).unwrap();
        assert!(reactivated.mods[0].active);
        assert_eq!(reactivated.bubble.owner.as_deref(), Some("fixture.bubble"));
        drop(host);

        // The revoked 1.0.0 digest is durable, so its rollback must not carry
        // activation or the exclusive projection after a restart.
        let mut host = reopen(&root, pins.clone());
        assert_eq!(host.get_snapshot(), reactivated);
        let rolled = host
            .rollback("fixture.bubble", reactivated.revision)
            .unwrap();
        assert_eq!(rolled.mods[0].version, "1.0.0");
        assert!(!rolled.mods[0].active);
        assert_eq!(rolled.bubble.owner, None);
        assert_eq!(rolled.bubble.mode, "observe");
        assert_eq!(
            host.activate("fixture.bubble", rolled.revision),
            Err("E_TRUST")
        );
        drop(host);

        let mut host = reopen(&root, pins);
        assert_eq!(host.get_snapshot(), rolled);
        assert_eq!(host.get_snapshot().bubble.owner, None);
        assert_eq!(
            host.activate("fixture.bubble", rolled.revision),
            Err("E_TRUST")
        );
    }

    #[test]
    fn rollback_carries_activation_only_when_the_restored_digest_is_granted() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let first = manifest("fixture.data", "1.0.0", &[], json!({}));
        let second = manifest("fixture.data", "1.1.0", &[], json!({}));
        let first_path = input(directory.path(), "first.json", &first);
        let second_path = input(directory.path(), "second.json", &second);
        let mut host = Host::open(&root, Vec::new()).unwrap();
        host.approve_import(&first_path, 1, 0).unwrap();
        let installed = host.install(&first_path, 2, 1).unwrap();
        let active = host.activate("fixture.data", installed.revision).unwrap();
        let approved = host
            .approve_import(&second_path, 3, active.revision)
            .unwrap();
        let updated = host
            .update(&second_path, 4, approved.revision, false)
            .unwrap();
        assert!(updated.mods[0].active);

        // The update moved the grant to 1.1.0, so 1.0.0 cannot carry activation.
        let rolled = host.rollback("fixture.data", updated.revision).unwrap();
        assert_eq!(rolled.mods[0].version, "1.0.0");
        assert!(!rolled.mods[0].active);
    }

    #[cfg(unix)]
    #[test]
    fn failed_detach_durability_keeps_the_package_reachable_across_revisions() {
        use std::os::unix::fs::PermissionsExt;
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let first = manifest("fixture.first", "1.0.0", &[], json!({}));
        let second = manifest("fixture.second", "1.0.0", &[], json!({}));
        let first_path = input(directory.path(), "first.json", &first);
        let second_path = input(directory.path(), "second.json", &second);
        let mut host = Host::open(&root, Vec::new()).unwrap();
        host.approve_import(&first_path, 1, 0).unwrap();
        host.approve_import(&second_path, 2, 1).unwrap();
        let installed = host.install(&first_path, 3, 2).unwrap();
        let both = host.install(&second_path, 4, installed.revision).unwrap();
        let packages = root.join("packages");
        // An unreadable package tree injects the detach durability failure.
        fs::set_permissions(&packages, fs::Permissions::from_mode(0o300)).unwrap();
        let failed = host.uninstall("fixture.first", both.revision);
        assert_eq!(failed, Err("E_STORAGE"));
        fs::set_permissions(&packages, fs::Permissions::from_mode(0o700)).unwrap();
        assert!(root.join("packages/fixture.first/1.0.0/mod.json").is_file());

        // An unrelated later revision must not strand the committed package.
        host.activate("fixture.second", both.revision).unwrap();
        drop(host);
        let snapshot = reopen(&root, Vec::new()).get_snapshot();
        assert_eq!(snapshot.mods.len(), 2);
        assert_eq!(view(&snapshot, "fixture.first").disabled, None);
    }

    /// R4-003 x b315161: the handoff must also release the claim when the
    /// derived settings mirror is unwritable, and the release must survive a
    /// repair plus restart without a settle commit.
    #[cfg(unix)]
    #[test]
    fn handoff_releases_a_disabled_claim_while_the_settings_mirror_is_unwritable() {
        use std::os::unix::fs::PermissionsExt;
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let owner = bubble_manifest("fixture.a-owner", "1.0.0", "observe");
        let challenger = bubble_manifest("fixture.b-challenger", "1.0.0", "show-normal");
        let owner_path = input(directory.path(), "owner.json", &owner);
        let challenger_path = input(directory.path(), "challenger.json", &challenger);
        let pins = vec![
            pin("fixture.a-owner", "1.0.0", &owner),
            pin("fixture.b-challenger", "1.0.0", &challenger),
        ];
        let mut host = Host::open(&root, pins.clone()).unwrap();
        let installed_owner = host.install(&owner_path, 1, 0).unwrap();
        let installed_challenger = host
            .install(&challenger_path, 2, installed_owner.revision)
            .unwrap();
        host.activate("fixture.a-owner", installed_challenger.revision)
            .unwrap();
        drop(host);

        // Different committed bytes disable only the owner on the next open.
        fs::write(
            root.join("packages/fixture.a-owner/1.0.0/mod.json"),
            bubble_manifest("fixture.a-owner", "1.0.0", "show-normal"),
        )
        .unwrap();
        let data = root.join("data");
        fs::create_dir_all(&data).unwrap();
        // From here every derived mirror write fails; the registry stays sound.
        fs::set_permissions(&data, fs::Permissions::from_mode(0o500)).unwrap();
        let mut host = reopen(&root, pins.clone());
        let disabled = host.get_snapshot();
        assert_eq!(
            view(&disabled, "fixture.a-owner").disabled.as_deref(),
            Some("E_DIGEST")
        );
        assert_eq!(disabled.bubble.owner, None);

        let handed = host
            .activate("fixture.b-challenger", disabled.revision)
            .unwrap();
        assert_eq!(handed.bubble.owner.as_deref(), Some("fixture.b-challenger"));
        assert_eq!(handed.bubble.mode, "show-normal");
        assert!(!view(&handed, "fixture.a-owner").active);
        drop(host);

        // Healing the mirror and repairing the old package revives neither.
        fs::set_permissions(&data, fs::Permissions::from_mode(0o700)).unwrap();
        fs::write(root.join("packages/fixture.a-owner/1.0.0/mod.json"), &owner).unwrap();
        let repaired = reopen(&root, pins).get_snapshot();
        // Only the disabled flag changes: the release needs no settle commit.
        assert_eq!(repaired.revision, handed.revision);
        assert_eq!(repaired.bubble, handed.bubble);
        assert_eq!(view(&repaired, "fixture.a-owner").disabled, None);
        assert!(!view(&repaired, "fixture.a-owner").active);
        assert_eq!(
            repaired.bubble.owner.as_deref(),
            Some("fixture.b-challenger")
        );
    }

    /// R4-003 x e18f893: rollback reprieves a disabled exclusive mod, so the
    /// already-released claim must not come back as a stale conflict or owner.
    #[test]
    fn rollback_after_a_handoff_never_reinstates_the_released_claim() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let owner = bubble_manifest("fixture.a-owner", "1.0.0", "observe");
        let owner_next = bubble_manifest("fixture.a-owner", "1.1.0", "observe");
        let challenger = bubble_manifest("fixture.b-challenger", "1.0.0", "hide-when-present");
        let owner_path = input(directory.path(), "owner.json", &owner);
        let owner_next_path = input(directory.path(), "owner-next.json", &owner_next);
        let challenger_path = input(directory.path(), "challenger.json", &challenger);
        let pins = vec![
            pin("fixture.a-owner", "1.0.0", &owner),
            pin("fixture.a-owner", "1.1.0", &owner_next),
            pin("fixture.b-challenger", "1.0.0", &challenger),
        ];
        let mut host = Host::open(&root, pins.clone()).unwrap();
        let installed_owner = host.install(&owner_path, 1, 0).unwrap();
        let installed_challenger = host
            .install(&challenger_path, 2, installed_owner.revision)
            .unwrap();
        let active_owner = host
            .activate("fixture.a-owner", installed_challenger.revision)
            .unwrap();
        let updated = host
            .update(&owner_next_path, 3, active_owner.revision, false)
            .unwrap();
        assert!(view(&updated, "fixture.a-owner").active);
        drop(host);

        fs::write(
            root.join("packages/fixture.a-owner/1.1.0/mod.json"),
            bubble_manifest("fixture.a-owner", "1.1.0", "show-normal"),
        )
        .unwrap();
        let mut host = reopen(&root, pins.clone());
        let disabled = host.get_snapshot();
        let handed = host
            .activate("fixture.b-challenger", disabled.revision)
            .unwrap();
        assert_eq!(handed.bubble.owner.as_deref(), Some("fixture.b-challenger"));

        // The repaired-by-rollback owner must not carry the claim it lost.
        let rolled = host.rollback("fixture.a-owner", handed.revision).unwrap();
        assert_eq!(view(&rolled, "fixture.a-owner").version, "1.0.0");
        assert_eq!(view(&rolled, "fixture.a-owner").disabled, None);
        assert!(!view(&rolled, "fixture.a-owner").active);
        assert_eq!(rolled.bubble.owner.as_deref(), Some("fixture.b-challenger"));
        drop(host);

        let restarted = reopen(&root, pins).get_snapshot();
        assert_eq!(restarted, rolled);
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn launch_input_requires_the_exact_approved_active_process() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let (path, bytes) = process_fixture(directory.path(), json!({}));
        let mut host = Host::open(&root, vec![pin("fixture.worker", "1.0.0", &bytes)]).unwrap();
        assert_eq!(host.launch_input("fixture.missing").err(), Some(NOT_FOUND));

        let installed = host.install(&path, 1, 0).unwrap();
        assert_eq!(host.launch_input("fixture.worker").err(), Some(NOT_ACTIVE));
        let active = host.activate("fixture.worker", installed.revision).unwrap();
        let input = host.launch_input("fixture.worker").unwrap();
        assert_eq!(input.manifest.id, "fixture.worker");
        assert_eq!(input.manifest.capabilities, ["status.publish"]);
        assert_eq!(input.package_dir, root.join("packages/fixture.worker/1.0.0"));
        assert_eq!(input.data_dir, root.join("data/fixture.worker"));

        let package = root.join("packages/fixture.worker/1.0.0/mod.json");
        fs::write(&package, b"{}").unwrap();
        assert_eq!(host.launch_input("fixture.worker").err(), Some(NOT_ACTIVE));
        fs::write(&package, &bytes).unwrap();

        host.state.mods.get_mut("fixture.worker").unwrap().capabilities =
            vec!["audio.frames".to_owned()];
        assert_eq!(host.launch_input("fixture.worker").err(), Some(NOT_ACTIVE));
        host.state.mods.get_mut("fixture.worker").unwrap().capabilities =
            vec!["status.publish".to_owned()];
        host.state
            .mods
            .get_mut("fixture.worker")
            .unwrap()
            .provenance
            .approval = ApprovalKind::LocalApproval;
        assert_eq!(host.launch_input("fixture.worker").err(), Some(NOT_ACTIVE));
        assert_eq!(host.get_snapshot().revision, active.revision);
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn launch_input_distinguishes_non_process_and_safe_mode() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let contribution = manifest("fixture.data", "1.0.0", &[], json!({}));
        let contribution_path = input(directory.path(), "data.json", &contribution);
        let (process_path, process_bytes) = process_fixture(directory.path(), json!({}));
        let pins = vec![
            pin("fixture.data", "1.0.0", &contribution),
            pin("fixture.worker", "1.0.0", &process_bytes),
        ];
        let mut host = Host::open(&root, pins).unwrap();
        let contribution = host.install(&contribution_path, 1, 0).unwrap();
        let active = host.activate("fixture.data", contribution.revision).unwrap();
        assert_eq!(host.launch_input("fixture.data").err(), Some(NOT_PROCESS));
        let process = host.install(&process_path, 2, active.revision).unwrap();
        let active = host.activate("fixture.worker", process.revision).unwrap();
        assert!(host.launch_input("fixture.worker").is_ok());
        drop(host);

        let host = reopen_in_safe_mode(&root, Vec::new());
        assert_eq!(host.launch_input("fixture.worker").err(), Some(SAFE_MODE));
        assert_eq!(host.get_snapshot().revision, active.revision);
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn prepare_launch_delivers_exact_settings_and_keeps_the_file_until_purge() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let (path, bytes) = process_fixture(
            directory.path(),
            json!({
                "enabled": {"type": "boolean", "default": true},
                "label": {"type": "string", "maxLength": 8, "default": "auto"},
                "mode": {"type": "enum", "values": ["observe", "show-normal"], "default": "observe"},
            }),
        );
        let mut host = Host::open(&root, vec![pin("fixture.worker", "1.0.0", &bytes)]).unwrap();
        let installed = host.install(&path, 1, 0).unwrap();
        let active = host.activate("fixture.worker", installed.revision).unwrap();
        let launch = root.join("data/fixture.worker/launch-settings.json");
        let mirror = root.join("data/fixture.worker/settings.json");
        let before = fs::read(&mirror).unwrap();
        host.prepare_launch("fixture.worker").unwrap();
        assert_eq!(
            fs::read(&launch).unwrap(),
            br#"{"schemaVersion":1,"modId":"fixture.worker","values":{"enabled":true,"label":"auto","mode":"observe"}}"#
        );
        assert_eq!(fs::read(&mirror).unwrap(), before);

        // Empty strings are values, and each launch rewrites the current settings.
        let changed = host
            .set_settings("fixture.worker", settings(&[("label", json!(""))]), active.revision)
            .unwrap();
        host.prepare_launch("fixture.worker").unwrap();
        assert_eq!(
            fs::read(&launch).unwrap(),
            br#"{"schemaVersion":1,"modId":"fixture.worker","values":{"enabled":true,"label":"","mode":"observe"}}"#
        );
        let mirror_now = fs::read(&mirror).unwrap();
        host.prepare_launch("fixture.worker").unwrap();
        assert_eq!(fs::read(&mirror).unwrap(), mirror_now);

        let stopped = host.deactivate("fixture.worker", changed.revision).unwrap();
        assert!(launch.exists());
        let uninstalled = host.uninstall("fixture.worker", stopped.revision).unwrap();
        assert!(launch.exists());
        let purged = host.purge("fixture.worker", uninstalled.revision, true).unwrap();
        assert!(!launch.exists());
        assert_eq!(purged.revision, uninstalled.revision);
    }

    #[test]
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    fn prepare_launch_refuses_invalid_stored_settings_before_writing() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let (path, bytes) = process_fixture(
            directory.path(),
            json!({"enabled": {"type": "boolean", "default": true}}),
        );
        let mut host = Host::open(&root, vec![pin("fixture.worker", "1.0.0", &bytes)]).unwrap();
        let installed = host.install(&path, 1, 0).unwrap();
        let active = host.activate("fixture.worker", installed.revision).unwrap();
        host.state
            .mods
            .get_mut("fixture.worker")
            .unwrap()
            .settings
            .insert("enabled".to_owned(), json!("yes"));
        assert_eq!(host.prepare_launch("fixture.worker").err(), Some(STORAGE));
        assert!(!root.join("data/fixture.worker/launch-settings.json").exists());
        assert_eq!(host.get_snapshot().revision, active.revision);
    }

    #[test]
    fn checked_activation_changes_run_the_stop_hook_after_the_revision_guard() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let bytes = manifest("fixture.data", "1.0.0", &[], json!({}));
        let path = input(directory.path(), "input.json", &bytes);
        let mut host = Host::open(&root, Vec::new()).unwrap();
        let approved = host.approve_import(&path, 1, 0).unwrap();
        let installed = host.install(&path, 2, approved.revision).unwrap();
        let active = host.activate("fixture.data", installed.revision).unwrap();

        let calls = std::cell::Cell::new(0);
        let blocked = || {
            calls.set(calls.get() + 1);
            Err("E_BUSY")
        };
        // A stale revision is refused before the hook can stop anything.
        assert_eq!(
            host.deactivate_checked("fixture.data", active.revision + 1, &blocked),
            Err("E_CONFLICT")
        );
        assert_eq!(calls.get(), 0);
        assert_eq!(host.get_snapshot(), active);

        // A failed stop leaves the active mod, the revision and the registry
        // exactly as they were.
        let registry = fs::read(root.join("registry.json")).unwrap();
        assert_eq!(
            host.deactivate_checked("fixture.data", active.revision, &blocked),
            Err("E_BUSY")
        );
        assert_eq!(calls.get(), 1);
        assert_eq!(host.get_snapshot(), active);
        assert_eq!(fs::read(root.join("registry.json")).unwrap(), registry);

        let deactivated = host
            .deactivate_checked("fixture.data", active.revision, || Ok(()))
            .unwrap();
        assert!(!deactivated.mods[0].active);
        assert_eq!(deactivated.revision, active.revision + 1);
    }

    #[test]
    fn checked_uninstall_and_revoke_abort_before_any_registry_or_file_change() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let bytes = manifest("fixture.data", "1.0.0", &[], json!({}));
        let path = input(directory.path(), "input.json", &bytes);
        let mut host = Host::open(&root, Vec::new()).unwrap();
        let approved = host.approve_import(&path, 1, 0).unwrap();
        let installed = host.install(&path, 2, approved.revision).unwrap();
        let active = host.activate("fixture.data", installed.revision).unwrap();
        let registry = fs::read(root.join("registry.json")).unwrap();
        let package = root.join("packages/fixture.data/1.0.0/mod.json");

        assert_eq!(
            host.uninstall_checked("fixture.data", active.revision, || Err("E_BUSY")),
            Err("E_BUSY")
        );
        assert_eq!(host.get_snapshot(), active);
        assert_eq!(fs::read(root.join("registry.json")).unwrap(), registry);
        assert_eq!(fs::read(&package).unwrap(), bytes);

        assert_eq!(
            host.revoke_checked("fixture.data", active.revision, || Err("E_BUSY")),
            Err("E_BUSY")
        );
        assert_eq!(host.get_snapshot(), active);
        assert_eq!(fs::read(root.join("registry.json")).unwrap(), registry);

        // The unhooked methods keep their previous behavior.
        let removed = host.uninstall("fixture.data", active.revision).unwrap();
        assert_eq!(removed.revision, active.revision + 1);
        assert!(removed.mods.is_empty());
        assert!(!package.exists());
    }

    // --- U2b-2: the host accessors over the per-screen records store ---

    fn screens_fixture(id: &str, version: &str, max_records: u32) -> Vec<u8> {
        serde_json::to_vec(&json!({
            "schemaVersion": 3,
            "kind": "screens",
            "id": id,
            "version": version,
            "hostApi": {"min": "1.0.0", "max": "1.0.0"},
            "capabilities": ["ui.screens"],
            "settings": {},
            "screen": {
                "id": "list",
                "title": "Fixture",
                "titleField": "name",
                "maxRecords": max_records,
                "fields": [
                    {"id": "name", "label": "Name", "type": "string", "maxLength": 80, "default": ""},
                ],
                "actions": ["create", "edit"],
            },
        }))
        .unwrap()
    }

    fn doc(revision: u64, ids: &[&str]) -> RecordsDocument {
        // One past the highest numeric suffix, so the fixture is a document the
        // format accepts; tests that need another counter set it themselves.
        let next_id = ids
            .iter()
            .filter_map(|id| id.strip_prefix('r'))
            .filter_map(|digits| digits.parse::<u64>().ok())
            .max()
            .unwrap_or(0)
            + 1;
        RecordsDocument {
            schema: records::SCHEMA_VERSION,
            revision,
            next_id,
            selection: None,
            records: ids
                .iter()
                .map(|id| Record {
                    id: (*id).to_owned(),
                    values: BTreeMap::new(),
                })
                .collect(),
        }
    }

    /// Unwraps a loaded document; every other outcome is a named failure.
    fn loaded(outcome: Result<RecordsLoad, &'static str>) -> RecordsDocument {
        match outcome {
            Ok(RecordsLoad::Loaded(document)) => document,
            Ok(RecordsLoad::Missing) => panic!("expected a stored document, found none"),
            Ok(RecordsLoad::Incompatible(reason)) => panic!("expected a document, got {reason}"),
            Err(error) => panic!("expected a document, got {error}"),
        }
    }

    /// Installs and activates one screens fixture; its temp directory must
    /// outlive the host.
    fn screens_host(id: &str, max_records: u32) -> (tempfile::TempDir, PathBuf, Host) {
        let directory = tempfile::tempdir().unwrap();
        let bytes = screens_fixture(id, "1.0.0", max_records);
        let path = input(directory.path(), "screens.json", &bytes);
        let root = directory.path().join("host");
        let mut host = Host::open(&root, vec![pin(id, "1.0.0", &bytes)]).unwrap();
        let installed = host.install(&path, 1, 0).unwrap();
        host.activate(id, installed.revision).unwrap();
        (directory, root, host)
    }

    /// A screens fixture whose declared screen exercises every closed field
    /// type, one required field and a chosen action set.
    fn record_fixture(actions: &[&str], max_records: u32) -> Vec<u8> {
        serde_json::to_vec(&json!({
            "schemaVersion": 3,
            "kind": "screens",
            "id": "fixture.screens",
            "version": "1.0.0",
            "hostApi": {"min": "1.0.0", "max": "1.0.0"},
            "capabilities": ["ui.screens"],
            "settings": {},
            "screen": {
                "id": "list",
                "title": "Fixture",
                "titleField": "name",
                "maxRecords": max_records,
                "fields": [
                    {"id": "name", "label": "Name", "type": "string", "maxLength": 8, "default": "draft"},
                    {"id": "level", "label": "Level", "type": "integer", "min": 1, "max": 5, "default": 1},
                    {"id": "kind", "label": "Kind", "type": "enum", "values": ["a", "b"], "default": "a"},
                    {"id": "notes", "label": "Notes", "type": "text", "maxLength": 8192, "default": ""},
                    {"id": "ready", "label": "Ready", "required": true, "type": "boolean", "default": false}
                ],
                "actions": actions,
            },
        }))
        .unwrap()
    }

    /// Installs and activates the record fixture; its temp directory must
    /// outlive the host.
    fn record_host(actions: &[&str], max_records: u32) -> (tempfile::TempDir, PathBuf, Host) {
        let directory = tempfile::tempdir().unwrap();
        let id = "fixture.screens";
        let bytes = record_fixture(actions, max_records);
        let path = input(directory.path(), "records.json", &bytes);
        let root = directory.path().join("host");
        let mut host = Host::open(&root, vec![pin(id, "1.0.0", &bytes)]).unwrap();
        let installed = host.install(&path, 1, 0).unwrap();
        host.activate(id, installed.revision).unwrap();
        (directory, root, host)
    }

    fn write(pairs: &[(&str, Value)]) -> BTreeMap<String, Value> {
        pairs
            .iter()
            .map(|(key, value)| ((*key).to_owned(), value.clone()))
            .collect()
    }

    fn defined() -> BTreeMap<String, Value> {
        write(&[
            ("name", json!("one")),
            ("level", json!(2)),
            ("ready", json!(true)),
        ])
    }

    #[test]
    fn records_round_trip_through_the_host_without_moving_the_registry_revision() {
        let id = "fixture.screens";
        let (_directory, root, mut host) = screens_host(id, 4);
        let records = root.join("data/fixture.screens/screens/list.json");
        assert!(matches!(
            host.load_records(id, "list"),
            Ok(RecordsLoad::Missing)
        ));
        assert_eq!(
            host.save_records(id, "list", 0, &doc(0, &["one", "two"])),
            Ok(1)
        );
        assert_eq!(
            loaded(host.load_records(id, "list")),
            doc(1, &["one", "two"])
        );
        assert!(records.is_file());
        // Records carry their own revision: no records write is a registry move.
        let registry = host.get_snapshot().revision;
        assert_eq!(host.save_records(id, "list", 1, &doc(1, &["one"])), Ok(2));
        assert_eq!(host.get_snapshot().revision, registry);
    }

    #[test]
    fn records_are_refused_for_an_unknown_undeclared_or_inactive_mod() {
        let directory = tempfile::tempdir().unwrap();
        let id = "fixture.screens";
        let bytes = screens_fixture(id, "1.0.0", 4);
        let path = input(directory.path(), "screens.json", &bytes);
        let root = directory.path().join("host");
        let mut host = Host::open(&root, vec![pin(id, "1.0.0", &bytes)]).unwrap();
        let installed = host.install(&path, 1, 0).unwrap();

        // Installed but never activated: no data surface, and no reason disclosed.
        assert_eq!(host.load_records(id, "list").err(), Some(NOT_FOUND));
        assert_eq!(
            host.save_records(id, "list", 0, &doc(0, &[])),
            Err(NOT_FOUND)
        );
        let active = host.activate(id, installed.revision).unwrap();
        // Only the one screen id the installed manifest declares is addressable.
        assert_eq!(host.load_records(id, "other").err(), Some(NOT_FOUND));
        assert_eq!(
            host.save_records(id, "other", 0, &doc(0, &[])),
            Err(NOT_FOUND)
        );
        assert_eq!(
            host.load_records("ghost.mod", "list").err(),
            Some(NOT_FOUND)
        );
        let saved = host.save_records(id, "list", 0, &doc(0, &["one"])).unwrap();
        // Deactivating keeps the document and withdraws the access again.
        host.deactivate(id, active.revision).unwrap();
        assert_eq!(host.load_records(id, "list").err(), Some(NOT_FOUND));
        assert_eq!(
            host.save_records(id, "list", saved, &doc(saved, &["two"])),
            Err(NOT_FOUND)
        );
        let records = root.join("data/fixture.screens/screens/list.json");
        assert!(records.is_file());
    }

    #[test]
    fn records_are_refused_for_a_contribution_mod() {
        let directory = tempfile::tempdir().unwrap();
        let bytes = manifest("fixture.data", "1.0.0", &[], json!({}));
        let path = input(directory.path(), "input.json", &bytes);
        let root = directory.path().join("host");
        let mut host = Host::open(&root, vec![pin("fixture.data", "1.0.0", &bytes)]).unwrap();
        host.install(&path, 1, 0).unwrap();

        assert_eq!(
            host.load_records("fixture.data", "list").err(),
            Some("E_NOT_SCREEN")
        );
        assert_eq!(
            host.save_records("fixture.data", "list", 0, &doc(0, &[])),
            Err("E_NOT_SCREEN")
        );
    }

    #[cfg(all(
        target_os = "linux",
        any(target_arch = "x86_64", target_arch = "aarch64")
    ))]
    #[test]
    fn records_are_refused_for_a_process_mod() {
        let directory = tempfile::tempdir().unwrap();
        let (path, bytes) = process_fixture(directory.path(), json!({}));
        let root = directory.path().join("host");
        let mut host = Host::open(&root, vec![pin("fixture.worker", "1.0.0", &bytes)]).unwrap();
        host.install(&path, 1, 0).unwrap();

        assert_eq!(
            host.load_records("fixture.worker", "list").err(),
            Some("E_NOT_SCREEN")
        );
        assert_eq!(
            host.save_records("fixture.worker", "list", 0, &doc(0, &[])),
            Err("E_NOT_SCREEN")
        );
    }

    #[test]
    fn every_call_revalidates_the_installed_package_bytes() {
        let id = "fixture.screens";
        let (_directory, root, mut host) = screens_host(id, 4);
        let saved = host.save_records(id, "list", 0, &doc(0, &["one"])).unwrap();
        let records = root.join("data/fixture.screens/screens/list.json");
        let stored = fs::read(&records).unwrap();

        // Same id and version, different bytes: the registry digest is now stale
        // and the damaged package names that, instead of hiding it.
        let package = root.join("packages/fixture.screens/1.0.0/mod.json");
        fs::write(&package, screens_fixture(id, "1.0.0", 5)).unwrap();
        assert_eq!(host.load_records(id, "list").err(), Some(DIGEST));
        assert_eq!(
            host.save_records(id, "list", saved, &doc(saved, &["two"])),
            Err(DIGEST)
        );
        assert_eq!(fs::read(&records).unwrap(), stored);
    }

    #[test]
    fn the_declared_screen_bound_governs_the_host_accessors() {
        let id = "fixture.screens";
        let (_directory, _root, mut host) = screens_host(id, 2);
        assert_eq!(
            host.save_records(id, "list", 0, &doc(0, &["a", "b", "c"])),
            Err("E_RECORD_LIMIT")
        );
        assert_eq!(
            host.save_records(id, "list", 0, &doc(0, &["a", "b"])),
            Ok(1)
        );
        assert_eq!(loaded(host.load_records(id, "list")).records.len(), 2);
    }

    #[test]
    fn records_survive_deactivation_uninstall_and_reinstall() {
        let id = "fixture.screens";
        let (directory, root, mut host) = screens_host(id, 4);
        host.save_records(id, "list", 0, &doc(0, &["one"])).unwrap();
        let active = host.get_snapshot().revision;
        let deactivated = host.deactivate(id, active).unwrap();
        let reactivated = host.activate(id, deactivated.revision).unwrap();
        assert_eq!(loaded(host.load_records(id, "list")), doc(1, &["one"]));

        let records = root.join("data/fixture.screens/screens/list.json");
        let kept = fs::read(&records).unwrap();
        let removed = host.uninstall(id, reactivated.revision).unwrap();
        assert_eq!(fs::read(&records).unwrap(), kept);
        let bytes = screens_fixture(id, "1.0.0", 4);
        let path = input(directory.path(), "again.json", &bytes);
        let reinstalled = host.install(&path, 2, removed.revision).unwrap();
        host.activate(id, reinstalled.revision).unwrap();
        assert_eq!(loaded(host.load_records(id, "list")), doc(1, &["one"]));
        // The surviving document keeps its own revision across the reinstall.
        assert_eq!(
            host.save_records(id, "list", 1, &doc(1, &["one", "two"])),
            Ok(2)
        );
    }

    #[test]
    fn purge_deletes_records_only_when_confirmed() {
        let id = "fixture.screens";
        let (_directory, root, mut host) = screens_host(id, 4);
        host.save_records(id, "list", 0, &doc(0, &["one"])).unwrap();
        let revision = host.get_snapshot().revision;
        let removed = host.uninstall(id, revision).unwrap();
        let records = root.join("data/fixture.screens/screens/list.json");

        assert_eq!(
            host.purge(id, removed.revision, false),
            Err("E_UNAUTHORIZED")
        );
        assert_eq!(host.get_snapshot().revision, removed.revision);
        assert!(records.is_file());
        host.purge(id, removed.revision, true).unwrap();
        assert!(!root.join("data/fixture.screens").exists());
    }

    #[test]
    fn records_are_isolated_between_two_screens_mods() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let (first, second) = ("fixture.screens.a", "fixture.screens.b");
        let first_bytes = screens_fixture(first, "1.0.0", 4);
        let second_bytes = screens_fixture(second, "1.0.0", 4);
        let first_path = input(directory.path(), "a.json", &first_bytes);
        let second_path = input(directory.path(), "b.json", &second_bytes);
        let pins = vec![
            pin(first, "1.0.0", &first_bytes),
            pin(second, "1.0.0", &second_bytes),
        ];
        let mut host = Host::open(&root, pins).unwrap();
        let installed = host.install(&first_path, 1, 0).unwrap();
        let installed = host.install(&second_path, 2, installed.revision).unwrap();
        let mut revision = installed.revision;
        for id in [first, second] {
            revision = host.activate(id, revision).unwrap().revision;
        }

        // The same declared screen id on both packages, two separate documents.
        for (id, record) in [(first, "a"), (second, "b")] {
            host.save_records(id, "list", 0, &doc(0, &[record]))
                .unwrap();
        }
        assert_eq!(loaded(host.load_records(first, "list")), doc(1, &["a"]));
        assert_eq!(loaded(host.load_records(second, "list")), doc(1, &["b"]));
    }

    #[test]
    fn a_lowered_declared_bound_refuses_the_save_without_rewriting() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let id = "fixture.screens";
        let bytes = screens_fixture(id, "1.0.0", 3);
        let lowered = screens_fixture(id, "1.1.0", 2);
        let path = input(directory.path(), "v1.json", &bytes);
        let next = input(directory.path(), "v2.json", &lowered);
        let pins = vec![pin(id, "1.0.0", &bytes), pin(id, "1.1.0", &lowered)];
        let mut host = Host::open(&root, pins).unwrap();
        let installed = host.install(&path, 1, 0).unwrap();
        let active = host.activate(id, installed.revision).unwrap();
        host.save_records(id, "list", 0, &doc(0, &["a", "b", "c"]))
            .unwrap();
        let updated = host.update(&next, 2, active.revision, false).unwrap();
        assert_eq!(updated.revision, active.revision + 1);

        let records = root.join("data/fixture.screens/screens/list.json");
        let stored = fs::read(&records).unwrap();
        // The stored document exceeds the new bound: reported, never repaired.
        assert!(matches!(
            host.load_records(id, "list"),
            Ok(RecordsLoad::Incompatible("E_RECORD_LIMIT"))
        ));
        // A document that does fit still may not replace the incompatible one.
        assert_eq!(
            host.save_records(id, "list", 1, &doc(1, &["a", "b"])),
            Err("E_DATA_INCOMPATIBLE")
        );
        assert_eq!(fs::read(&records).unwrap(), stored);
    }

    #[test]
    fn safe_mode_refuses_every_screen_record_accessor_without_a_change() {
        let id = "fixture.screens";
        let actions = ["create", "edit", "delete", "select"];
        let (_directory, root, mut host) = record_host(&actions, 4);
        let written = host.create_record(id, "list", 0, defined()).unwrap();
        let records = root.join("data/fixture.screens/screens/list.json");
        let stored = fs::read(&records).unwrap();
        let registry = host.get_snapshot().revision;
        drop(host);

        // Safe mode is host-wide state, so every record accessor refuses before
        // it reads a package or a document.
        let bytes = record_fixture(&actions, 4);
        let mut host = reopen_in_safe_mode(&root, vec![pin(id, "1.0.0", &bytes)]);
        assert_eq!(host.load_records(id, "list").err(), Some("E_SAFE_MODE"));
        assert_eq!(
            host.save_records(
                id,
                "list",
                written.revision,
                &doc(written.revision, &["r1"])
            ),
            Err("E_SAFE_MODE")
        );
        assert_eq!(
            host.create_record(id, "list", written.revision, defined()),
            Err("E_SAFE_MODE")
        );
        assert_eq!(
            host.edit_record(id, "list", written.revision, "r1", defined()),
            Err("E_SAFE_MODE")
        );
        assert_eq!(
            host.delete_record(id, "list", written.revision, "r1"),
            Err("E_SAFE_MODE")
        );
        assert_eq!(
            host.select_record(id, "list", written.revision, "r1"),
            Err("E_SAFE_MODE")
        );
        // No refusal changed the document or moved the registry revision.
        assert_eq!(fs::read(&records).unwrap(), stored);
        assert_eq!(host.get_snapshot().revision, registry);
        drop(host);

        // The same document is still served once safe mode is over.
        let host = reopen(&root, Vec::new());
        let served = loaded(host.load_records(id, "list"));
        assert_eq!(served.revision, written.revision);
        assert_eq!(served.records.len(), 1);
        assert_eq!(served.records[0].id, "r1");
    }

    #[test]
    fn a_damaged_package_reports_its_own_error_code() {
        let id = "fixture.screens";
        let (_directory, root, mut host) = record_host(&["create"], 4);
        let written = host.create_record(id, "list", 0, defined()).unwrap();
        let records = root.join("data/fixture.screens/screens/list.json");
        let stored = fs::read(&records).unwrap();
        let registry = host.get_snapshot().revision;
        let package = root.join("packages/fixture.screens/1.0.0/mod.json");
        let installed = fs::read(&package).unwrap();

        // Bytes that cannot be read at all.
        fs::remove_file(&package).unwrap();
        assert_eq!(host.load_records(id, "list").err(), Some("E_STORAGE"));

        // Bytes that no longer match the registered digest.
        fs::write(&package, record_fixture(&["create"], 5)).unwrap();
        assert_eq!(host.load_records(id, "list").err(), Some("E_DIGEST"));

        // A manifest that does not validate, reachable only because the digest
        // matches the damaged bytes.
        let invalid = b"{}".to_vec();
        fs::write(&package, &invalid).unwrap();
        host.state.mods.get_mut(id).unwrap().digest = import::sha256(&invalid);
        assert_eq!(host.load_records(id, "list").err(), Some("E_SCHEMA"));

        // A manifest that validates as another kind than the registry recorded.
        let other = manifest(id, "1.0.0", &[], json!({}));
        fs::write(&package, &other).unwrap();
        host.state.mods.get_mut(id).unwrap().digest = import::sha256(&other);
        assert_eq!(host.load_records(id, "list").err(), Some("E_SCHEMA"));

        // Every refusal left the stored document and the registry alone, and a
        // repaired package serves it again.
        assert_eq!(fs::read(&records).unwrap(), stored);
        assert_eq!(host.get_snapshot().revision, registry);
        fs::write(&package, &installed).unwrap();
        host.state.mods.get_mut(id).unwrap().digest = import::sha256(&installed);
        assert_eq!(
            loaded(host.load_records(id, "list")).revision,
            written.revision
        );
    }

    #[test]
    fn the_optional_screen_read_skips_only_the_declared_id_check() {
        let id = "fixture.screens";
        let (_directory, root, mut host) = record_host(&["create"], 4);
        let written = host.create_record(id, "list", 0, defined()).unwrap();
        let records = root.join("data/fixture.screens/screens/list.json");
        let stored = fs::read(&records).unwrap();
        let registry = host.get_snapshot().revision;

        // No screen id resolves the one declared screen; a wrong explicit id is
        // still refused.
        let (screen, load) = host.load_records_with_screen(id, None).unwrap();
        assert_eq!(screen.id(), "list");
        assert!(
            matches!(load, RecordsLoad::Loaded(document) if document.revision == written.revision)
        );
        assert_eq!(
            host.load_records_with_screen(id, Some("other")).err(),
            Some(NOT_FOUND)
        );

        // Damaged packages name their own failure through the same optional path.
        let package = root.join("packages/fixture.screens/1.0.0/mod.json");
        let installed = fs::read(&package).unwrap();
        fs::remove_file(&package).unwrap();
        assert_eq!(host.load_records_with_screen(id, None).err(), Some(STORAGE));
        fs::write(&package, record_fixture(&["create"], 5)).unwrap();
        assert_eq!(host.load_records_with_screen(id, None).err(), Some(DIGEST));
        let invalid = b"{}".to_vec();
        fs::write(&package, &invalid).unwrap();
        host.state.mods.get_mut(id).unwrap().digest = import::sha256(&invalid);
        assert_eq!(host.load_records_with_screen(id, None).err(), Some(SCHEMA));
        let other = manifest(id, "1.0.0", &[], json!({}));
        fs::write(&package, &other).unwrap();
        host.state.mods.get_mut(id).unwrap().digest = import::sha256(&other);
        assert_eq!(host.load_records_with_screen(id, None).err(), Some(SCHEMA));
        assert_eq!(fs::read(&records).unwrap(), stored);
        assert_eq!(host.get_snapshot().revision, registry);

        // A repaired package serves the declared screen's document again.
        fs::write(&package, &installed).unwrap();
        host.state.mods.get_mut(id).unwrap().digest = import::sha256(&installed);
        let (screen, load) = host.load_records_with_screen(id, None).unwrap();
        assert_eq!(screen.id(), "list");
        assert!(
            matches!(load, RecordsLoad::Loaded(document) if document.revision == written.revision)
        );
    }

    // --- U3: create and edit one record ---

    #[test]
    fn a_create_and_an_edit_persist_only_the_defined_values() {
        let id = "fixture.screens";
        let (_directory, root, mut host) = record_host(&["create", "edit"], 4);
        let records = root.join("data/fixture.screens/screens/list.json");
        let registry = host.get_snapshot().revision;
        assert_eq!(
            host.create_record(id, "list", 0, defined()),
            Ok(RecordWrite {
                id: "r1".to_owned(),
                revision: 1
            })
        );
        // The write is on disk, carries no key the caller did not send and did
        // not merge a declared default in for any field it omitted.
        let stored = loaded(host.load_records(id, "list"));
        assert_eq!(stored.revision, 1);
        assert_eq!(
            stored.records,
            [Record {
                id: "r1".to_owned(),
                values: defined()
            }]
        );
        assert!(stored.records[0].values.get("kind").is_none());

        // A full replace: `level` was defined and the edit leaves it out, so it
        // stays undefined after the reload instead of recovering its default.
        assert_eq!(
            host.edit_record(
                id,
                "list",
                1,
                "r1",
                write(&[("name", json!("two")), ("ready", json!(false))])
            ),
            Ok(RecordWrite {
                id: "r1".to_owned(),
                revision: 2
            })
        );
        let stored = loaded(host.load_records(id, "list"));
        assert_eq!(stored.revision, 2);
        assert_eq!(
            stored.records[0].values,
            write(&[("name", json!("two")), ("ready", json!(false))])
        );
        assert!(stored.records[0].values.get("level").is_none());
        // Re-read the file itself, not just the loaded document.
        assert_eq!(
            records::parse(&fs::read(&records).unwrap(), 4).unwrap(),
            stored
        );
        // Records never move the registry revision.
        assert_eq!(host.get_snapshot().revision, registry);
    }

    #[test]
    fn a_refused_write_changes_neither_the_document_nor_its_revision() {
        let id = "fixture.screens";
        let (_directory, root, mut host) = record_host(&["create", "edit"], 3);
        let records = root.join("data/fixture.screens/screens/list.json");
        let registry = host.get_snapshot().revision;
        // Three records fill the declared bound exactly.
        for revision in 0..3 {
            assert_eq!(
                host.create_record(id, "list", revision, defined()),
                Ok(RecordWrite {
                    id: format!("r{}", revision + 1),
                    revision: revision + 1
                })
            );
        }
        let stored = fs::read(&records).unwrap();
        let refusals = [
            // One record past the bound, with a valid payload and revision.
            (
                "E_RECORD_LIMIT",
                host.create_record(id, "list", 3, defined()),
            ),
            // A stale expected revision, on both writes.
            ("E_REVISION", host.create_record(id, "list", 2, defined())),
            (
                "E_REVISION",
                host.edit_record(id, "list", 1, "r1", defined()),
            ),
            // An unknown record id.
            (
                "E_RECORD_MISSING",
                host.edit_record(id, "list", 3, "r9", defined()),
            ),
            // An unknown field key, an invalid value, an explicit null, a
            // value past a constraint, a text past its ceiling and a write that
            // leaves a required field out.
            (
                "E_RECORD_FIELD",
                host.create_record(
                    id,
                    "list",
                    3,
                    write(&[
                        ("name", json!("one")),
                        ("ready", json!(true)),
                        ("absent", json!(1)),
                    ]),
                ),
            ),
            (
                "E_RECORD_VALUE",
                host.create_record(
                    id,
                    "list",
                    3,
                    write(&[
                        ("name", json!("one")),
                        ("level", json!(9)),
                        ("ready", json!(true)),
                    ]),
                ),
            ),
            (
                "E_RECORD_VALUE",
                host.create_record(
                    id,
                    "list",
                    3,
                    write(&[("name", json!("123456789")), ("ready", json!(true))]),
                ),
            ),
            (
                "E_RECORD_VALUE",
                host.create_record(
                    id,
                    "list",
                    3,
                    write(&[
                        ("name", json!("one")),
                        ("notes", json!("x".repeat(8193))),
                        ("ready", json!(true)),
                    ]),
                ),
            ),
            (
                "E_RECORD_VALUE",
                host.create_record(
                    id,
                    "list",
                    3,
                    write(&[("name", Value::Null), ("ready", json!(true))]),
                ),
            ),
            (
                "E_RECORD_REQUIRED",
                host.create_record(id, "list", 3, write(&[("name", json!("one"))])),
            ),
            (
                "E_RECORD_REQUIRED",
                host.edit_record(id, "list", 3, "r1", write(&[("name", json!("one"))])),
            ),
        ];
        for (reason, outcome) in refusals {
            assert_eq!(outcome, Err(reason), "{reason}");
            assert_eq!(fs::read(&records).unwrap(), stored, "{reason}");
        }
        assert_eq!(loaded(host.load_records(id, "list")).revision, 3);
        assert_eq!(host.get_snapshot().revision, registry);
    }

    #[test]
    fn generated_ids_come_from_the_stored_counter_and_never_repeat() {
        let id = "fixture.screens";
        let (_directory, _root, mut host) = record_host(&["create", "edit"], 5);
        // A document written earlier whose counter is past its highest id: the
        // gap and the non-numeric id do not decide the next id any more.
        let mut seeded = doc(0, &["a", "r2"]);
        seeded.next_id = 5;
        assert_eq!(host.save_records(id, "list", 0, &seeded), Ok(1));
        assert_eq!(
            host.create_record(id, "list", 1, defined()),
            Ok(RecordWrite {
                id: "r5".to_owned(),
                revision: 2
            })
        );
        assert_eq!(
            host.create_record(id, "list", 2, defined()).unwrap().id,
            "r6"
        );
        // An edit moves neither an id nor the counter.
        assert_eq!(
            host.edit_record(id, "list", 3, "a", defined()),
            Ok(RecordWrite {
                id: "a".to_owned(),
                revision: 4
            })
        );
        let stored = loaded(host.load_records(id, "list"));
        let ids: Vec<&str> = stored
            .records
            .iter()
            .map(|record| record.id.as_str())
            .collect();
        assert_eq!(ids, ["a", "r2", "r5", "r6"]);
        assert_eq!(stored.next_id, 7);

        // A stored `r007` claims the suffix 7, so the counter must be past it and
        // the next create starts there, not one past the highest plain suffix.
        let (_directory, _root, mut host) = record_host(&["create"], 3);
        let mut seeded = doc(0, &["r2", "r007"]);
        seeded.next_id = 9;
        assert_eq!(host.save_records(id, "list", 0, &seeded), Ok(1));
        assert_eq!(
            host.create_record(id, "list", 1, defined()).unwrap().id,
            "r9"
        );
        let stored = loaded(host.load_records(id, "list"));
        let ids: Vec<&str> = stored
            .records
            .iter()
            .map(|record| record.id.as_str())
            .collect();
        assert_eq!(ids, ["r2", "r007", "r9"]);
        assert_eq!(stored.next_id, 10);
    }

    #[test]
    fn create_and_edit_require_their_declared_action() {
        let id = "fixture.screens";
        let (_directory, root, mut host) = record_host(&["select"], 4);
        assert_eq!(
            host.create_record(id, "list", 0, defined()),
            Err("E_ACTION_UNDECLARED")
        );
        assert_eq!(
            host.edit_record(id, "list", 0, "r1", defined()),
            Err("E_ACTION_UNDECLARED")
        );
        assert!(!root.join("data/fixture.screens/screens/list.json").exists());
        // One declared action never stands in for the other.
        let (_directory, _root, mut host) = record_host(&["create"], 4);
        assert_eq!(
            host.create_record(id, "list", 0, defined()),
            Ok(RecordWrite {
                id: "r1".to_owned(),
                revision: 1
            })
        );
        assert_eq!(
            host.edit_record(id, "list", 1, "r1", defined()),
            Err("E_ACTION_UNDECLARED")
        );
        assert_eq!(loaded(host.load_records(id, "list")).revision, 1);
    }

    #[test]
    fn writes_are_refused_where_the_screen_is_not_addressable() {
        let directory = tempfile::tempdir().unwrap();
        let id = "fixture.screens";
        let bytes = record_fixture(&["create", "edit"], 4);
        let path = input(directory.path(), "screens.json", &bytes);
        let root = directory.path().join("host");
        let mut host = Host::open(&root, vec![pin(id, "1.0.0", &bytes)]).unwrap();
        let installed = host.install(&path, 1, 0).unwrap();
        // Installed but never activated: no data surface and no reason disclosed.
        assert_eq!(host.create_record(id, "list", 0, defined()), Err(NOT_FOUND));
        assert_eq!(
            host.create_record("ghost.mod", "list", 0, defined()),
            Err(NOT_FOUND)
        );
        let active = host.activate(id, installed.revision).unwrap();
        // Only the one declared screen id is addressable.
        assert_eq!(
            host.edit_record(id, "other", 0, "r1", defined()),
            Err(NOT_FOUND)
        );
        host.deactivate(id, active.revision).unwrap();
        assert_eq!(
            host.edit_record(id, "list", 0, "r1", defined()),
            Err(NOT_FOUND)
        );

        // A contribution package has no screen at all.
        let directory = tempfile::tempdir().unwrap();
        let bytes = manifest("fixture.data", "1.0.0", &[], json!({}));
        let path = input(directory.path(), "input.json", &bytes);
        let root = directory.path().join("host");
        let mut host = Host::open(&root, vec![pin("fixture.data", "1.0.0", &bytes)]).unwrap();
        host.install(&path, 1, 0).unwrap();
        assert_eq!(
            host.create_record("fixture.data", "list", 0, defined()),
            Err("E_NOT_SCREEN")
        );
    }

    #[test]
    fn an_incompatible_document_is_never_replaced_by_a_write() {
        let id = "fixture.screens";
        let (_directory, root, mut host) = record_host(&["create", "edit"], 2);
        let records = root.join("data/fixture.screens/screens/list.json");
        host.create_record(id, "list", 0, defined()).unwrap();
        // Damage the document behind the store's back: every later write reports
        // it and never silently replaces it.
        let damaged = b"{".to_vec();
        fs::write(&records, &damaged).unwrap();
        assert_eq!(
            host.create_record(id, "list", 1, defined()),
            Err("E_DATA_INCOMPATIBLE")
        );
        assert_eq!(
            host.edit_record(id, "list", 1, "r1", defined()),
            Err("E_DATA_INCOMPATIBLE")
        );
        assert_eq!(fs::read(&records).unwrap(), damaged);
    }

    #[test]
    fn an_edit_replaces_only_its_record_and_keeps_the_rest_byte_identical() {
        let id = "fixture.screens";
        let (_directory, root, mut host) = record_host(&["create", "edit"], 4);
        let records = root.join("data/fixture.screens/screens/list.json");
        let mut seeded = doc(0, &["r1", "r2"]);
        // A key the screen no longer declares survives an unrelated edit.
        seeded.records[0].values = write(&[("name", json!("one")), ("legacy", json!("keep"))]);
        let seeded_revision = host.save_records(id, "list", 0, &seeded).unwrap();
        assert_eq!(
            host.edit_record(
                id,
                "list",
                seeded_revision,
                "r2",
                write(&[("name", json!("two")), ("ready", json!(true))])
            ),
            Ok(RecordWrite {
                id: "r2".to_owned(),
                revision: seeded_revision + 1
            })
        );
        let mut expected = doc(seeded_revision + 1, &["r1", "r2"]);
        expected.records[0].values = write(&[("name", json!("one")), ("legacy", json!("keep"))]);
        expected.records[1].values = write(&[("name", json!("two")), ("ready", json!(true))]);
        // Byte equality, not only field equality: exactly one record moved.
        assert_eq!(
            fs::read(&records).unwrap(),
            records::serialize(&expected).unwrap()
        );
    }

    // --- U4b: delete and select one record through the host ---

    #[test]
    fn a_delete_persists_and_removes_only_the_addressed_record() {
        let id = "fixture.screens";
        let (_directory, root, mut host) = record_host(&["delete", "select"], 4);
        let records = root.join("data/fixture.screens/screens/list.json");
        let registry = host.get_snapshot().revision;
        let mut seeded = doc(0, &["r1", "r2", "r3"]);
        seeded.records[1].values = defined();
        seeded.selection = Some("r2".to_owned());
        let seeded_revision = host.save_records(id, "list", 0, &seeded).unwrap();

        // Deleting another record keeps the selection and every other record
        // exactly as stored.
        assert_eq!(
            host.delete_record(id, "list", seeded_revision, "r1"),
            Ok(RecordWrite {
                id: "r1".to_owned(),
                revision: seeded_revision + 1
            })
        );
        let mut expected = doc(seeded_revision + 1, &["r2", "r3"]);
        expected.records[0].values = defined();
        expected.selection = Some("r2".to_owned());
        // Byte equality: the counter and the untouched record did not move.
        assert_eq!(
            fs::read(&records).unwrap(),
            records::serialize(&expected).unwrap()
        );

        // Deleting the selected record clears the selection with it.
        assert_eq!(
            host.delete_record(id, "list", seeded_revision + 1, "r2"),
            Ok(RecordWrite {
                id: "r2".to_owned(),
                revision: seeded_revision + 2
            })
        );
        let stored = loaded(host.load_records(id, "list"));
        assert_eq!(stored.records.len(), 1);
        assert_eq!(stored.records[0].id, "r3");
        assert_eq!(stored.selection, None);
        // Re-read the file itself, not just the loaded document.
        assert_eq!(
            records::parse(&fs::read(&records).unwrap(), 4).unwrap(),
            stored
        );
        // A delete never moves the registry revision.
        assert_eq!(host.get_snapshot().revision, registry);
    }

    #[test]
    fn a_select_persists_only_the_selection_and_reselecting_still_stores() {
        let id = "fixture.screens";
        let (_directory, root, mut host) = record_host(&["delete", "select"], 4);
        let records = root.join("data/fixture.screens/screens/list.json");
        let registry = host.get_snapshot().revision;
        let mut seeded = doc(0, &["r1", "r2"]);
        seeded.records[1].values = defined();
        let seeded_revision = host.save_records(id, "list", 0, &seeded).unwrap();

        assert_eq!(
            host.select_record(id, "list", seeded_revision, "r1"),
            Ok(RecordWrite {
                id: "r1".to_owned(),
                revision: seeded_revision + 1
            })
        );
        // Only the selection moved: both records keep their stored values.
        let mut expected = doc(seeded_revision + 1, &["r1", "r2"]);
        expected.records[1].values = defined();
        expected.selection = Some("r1".to_owned());
        assert_eq!(
            fs::read(&records).unwrap(),
            records::serialize(&expected).unwrap()
        );
        assert_eq!(host.get_snapshot().revision, registry);

        // Selecting the stored selection again is one ordinary save, not a
        // no-op: the document revision still moves by one.
        assert_eq!(
            host.select_record(id, "list", seeded_revision + 1, "r1"),
            Ok(RecordWrite {
                id: "r1".to_owned(),
                revision: seeded_revision + 2
            })
        );
        let stored = loaded(host.load_records(id, "list"));
        assert_eq!(stored.revision, seeded_revision + 2);
        assert_eq!(stored.selection.as_deref(), Some("r1"));
        assert_eq!(stored.records, expected.records);
        assert_eq!(host.get_snapshot().revision, registry);
    }

    #[test]
    fn delete_and_select_require_their_declared_action() {
        let id = "fixture.screens";
        let (_directory, root, mut host) = record_host(&["create"], 4);
        let records = root.join("data/fixture.screens/screens/list.json");
        let registry = host.get_snapshot().revision;
        assert_eq!(
            host.create_record(id, "list", 0, defined()),
            Ok(RecordWrite {
                id: "r1".to_owned(),
                revision: 1
            })
        );
        let stored = fs::read(&records).unwrap();
        assert_eq!(
            host.delete_record(id, "list", 1, "r1"),
            Err("E_ACTION_UNDECLARED")
        );
        assert_eq!(
            host.select_record(id, "list", 1, "r1"),
            Err("E_ACTION_UNDECLARED")
        );
        assert_eq!(fs::read(&records).unwrap(), stored);
        assert_eq!(loaded(host.load_records(id, "list")).revision, 1);
        assert_eq!(host.get_snapshot().revision, registry);

        // One declared action never stands in for the other.
        let (_directory, _root, mut host) = record_host(&["delete"], 4);
        let revision = host
            .save_records(id, "list", 0, &doc(0, &["r1", "r2"]))
            .unwrap();
        assert_eq!(
            host.select_record(id, "list", revision, "r1"),
            Err("E_ACTION_UNDECLARED")
        );
        assert_eq!(
            host.delete_record(id, "list", revision, "r1"),
            Ok(RecordWrite {
                id: "r1".to_owned(),
                revision: revision + 1
            })
        );
    }

    // --- U4c: refused delete/select, incompatible documents and id reuse ---

    #[test]
    fn a_refused_delete_or_select_changes_neither_the_document_nor_its_revision() {
        let id = "fixture.screens";
        let (_directory, root, mut host) = record_host(&["delete", "select"], 4);
        let records = root.join("data/fixture.screens/screens/list.json");
        let registry = host.get_snapshot().revision;
        let mut seeded = doc(0, &["r1", "r2", "r3"]);
        seeded.records[1].values = defined();
        seeded.selection = Some("r2".to_owned());
        let seeded_revision = host.save_records(id, "list", 0, &seeded).unwrap();
        let stored = fs::read(&records).unwrap();
        let before = loaded(host.load_records(id, "list"));
        assert_eq!(before.revision, seeded_revision);
        let refusals = [
            // A stale expected revision, on both writes.
            (
                "E_REVISION",
                host.delete_record(id, "list", seeded_revision - 1, "r1"),
            ),
            (
                "E_REVISION",
                host.select_record(id, "list", seeded_revision + 1, "r1"),
            ),
            // An unknown record id, on both writes.
            (
                "E_RECORD_MISSING",
                host.delete_record(id, "list", seeded_revision, "r9"),
            ),
            (
                "E_RECORD_MISSING",
                host.select_record(id, "list", seeded_revision, "r9"),
            ),
        ];
        for (reason, outcome) in refusals {
            assert_eq!(outcome, Err(reason), "{reason}");
            // Byte equality of the file plus the document read back again.
            assert_eq!(fs::read(&records).unwrap(), stored, "{reason}");
            let kept = loaded(host.load_records(id, "list"));
            assert_eq!(kept, before, "{reason}");
            assert_eq!(kept.revision, seeded_revision, "{reason}");
        }
        assert_eq!(host.get_snapshot().revision, registry);
    }

    #[test]
    fn a_delete_or_select_never_replaces_an_incompatible_document() {
        let id = "fixture.screens";
        let (_directory, root, mut host) = record_host(&["delete", "select"], 2);
        let records = root.join("data/fixture.screens/screens/list.json");
        let registry = host.get_snapshot().revision;
        let seeded_revision = host
            .save_records(id, "list", 0, &doc(0, &["r1", "r2"]))
            .unwrap();
        // Damage the document behind the store's back: both writes report it and
        // never silently replace what they could not read.
        let damaged = b"{".to_vec();
        fs::write(&records, &damaged).unwrap();
        assert_eq!(
            host.delete_record(id, "list", seeded_revision, "r1"),
            Err("E_DATA_INCOMPATIBLE")
        );
        assert_eq!(
            host.select_record(id, "list", seeded_revision, "r1"),
            Err("E_DATA_INCOMPATIBLE")
        );
        assert_eq!(fs::read(&records).unwrap(), damaged);
        assert_eq!(host.get_snapshot().revision, registry);
    }

    #[test]
    fn a_delete_or_select_keeps_every_other_record_byte_identical() {
        let id = "fixture.screens";
        let (_directory, root, mut host) = record_host(&["delete", "select"], 5);
        let records = root.join("data/fixture.screens/screens/list.json");
        let mut seeded = doc(0, &["r1", "r2", "r3"]);
        // A key the screen no longer declares survives a delete and a select of
        // another record untouched.
        seeded.records[0].values = write(&[("name", json!("one")), ("legacy", json!("keep"))]);
        seeded.records[1].values = defined();
        seeded.records[2].values = write(&[("name", json!("three")), ("legacy", json!("kept"))]);
        let seeded_revision = host.save_records(id, "list", 0, &seeded).unwrap();

        assert_eq!(
            host.delete_record(id, "list", seeded_revision, "r2"),
            Ok(RecordWrite {
                id: "r2".to_owned(),
                revision: seeded_revision + 1
            })
        );
        let mut expected = doc(seeded_revision + 1, &["r1", "r3"]);
        expected.records[0].values = write(&[("name", json!("one")), ("legacy", json!("keep"))]);
        expected.records[1].values = write(&[("name", json!("three")), ("legacy", json!("kept"))]);
        // Byte equality: exactly the addressed record left the document and the
        // counter kept its value past the removed id.
        assert_eq!(
            fs::read(&records).unwrap(),
            records::serialize(&expected).unwrap()
        );

        assert_eq!(
            host.select_record(id, "list", seeded_revision + 1, "r1"),
            Ok(RecordWrite {
                id: "r1".to_owned(),
                revision: seeded_revision + 2
            })
        );
        let mut expected = doc(seeded_revision + 2, &["r1", "r3"]);
        expected.records[0].values = write(&[("name", json!("one")), ("legacy", json!("keep"))]);
        expected.records[1].values = write(&[("name", json!("three")), ("legacy", json!("kept"))]);
        expected.selection = Some("r1".to_owned());
        // Byte equality again: only the selection moved.
        assert_eq!(
            fs::read(&records).unwrap(),
            records::serialize(&expected).unwrap()
        );
    }

    #[test]
    fn a_removed_id_is_never_issued_again_by_the_host() {
        let id = "fixture.screens";
        let (_directory, _root, mut host) = record_host(&["create", "delete"], 4);
        assert_eq!(
            host.create_record(id, "list", 0, defined()),
            Ok(RecordWrite {
                id: "r1".to_owned(),
                revision: 1
            })
        );
        assert_eq!(
            host.create_record(id, "list", 1, defined()),
            Ok(RecordWrite {
                id: "r2".to_owned(),
                revision: 2
            })
        );
        // Deleting the last record never rewinds the persisted counter to its id.
        assert_eq!(
            host.delete_record(id, "list", 2, "r2"),
            Ok(RecordWrite {
                id: "r2".to_owned(),
                revision: 3
            })
        );
        assert_eq!(loaded(host.load_records(id, "list")).next_id, 3);
        assert_eq!(
            host.create_record(id, "list", 3, defined()),
            Ok(RecordWrite {
                id: "r3".to_owned(),
                revision: 4
            })
        );

        // Deleting the first record frees no id either, across the reload.
        assert_eq!(
            host.delete_record(id, "list", 4, "r1"),
            Ok(RecordWrite {
                id: "r1".to_owned(),
                revision: 5
            })
        );
        let kept = loaded(host.load_records(id, "list"));
        assert_eq!(kept.next_id, 4);
        assert_eq!(kept.records.len(), 1);
        assert_eq!(kept.records[0].id, "r3");
        assert_eq!(
            host.create_record(id, "list", 5, defined()),
            Ok(RecordWrite {
                id: "r4".to_owned(),
                revision: 6
            })
        );
        let ids: Vec<String> = loaded(host.load_records(id, "list"))
            .records
            .into_iter()
            .map(|record| record.id)
            .collect();
        assert_eq!(ids, ["r3", "r4"]);
    }

    #[test]
    fn delete_and_select_are_refused_where_the_screen_is_not_addressable() {
        let directory = tempfile::tempdir().unwrap();
        let id = "fixture.screens";
        let bytes = record_fixture(&["delete", "select"], 4);
        let path = input(directory.path(), "screens.json", &bytes);
        let root = directory.path().join("host");
        let mut host = Host::open(&root, vec![pin(id, "1.0.0", &bytes)]).unwrap();
        let installed = host.install(&path, 1, 0).unwrap();
        let records = root.join("data/fixture.screens/screens/list.json");
        // Installed but never activated, and a mod id the registry lacks: no
        // data surface and no reason disclosed.
        let refusals = [
            (NOT_FOUND, host.delete_record(id, "list", 0, "r1")),
            (NOT_FOUND, host.select_record(id, "list", 0, "r1")),
            (NOT_FOUND, host.delete_record("ghost.mod", "list", 0, "r1")),
            (NOT_FOUND, host.select_record("ghost.mod", "list", 0, "r1")),
        ];
        for (reason, outcome) in refusals {
            assert_eq!(outcome, Err(reason));
        }
        assert!(!records.exists());

        let active = host.activate(id, installed.revision).unwrap();
        // Only the one declared screen id is addressable.
        assert_eq!(host.delete_record(id, "other", 0, "r1"), Err(NOT_FOUND));
        assert_eq!(host.select_record(id, "other", 0, "r1"), Err(NOT_FOUND));
        host.deactivate(id, active.revision).unwrap();
        assert_eq!(host.delete_record(id, "list", 0, "r1"), Err(NOT_FOUND));
        assert_eq!(host.select_record(id, "list", 0, "r1"), Err(NOT_FOUND));
        assert!(!records.exists());

        // A contribution package has no screen at all.
        let directory = tempfile::tempdir().unwrap();
        let bytes = manifest("fixture.data", "1.0.0", &[], json!({}));
        let path = input(directory.path(), "input.json", &bytes);
        let root = directory.path().join("host");
        let mut host = Host::open(&root, vec![pin("fixture.data", "1.0.0", &bytes)]).unwrap();
        host.install(&path, 1, 0).unwrap();
        assert_eq!(
            host.delete_record("fixture.data", "list", 0, "r1"),
            Err("E_NOT_SCREEN")
        );
        assert_eq!(
            host.select_record("fixture.data", "list", 0, "r1"),
            Err("E_NOT_SCREEN")
        );
    }
}

#[cfg(test)]
mod t5a_tests {
    use super::*;
    use crate::mod_host::{companion::AppliedSnapshot, import, store::AppliedSnapshotState};
    use serde_json::{json, Value};
    use std::{fs, path::Path};
    const ID: &str = "profile.screens";
    const OTHER: &str = "other.screens";
    fn pin(id: &str, bytes: &[u8]) -> Pin { Pin { id: id.into(), version: Version::parse("1.0.0").unwrap(), digest: import::sha256(bytes) } }
    fn v4_manifest(id: &str, roles: Option<Value>) -> Vec<u8> {
        let fields = r#"[{"id":"name","label":"Name","type":"string","maxLength":32,"default":""},{"id":"personality","label":"Personality","type":"text","maxLength":8192,"default":""},{"id":"voice","label":"Voice","type":"enum","values":["voice-a","voice-b"],"default":"voice-a"},{"id":"avatar","label":"Avatar","type":"string","maxLength":64,"default":""},{"id":"thinking","label":"Thinking","type":"string","maxLength":64,"default":""},{"id":"idle","label":"Idle","type":"id-set","maxItems":4,"maxItemLength":16,"default":[]},{"id":"gesture","label":"Gesture","type":"id-set","maxItems":4,"maxItemLength":16,"default":[]},{"id":"poses","label":"Poses","type":"id-set","maxItems":4,"maxItemLength":16,"default":[]},{"id":"ready","label":"Ready","required":true,"type":"boolean","default":false},{"id":"secret","label":"Secret","type":"string","maxLength":64,"default":""}]"#;
        let mut doc: Value = serde_json::from_str(&format!(r#"{{"schemaVersion":4,"kind":"screens","id":"{id}","version":"1.0.0","hostApi":{{"min":"1.0.0","max":"1.0.0"}},"capabilities":["ui.screens","companion.profile"],"settings":{{}},"screen":{{"id":"list","title":"Fixture","titleField":"name","maxRecords":8,"fields":{fields},"actions":["create","edit","delete","select"]}}}}"#)).unwrap();
        if let Some(roles) = roles { doc["companion"] = roles; }
        serde_json::to_vec(&doc).unwrap()
    }
    fn all_roles() -> Value { json!({"name":"name","personality":"personality","voice":"voice","avatar":"avatar","animations.thinking":"thinking","animations.idle":"idle","animations.gesture":"gesture","poses":"poses"}) }
    fn install_active(host: &mut Host, dir: &Path, id: &str, bytes: &[u8]) -> u64 {
        let path = dir.join(format!("{id}.json")); fs::write(&path, bytes).unwrap();
        let revision = host.get_snapshot().revision;
        let installed = host.install(&path, revision + 1, revision).unwrap();
        host.activate(id, installed.revision).unwrap().revision
    }
    fn values(overrides: Value) -> BTreeMap<String, Value> {
        let mut map = json!({"name":"Aki","personality":"Calm","voice":"voice-a","avatar":"default-vita","thinking":"think_01","idle":["idle-1"],"gesture":[],"poses":["pose-1"],"ready":true,"secret":"hidden-value"}).as_object().unwrap().clone();
        for (key, value) in overrides.as_object().unwrap() { if value.is_null() { map.remove(key); } else { map.insert(key.clone(), value.clone()); } }
        map.into_iter().collect()
    }
    fn add_record(host: &mut Host, id: &str, vals: BTreeMap<String, Value>, select: bool) -> (String, u64) {
        let revision = match host.load_records(id, "list").unwrap() { RecordsLoad::Missing => 0, RecordsLoad::Loaded(doc) => doc.revision, RecordsLoad::Incompatible(_) => panic!("incompatible") };
        let made = host.create_record(id, "list", revision, vals).unwrap();
        (made.id.clone(), if select { host.select_record(id, "list", made.revision, &made.id).unwrap().revision } else { made.revision })
    }
    fn applied(host: &Host) -> AppliedSnapshot { match host.store.load_applied_snapshot() { AppliedSnapshotState::Valid(s) => s, other => panic!("expected valid snapshot: {other:?}") } }
    fn snapshot_bytes(root: &Path) -> Vec<u8> { fs::read(root.join("companion/snapshot.json")).unwrap() }
    fn seed_snapshot(root: &Path, bytes: &[u8]) {
        let dir = root.join("companion");
        if !dir.exists() { let mut b = fs::DirBuilder::new(); #[cfg(unix)] { use std::os::unix::fs::DirBuilderExt; b.mode(0o700); } b.create(&dir).unwrap(); }
        fs::write(dir.join("snapshot.json"), bytes).unwrap();
    }
    #[test]
    fn apply_refuses_gates_without_writing() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID, Some(all_roles()));
        let mut host = Host::open(&root, vec![pin(ID, &bytes)]).unwrap();
        let input = dir.path().join("input.json"); fs::write(&input, &bytes).unwrap();
        let installed = host.install(&input, 1, 0).unwrap();
        assert_eq!(host.apply_companion_snapshot(ID, "list", 0, "r1"), Err(NOT_FOUND));
        host.activate(ID, installed.revision).unwrap();
        let (_, revision) = add_record(&mut host, ID, values(json!({})), true);
        assert_eq!(host.apply_companion_snapshot(ID, "other", revision, "r1"), Err(NOT_FOUND));
        assert_eq!(host.apply_companion_snapshot("ghost.mod", "list", revision, "r1"), Err(NOT_FOUND));
        host.safe_mode = true; assert_eq!(host.apply_companion_snapshot(ID, "list", revision, "r1"), Err(SAFE_MODE)); host.safe_mode = false;
        let package = root.join("packages").join(ID).join("1.0.0/mod.json"); let original = fs::read(&package).unwrap();
        fs::remove_file(&package).unwrap(); assert_eq!(host.apply_companion_snapshot(ID, "list", revision, "r1"), Err(STORAGE));
        fs::write(&package, b"tampered").unwrap(); assert_eq!(host.apply_companion_snapshot(ID, "list", revision, "r1"), Err(DIGEST));
        fs::write(&package, b"not json").unwrap(); host.state.mods.get_mut(ID).unwrap().digest = import::sha256(b"not json");
        assert_eq!(host.apply_companion_snapshot(ID, "list", revision, "r1"), Err(SCHEMA));
        fs::write(&package, &original).unwrap();
        let m = host.state.mods.get_mut(ID).unwrap(); m.digest = import::sha256(&original); m.capabilities = vec!["ui.screens".into()];
        assert_eq!(host.apply_companion_snapshot(ID, "list", revision, "r1"), Err(CAPABILITY));
        let m = host.state.mods.get_mut(ID).unwrap(); m.capabilities = vec!["ui.screens".into(), "companion.profile".into()]; let digest = m.digest.clone();
        host.state.revocations.entry(ID.into()).or_default().insert(digest);
        assert_eq!(host.apply_companion_snapshot(ID, "list", revision, "r1"), Err(TRUST));
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        let other = tempfile::tempdir().unwrap();
        let data = serde_json::to_vec(&json!({"schemaVersion":1,"id":"fixture.data","version":"1.0.0","hostApi":{"min":"1.0.0","max":"1.0.0"},"capabilities":[],"exclusive":[],"settings":{}})).unwrap();
        let mut other_host = Host::open(&other.path().join("host"), vec![pin("fixture.data", &data)]).unwrap();
        install_active(&mut other_host, other.path(), "fixture.data", &data);
        assert_eq!(other_host.apply_companion_snapshot("fixture.data", "list", 0, "r1"), Err(NOT_SCREEN));
    }
    #[test]
    fn apply_refuses_stale_selection_and_invalid_records() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID, Some(all_roles()));
        let mut host = Host::open(&root, vec![pin(ID, &bytes)]).unwrap();
        install_active(&mut host, dir.path(), ID, &bytes);
        let (_, revision) = add_record(&mut host, ID, values(json!({})), true);
        assert_eq!(host.apply_companion_snapshot(ID, "list", revision - 1, "r1"), Err(REVISION));
        assert_eq!(host.apply_companion_snapshot(ID, "list", revision, "ghost"), Err(RECORD_MISSING));
        let (second, revision) = add_record(&mut host, ID, values(json!({})), false);
        assert_eq!(host.apply_companion_snapshot(ID, "list", revision, &second), Err(RECORD_SELECTION));
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        for (record_values, code) in [(json!({"ready":true,"ghost":true}), RECORD_FIELD), (json!({"name":5,"ready":true}), RECORD_VALUE), (json!({"name":"Aki"}), RECORD_REQUIRED)] {
            let document = json!({"schema":2,"revision":3,"nextId":2,"records":[{"id":"r1","values":record_values}],"selection":"r1"});
            let stored = root.join("data").join(ID).join("screens/list.json");
            fs::write(&stored, serde_json::to_vec(&document).unwrap()).unwrap(); let before = fs::read(&stored).unwrap();
            assert_eq!(host.apply_companion_snapshot(ID, "list", 3, "r1"), Err(code));
            assert_eq!(fs::read(&stored).unwrap(), before);
            assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        }
    }
    #[test]
    fn apply_derives_roles_keeps_unset_and_unmapped_distinct_and_omits_raw_fields() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID, Some(all_roles()));
        let other_bytes = v4_manifest(OTHER, Some(json!({"name":"name"})));
        let mut host = Host::open(&root, vec![pin(ID, &bytes), pin(OTHER, &other_bytes)]).unwrap();
        install_active(&mut host, dir.path(), ID, &bytes);
        let (_, revision) = add_record(&mut host, ID, values(json!({})), true);
        assert_eq!(host.apply_companion_snapshot(ID, "list", revision, "r1"), Ok(()));
        let document = serde_json::to_value(applied(&host)).unwrap();
        assert_eq!(document, json!({"schema":1,"owner":{"id":ID,"digest":import::sha256(&bytes),"capabilities":["ui.screens","companion.profile"],"provenance":"curated"},"source":{"screen":"list","record":"r1","revision":revision},"appliedRevision":1,"roles":{"name":"Aki","personality":"Calm","voice":"voice-a","avatar":"default-vita","animations.thinking":"think_01","animations.idle":["idle-1"],"animations.gesture":[],"poses":["pose-1"]}}));
        assert!(!document.to_string().contains("hidden-value"));
        let blank = values(json!({"name":"  ","personality":"","voice":null,"avatar":"","thinking":"","idle":[],"gesture":null,"poses":null}));
        let edited = host.edit_record(ID, "list", revision, "r1", blank).unwrap();
        assert_eq!(host.apply_companion_snapshot(ID, "list", edited.revision, "r1"), Ok(()));
        assert_eq!(serde_json::to_value(applied(&host)).unwrap()["roles"], json!({"name":null,"personality":null,"voice":null,"avatar":null,"animations.thinking":null,"animations.idle":[],"animations.gesture":null,"poses":null}));
        assert_eq!(host.clear_companion_snapshot(), Ok(()));
        let bad = host.edit_record(ID, "list", edited.revision, "r1", values(json!({"avatar":"a/b"}))).unwrap();
        assert_eq!(host.apply_companion_snapshot(ID, "list", bad.revision, "r1"), Err("E_SNAPSHOT_VALUE")); assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        install_active(&mut host, dir.path(), OTHER, &other_bytes);
        let (_, revision) = add_record(&mut host, OTHER, values(json!({})), true);
        assert_eq!(host.apply_companion_snapshot(OTHER, "list", revision, "r1"), Ok(()));
        let document = serde_json::to_value(applied(&host)).unwrap();
        assert_eq!((&document["roles"], &document["owner"]["id"]), (&json!({"name":"Aki"}), &json!(OTHER)));
    }
    #[test]
    fn apply_same_owner_updates_atomically_and_other_owner_conflicts_until_clear() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID, Some(all_roles())); let other_bytes = v4_manifest(OTHER, Some(all_roles()));
        let mut host = Host::open(&root, vec![pin(ID, &bytes), pin(OTHER, &other_bytes)]).unwrap();
        install_active(&mut host, dir.path(), ID, &bytes);
        let (_, revision) = add_record(&mut host, ID, values(json!({})), true);
        let records_path = root.join("data").join(ID).join("screens/list.json");
        let records_before = fs::read(&records_path).unwrap(); let registry_before = host.get_snapshot(); let settings_path = root.join("data").join(ID).join("settings.json"); let settings_before = fs::read(&settings_path).ok();
        assert_eq!(host.apply_companion_snapshot(ID, "list", revision, "r1"), Ok(()));
        assert_eq!(host.get_snapshot(), registry_before);
        assert_eq!(fs::read(&records_path).unwrap(), records_before);
        assert_eq!(fs::read(&settings_path).ok(), settings_before);
        let first_bytes = snapshot_bytes(&root);
        let edited = host.edit_record(ID, "list", revision, "r1", values(json!({"name":"Yuki"}))).unwrap(); let records_after_edit = fs::read(&records_path).unwrap();
        assert_eq!(host.apply_companion_snapshot(ID, "list", edited.revision, "r1"), Ok(()));
        let updated = applied(&host);
        assert_eq!(updated.source.revision, edited.revision);
        assert_eq!(updated.roles.get(&manifest::CompanionRole::Name), Some(&Some(companion::RoleValue::Scalar("Yuki".into()))));
        assert_ne!(snapshot_bytes(&root), first_bytes);
        host.safe_mode = true; assert_eq!(host.clear_companion_snapshot(), Err(SAFE_MODE)); assert!(matches!(host.store.load_applied_snapshot(), AppliedSnapshotState::Valid(_))); host.safe_mode = false;
        assert_eq!(fs::read_dir(root.join("companion")).unwrap().count(), 2);
        install_active(&mut host, dir.path(), OTHER, &other_bytes);
        let (_, other_revision) = add_record(&mut host, OTHER, values(json!({})), true);
        let before_conflict = snapshot_bytes(&root);
        let other_records = root.join("data").join(OTHER).join("screens/list.json"); let other_before = fs::read(&other_records).unwrap();
        assert_eq!(host.apply_companion_snapshot(OTHER, "list", other_revision, "r1"), Err(CONFLICT));
        assert_eq!(snapshot_bytes(&root), before_conflict);
        assert_eq!(fs::read(&other_records).unwrap(), other_before);
        assert_eq!(applied(&host).owner.id, ID);
        assert_eq!(host.clear_companion_snapshot(), Ok(()));
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert_eq!(host.clear_companion_snapshot(), Ok(()));
        assert_eq!(fs::read(&records_path).unwrap(), records_after_edit);
        assert_eq!(host.apply_companion_snapshot(OTHER, "list", other_revision, "r1"), Ok(()));
        assert_eq!(applied(&host).owner.id, OTHER);
    }
    #[test]
    fn apply_refuses_invalid_snapshot_and_reads_disk_after_write_or_clear_errors() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID, Some(all_roles())); let other_bytes = v4_manifest(OTHER, Some(all_roles()));
        let mut host = Host::open(&root, vec![pin(ID, &bytes), pin(OTHER, &other_bytes)]).unwrap();
        install_active(&mut host, dir.path(), ID, &bytes);
        let (_, revision) = add_record(&mut host, ID, values(json!({})), true);
        for bad in [b"".as_slice(), b"{not json", b"{\"schema\":2}"] {
            seed_snapshot(&root, bad);
            assert_eq!(host.apply_companion_snapshot(ID, "list", revision, "r1"), Err(STORAGE));
            assert_eq!(fs::read(root.join("companion/snapshot.json")).unwrap(), bad);
        }
        assert_eq!(host.clear_companion_snapshot(), Ok(()));
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        host.store.fail_snapshot_before_rename();
        assert_eq!(host.apply_companion_snapshot(ID, "list", revision, "r1"), Err(STORAGE));
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        host.store.fail_snapshot_after_rename();
        assert_eq!(host.apply_companion_snapshot(ID, "list", revision, "r1"), Err("E_UNCERTAIN"));
        assert_eq!(serde_json::to_value(applied(&host)).unwrap()["source"]["revision"], revision);
        install_active(&mut host, dir.path(), OTHER, &other_bytes);
        let (_, other_revision) = add_record(&mut host, OTHER, values(json!({})), true);
        assert_eq!(host.apply_companion_snapshot(OTHER, "list", other_revision, "r1"), Err(CONFLICT));
        host.store.fail_snapshot_clear_sync();
        assert_eq!(host.clear_companion_snapshot(), Err("E_UNCERTAIN"));
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert_eq!(host.apply_companion_snapshot(OTHER, "list", other_revision, "r1"), Ok(()));
        let before = snapshot_bytes(&root);
        host.store.fail_snapshot_before_rename();
        let edited = host.edit_record(OTHER, "list", other_revision, "r1", values(json!({"name":"Next"}))).unwrap();
        assert_eq!(host.apply_companion_snapshot(OTHER, "list", edited.revision, "r1"), Err(STORAGE));
        assert_eq!(snapshot_bytes(&root), before);
    }
    #[test]
    fn screen_commands_never_auto_apply_and_preserve_v3_v4_behavior() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let v3 = serde_json::to_vec(&json!({"schemaVersion":3,"kind":"screens","id":ID,"version":"1.0.0","hostApi":{"min":"1.0.0","max":"1.0.0"},"capabilities":["ui.screens"],"settings":{},"screen":{"id":"list","title":"Fixture","titleField":"name","maxRecords":8,"fields":[{"id":"name","label":"Name","type":"string","maxLength":32,"default":""},{"id":"ready","label":"Ready","required":true,"type":"boolean","default":false}],"actions":["create","edit","delete","select"]}})).unwrap();
        let mut host = Host::open(&root, vec![pin(ID, &v3)]).unwrap();
        install_active(&mut host, dir.path(), ID, &v3);
        let vals = BTreeMap::from([("name".to_string(), json!("one")), ("ready".to_string(), json!(true))]);
        let made = host.create_record(ID, "list", 0, vals.clone()).unwrap();
        assert_eq!((made.id.as_str(), made.revision), ("r1", 1));
        let vals2 = BTreeMap::from([("name".to_string(), json!("two")), ("ready".to_string(), json!(true))]);
        assert_eq!(host.edit_record(ID, "list", 1, "r1", vals2).unwrap().revision, 2);
        let selected = host.select_record(ID, "list", 2, "r1").unwrap();
        assert!(matches!(host.load_records_with_screen(ID, Some("list")).unwrap().1, RecordsLoad::Loaded(ref d) if d.revision == 3));
        assert_eq!(host.apply_companion_snapshot(ID, "list", selected.revision, "r1"), Err(CAPABILITY));
        assert_eq!(host.delete_record(ID, "list", 3, "r1").unwrap().revision, 4);
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        drop(host);
        let v4_dir = tempfile::tempdir().unwrap(); let v4_root = v4_dir.path().join("host");
        let bytes = v4_manifest(ID, Some(all_roles()));
        let mut host = Host::open(&v4_root, vec![pin(ID, &bytes)]).unwrap();
        install_active(&mut host, v4_dir.path(), ID, &bytes);
        let (_, revision) = add_record(&mut host, ID, values(json!({})), true);
        assert!(matches!(host.load_records_with_screen(ID, Some("list")).unwrap().1, RecordsLoad::Loaded(ref d) if d.revision == revision));
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert_eq!(host.apply_companion_snapshot(ID, "list", revision, "r1"), Ok(()));
        let before = snapshot_bytes(&v4_root);
        let edited = host.edit_record(ID, "list", revision, "r1", values(json!({"name":"New"}))).unwrap();
        let created = host.create_record(ID, "list", edited.revision, values(json!({"name":"Two"}))).unwrap();
        host.select_record(ID, "list", created.revision, &created.id).unwrap();
        assert_eq!(snapshot_bytes(&v4_root), before);
        assert_eq!(applied(&host).source.record, "r1");
    }

    #[test]
    fn takeover_binding_matches_legacy_snapshot_at_revision_zero() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID, Some(all_roles())); let other_bytes = v4_manifest(OTHER, Some(all_roles()));
        let mut host = Host::open(&root, vec![pin(ID, &bytes), pin(OTHER, &other_bytes)]).unwrap();
        install_active(&mut host, dir.path(), ID, &bytes); install_active(&mut host, dir.path(), OTHER, &other_bytes);
        let (_, other_rev) = add_record(&mut host, OTHER, values(json!({})), true);
        let legacy = json!({"schema":1,"owner":{"id":ID,"digest":import::sha256(&bytes),"capabilities":["ui.screens","companion.profile"],"provenance":"curated"},"source":{"screen":"list","record":"r1","revision":1},"roles":{}});
        seed_snapshot(&root, &serde_json::to_vec(&legacy).unwrap());
        let before = snapshot_bytes(&root);
        assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", other_rev, "r1", true, Some(ID), Some(1)), Err(CONFLICT));
        assert_eq!(snapshot_bytes(&root), before);
        assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", other_rev, "r1", true, Some(ID), Some(0)), Ok(()));
        assert_eq!((applied(&host).owner.id.as_str(), applied(&host).applied_revision), (OTHER, 1));
    }
}

#[cfg(test)]
mod t5b_tests {
    use super::*;
    use crate::mod_host::{import, store::AppliedSnapshotState};
    use serde_json::{json, Value};
    use std::{fs, path::Path};
    const ID: &str = "profile.screens";
    const OTHER: &str = "other.screens";
    fn pin(id: &str, bytes: &[u8]) -> Pin { Pin { id: id.into(), version: Version::parse("1.0.0").unwrap(), digest: import::sha256(bytes) } }
    fn v4_manifest(id: &str) -> Vec<u8> {
        let fields = r#"[{"id":"name","label":"Name","type":"string","maxLength":32,"default":""},{"id":"personality","label":"Personality","type":"text","maxLength":8192,"default":""},{"id":"voice","label":"Voice","type":"enum","values":["voice-a","voice-b"],"default":"voice-a"},{"id":"avatar","label":"Avatar","type":"string","maxLength":64,"default":""},{"id":"thinking","label":"Thinking","type":"string","maxLength":64,"default":""},{"id":"idle","label":"Idle","type":"id-set","maxItems":4,"maxItemLength":16,"default":[]},{"id":"gesture","label":"Gesture","type":"id-set","maxItems":4,"maxItemLength":16,"default":[]},{"id":"poses","label":"Poses","type":"id-set","maxItems":4,"maxItemLength":16,"default":[]},{"id":"ready","label":"Ready","required":true,"type":"boolean","default":false}]"#;
        let doc: Value = serde_json::from_str(&format!(r#"{{"schemaVersion":4,"kind":"screens","id":"{id}","version":"1.0.0","hostApi":{{"min":"1.0.0","max":"1.0.0"}},"capabilities":["ui.screens","companion.profile"],"settings":{{}},"companion":{{"name":"name","personality":"personality","voice":"voice","avatar":"avatar","animations.thinking":"thinking","animations.idle":"idle","animations.gesture":"gesture","poses":"poses"}},"screen":{{"id":"list","title":"Fixture","titleField":"name","maxRecords":8,"fields":{fields},"actions":["create","edit","delete","select"]}}}}"#)).unwrap();
        serde_json::to_vec(&doc).unwrap()
    }
    fn install_active(host: &mut Host, dir: &Path, id: &str, bytes: &[u8]) -> u64 {
        let path = dir.join(format!("{id}.json")); fs::write(&path, bytes).unwrap();
        let revision = host.get_snapshot().revision;
        let installed = host.install(&path, revision + 1, revision).unwrap();
        host.activate(id, installed.revision).unwrap().revision
    }
    fn values(overrides: Value) -> BTreeMap<String, Value> {
        let mut map = json!({"name":"Aki","personality":"Calm","voice":"voice-a","avatar":"default-vita","thinking":"think_01","idle":["idle-1"],"gesture":[],"poses":["pose-1"],"ready":true}).as_object().unwrap().clone();
        for (key, value) in overrides.as_object().unwrap() { if value.is_null() { map.remove(key); } else { map.insert(key.clone(), value.clone()); } }
        map.into_iter().collect()
    }
    fn add_record(host: &mut Host, id: &str, vals: BTreeMap<String, Value>, select: bool) -> (String, u64) {
        let revision = match host.load_records(id, "list").unwrap() { RecordsLoad::Missing => 0, RecordsLoad::Loaded(doc) => doc.revision, RecordsLoad::Incompatible(_) => panic!("incompatible") };
        let made = host.create_record(id, "list", revision, vals).unwrap();
        (made.id.clone(), if select { host.select_record(id, "list", made.revision, &made.id).unwrap().revision } else { made.revision })
    }
    fn snapshot_bytes(root: &Path) -> Vec<u8> { fs::read(root.join("companion/snapshot.json")).unwrap() }
    fn snapshot_revision(root: &Path) -> u64 { serde_json::from_slice::<Value>(&snapshot_bytes(root)).unwrap()["appliedRevision"].as_u64().unwrap() }

    #[test]
    fn takeover_requires_all_gates_and_atomically_replaces_the_owner() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID); let other_bytes = v4_manifest(OTHER);
        let mut host = Host::open(&root, vec![pin(ID, &bytes), pin(OTHER, &other_bytes)]).unwrap();
        install_active(&mut host, dir.path(), ID, &bytes); install_active(&mut host, dir.path(), OTHER, &other_bytes);
        let (_, id_rev) = add_record(&mut host, ID, values(json!({})), true);
        assert_eq!(host.apply_companion_snapshot_with_takeover(ID, "list", id_rev, "r1", false, None, None), Ok(()));
        let owner_bytes = snapshot_bytes(&root); let owner_revision = snapshot_revision(&root);
        let (_, mut other_rev) = add_record(&mut host, OTHER, values(json!({})), true);
        assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", other_rev, "r1", false, None, None), Err(CONFLICT));
        assert_eq!(snapshot_bytes(&root), owner_bytes);
        host.safe_mode = true; assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", other_rev, "r1", true, None, None), Err(SAFE_MODE)); host.safe_mode = false;
        let package = root.join("packages").join(OTHER).join("1.0.0/mod.json"); let original = fs::read(&package).unwrap();
        fs::write(&package, b"tampered").unwrap(); assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", other_rev, "r1", true, None, None), Err(DIGEST)); fs::write(&package, &original).unwrap();
        let m = host.state.mods.get_mut(OTHER).unwrap(); m.capabilities = vec!["ui.screens".into()];
        assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", other_rev, "r1", true, None, None), Err(CAPABILITY));
        let m = host.state.mods.get_mut(OTHER).unwrap(); m.capabilities = vec!["ui.screens".into(), "companion.profile".into()]; let digest = m.digest.clone();
        host.state.revocations.entry(OTHER.into()).or_default().insert(digest);
        assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", other_rev, "r1", true, None, None), Err(TRUST)); host.state.revocations.remove(OTHER);
        fs::write(&package, b"not json").unwrap(); host.state.mods.get_mut(OTHER).unwrap().digest = import::sha256(b"not json");
        assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", other_rev, "r1", true, None, None), Err(SCHEMA));
        fs::write(&package, &original).unwrap(); host.state.mods.get_mut(OTHER).unwrap().digest = import::sha256(&original);
        assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", other_rev - 1, "r1", true, None, None), Err(REVISION));
        assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", other_rev, "ghost", true, None, None), Err(RECORD_MISSING));
        let (second, rev) = add_record(&mut host, OTHER, values(json!({})), false);
        assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", rev, &second, true, None, None), Err(RECORD_SELECTION));
        assert_eq!(snapshot_bytes(&root), owner_bytes);
        let bad = json!({"schema":2,"revision":4,"nextId":3,"records":[{"id":"r1","values":{"name":"Aki"}},{"id":"r2","values":{"name":"B","ready":true}}],"selection":"r1"});
        fs::write(root.join("data").join(OTHER).join("screens/list.json"), serde_json::to_vec(&bad).unwrap()).unwrap();
        assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", 4, "r1", true, None, None), Err(RECORD_REQUIRED));
        assert_eq!(snapshot_bytes(&root), owner_bytes);
        let restored = host.edit_record(OTHER, "list", 4, "r1", values(json!({}))).unwrap();
        let bad_value = host.edit_record(OTHER, "list", restored.revision, "r1", values(json!({"avatar":"a/b"}))).unwrap();
        assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", bad_value.revision, "r1", true, None, None), Err("E_SNAPSHOT_VALUE"));
        assert_eq!(snapshot_bytes(&root), owner_bytes);
        other_rev = host.edit_record(OTHER, "list", bad_value.revision, "r1", values(json!({}))).unwrap().revision;
        assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", other_rev, "r1", true, Some(ID), Some(owner_revision)), Ok(()));
        let taken = serde_json::from_slice::<Value>(&snapshot_bytes(&root)).unwrap();
        assert_eq!(taken["owner"]["id"], OTHER);
        assert_eq!(taken["source"]["record"], "r1");
        assert_eq!(taken["source"]["revision"], other_rev);
        assert_eq!(taken["roles"]["name"], "Aki");
        assert!(!String::from_utf8(snapshot_bytes(&root)).unwrap().contains(ID));
        assert_eq!(fs::read_dir(root.join("companion")).unwrap().count(), 2);
        let edited = host.edit_record(OTHER, "list", other_rev, "r1", values(json!({"name":"Yuki"}))).unwrap();
        assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", edited.revision, "r1", false, None, None), Ok(()));
        assert_eq!(host.apply_companion_snapshot_with_takeover(ID, "list", id_rev, "r1", false, None, None), Err(CONFLICT)); let takeover_revision = snapshot_revision(&root);
        assert_eq!(host.apply_companion_snapshot_with_takeover(ID, "list", id_rev, "r1", true, Some(OTHER), Some(takeover_revision)), Ok(()));
        assert_eq!(serde_json::from_slice::<Value>(&snapshot_bytes(&root)).unwrap()["owner"]["id"], ID);
        assert_eq!(host.clear_companion_snapshot(), Ok(()));
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", edited.revision, "r1", true, None, None), Ok(()));
        let before = snapshot_bytes(&root); let before_revision = snapshot_revision(&root);
        host.store.fail_snapshot_before_rename();
        assert_eq!(host.apply_companion_snapshot_with_takeover(ID, "list", id_rev, "r1", true, Some(OTHER), Some(before_revision)), Err(STORAGE));
        assert_eq!(snapshot_bytes(&root), before);
        host.store.fail_snapshot_after_rename();
        assert_eq!(host.apply_companion_snapshot_with_takeover(ID, "list", id_rev, "r1", true, Some(OTHER), Some(before_revision)), Err("E_UNCERTAIN"));
        assert_eq!(serde_json::from_slice::<Value>(&snapshot_bytes(&root)).unwrap()["owner"]["id"], ID);
    }
    #[test]
    fn reapply_after_clear_gets_new_revision_and_stale_takeover_conflicts() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID); let other_bytes = v4_manifest(OTHER);
        let mut host = Host::open(&root, vec![pin(ID, &bytes), pin(OTHER, &other_bytes)]).unwrap();
        install_active(&mut host, dir.path(), ID, &bytes); install_active(&mut host, dir.path(), OTHER, &other_bytes);
        let (_, id_rev) = add_record(&mut host, ID, values(json!({})), true);
        let (_, other_rev) = add_record(&mut host, OTHER, values(json!({})), true);
        let other_doc = root.join("data").join(OTHER).join("screens/list.json"); let other_before = fs::read(&other_doc).unwrap();
        assert_eq!(host.apply_companion_snapshot_with_takeover(ID, "list", id_rev, "r1", false, None, None), Ok(()));
        let first_bytes = snapshot_bytes(&root); let first_revision = snapshot_revision(&root);
        let first = serde_json::from_slice::<Value>(&first_bytes).unwrap();
        assert_eq!(host.clear_companion_snapshot(), Ok(()));
        for (owner, revision) in [(Some(ID), Some(first_revision)), (Some(ID), None), (None, Some(first_revision))] {
            assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", other_rev, "r1", true, owner, revision), Err(CONFLICT));
            assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        }
        assert_eq!(host.apply_companion_snapshot_with_takeover(ID, "list", id_rev, "r1", false, None, None), Ok(()));
        let second_bytes = snapshot_bytes(&root); let second_revision = snapshot_revision(&root);
        assert!(second_revision > first_revision);
        let mut second = serde_json::from_slice::<Value>(&second_bytes).unwrap();
        second["appliedRevision"] = first["appliedRevision"].clone();
        assert_eq!(second, first);
        let registry_before = host.get_snapshot(); let counter_before = fs::read(root.join("companion/revision")).unwrap();
        assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", other_rev, "r1", true, Some(ID), Some(first_revision)), Err(CONFLICT));
        assert_eq!(snapshot_bytes(&root), second_bytes);
        assert_eq!(fs::read(&other_doc).unwrap(), other_before);
        assert_eq!(host.get_snapshot(), registry_before);
        assert_eq!(fs::read(root.join("companion/revision")).unwrap(), counter_before);
        assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", other_rev, "r1", true, Some(ID), Some(second_revision)), Ok(()));
        assert_eq!(serde_json::from_slice::<Value>(&snapshot_bytes(&root)).unwrap()["owner"]["id"], OTHER);
    }

    #[test]
    fn takeover_binding_requires_matching_owner_and_applied_revision() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID); let other_bytes = v4_manifest(OTHER);
        let mut host = Host::open(&root, vec![pin(ID, &bytes), pin(OTHER, &other_bytes)]).unwrap();
        install_active(&mut host, dir.path(), ID, &bytes); install_active(&mut host, dir.path(), OTHER, &other_bytes);
        let (_, id_rev) = add_record(&mut host, ID, values(json!({})), true);
        let (_, mut other_rev) = add_record(&mut host, OTHER, values(json!({})), true);
        for (owner, revision) in [(Some(OTHER), Some(0)), (Some(OTHER), None), (None, Some(0))] {
            assert_eq!(host.apply_companion_snapshot_with_takeover(ID, "list", id_rev, "r1", true, owner, revision), Err(CONFLICT));
            assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        }
        let doc_id = root.join("data").join(ID).join("screens/list.json"); let doc_id_before = fs::read(&doc_id).unwrap();
        for (owner, revision) in [(Some(ID), None), (None, Some(0)), (Some(ID), Some(0))] {
            assert_eq!(host.apply_companion_snapshot_with_takeover(ID, "list", id_rev, "r1", false, owner, revision), Err(CONFLICT));
            assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
            assert_eq!(fs::read(&doc_id).unwrap(), doc_id_before);
        }
        assert_eq!(host.apply_companion_snapshot_with_takeover(ID, "list", id_rev, "r1", true, None, None), Ok(()));
        let old_bytes = snapshot_bytes(&root); let old_revision = snapshot_revision(&root);
        for (owner, revision) in [(None, None), (Some(OTHER), Some(old_revision)), (Some(ID), Some(0)), (Some(ID), None), (None, Some(old_revision))] {
            assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", other_rev, "r1", true, owner, revision), Err(CONFLICT));
            assert_eq!(snapshot_bytes(&root), old_bytes);
        }
        assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", other_rev, "r1", false, Some(ID), Some(old_revision)), Err(CONFLICT));
        assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", other_rev, "r1", true, Some(ID), Some(old_revision)), Ok(()));
        assert_eq!(serde_json::from_slice::<Value>(&snapshot_bytes(&root)).unwrap()["owner"]["id"], OTHER);
        let other_revision = snapshot_revision(&root);
        other_rev = host.edit_record(OTHER, "list", other_rev, "r1", values(json!({"name":"Yuki"}))).unwrap().revision;
        assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", other_rev, "r1", false, None, None), Ok(()));
        let updated_bytes = snapshot_bytes(&root); let updated_revision = snapshot_revision(&root);
        assert!(updated_revision > other_revision);
        assert_eq!(host.apply_companion_snapshot_with_takeover(ID, "list", id_rev, "r1", true, Some(OTHER), Some(other_revision)), Err(CONFLICT));
        assert_eq!(snapshot_bytes(&root), updated_bytes);
        assert_eq!(host.apply_companion_snapshot_with_takeover(ID, "list", id_rev, "r1", true, Some(ID), Some(updated_revision)), Err(CONFLICT));
        assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", other_rev, "r1", true, None, None), Err(CONFLICT));
        assert_eq!(snapshot_bytes(&root), updated_bytes);
        assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", other_rev, "r1", true, Some(OTHER), Some(updated_revision)), Ok(()));
        let edited = host.edit_record(OTHER, "list", other_rev, "r1", values(json!({"name":"Next"}))).unwrap();
        assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", edited.revision, "r1", false, None, None), Ok(()));
        let current = snapshot_bytes(&root); let current_revision = snapshot_revision(&root);
        let doc = root.join("data").join(OTHER).join("screens/list.json"); let doc_before = fs::read(&doc).unwrap();
        let registry_before = host.get_snapshot();
        for (owner, revision) in [(Some(OTHER), None), (None, Some(current_revision)), (Some(OTHER), Some(current_revision)), (Some(ID), Some(0))] {
            assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", edited.revision, "r1", false, owner, revision), Err(CONFLICT));
            assert_eq!(snapshot_bytes(&root), current); assert_eq!(fs::read(&doc).unwrap(), doc_before);
        }
        assert_eq!(host.get_snapshot(), registry_before);
        let before = snapshot_bytes(&root);
        assert_eq!(host.apply_companion_snapshot_with_takeover(ID, "list", id_rev - 1, "r1", true, None, None), Err(REVISION));
        assert_eq!(host.apply_companion_snapshot_with_takeover(ID, "list", id_rev, "ghost", true, None, None), Err(RECORD_MISSING));
        assert_eq!(snapshot_bytes(&root), before);
        fs::write(root.join("companion/snapshot.json"), b"{not json").unwrap();
        assert_eq!(host.apply_companion_snapshot_with_takeover(ID, "list", id_rev, "r1", true, Some(OTHER), Some(current_revision)), Err(STORAGE));
    }
}

#[cfg(test)]
mod t5b2_tests {
    use super::*;
    use crate::mod_host::{companion::{AppliedSnapshot, SnapshotOwner, SnapshotSource}, store::AppliedSnapshotState};
    fn valid(owner: &str) -> AppliedSnapshotState {
        AppliedSnapshotState::Valid(AppliedSnapshot {
            schema: companion::SCHEMA_VERSION,
            owner: SnapshotOwner { id: owner.into(), digest: "a".repeat(64), capabilities: vec!["ui.screens".into(), "companion.profile".into()], provenance: ApprovalKind::CuratedPin },
            source: SnapshotSource { screen: "list".into(), record: "r1".into(), revision: 2 },
            applied_revision: 0,
            roles: BTreeMap::new(),
        })
    }
    #[test]
    fn uncertain_outcome_is_plain_only_when_disk_matches_previous() {
        let old = valid("profile.screens"); let new = valid("other.screens"); let absent = AppliedSnapshotState::Absent;
        for unknown in [AppliedSnapshotState::Empty, AppliedSnapshotState::Corrupt, AppliedSnapshotState::Unreadable, AppliedSnapshotState::Oversized, AppliedSnapshotState::UnknownKey, AppliedSnapshotState::InvalidSchema] {
            assert_eq!(companion_apply_error(&absent, STORAGE, unknown.clone()), "E_UNCERTAIN");
            assert_eq!(companion_apply_error(&old, STORAGE, unknown.clone()), "E_UNCERTAIN");
            assert_eq!(companion_clear_error(&old, STORAGE, unknown), "E_UNCERTAIN");
        }
        assert_eq!(companion_apply_error(&absent, STORAGE, absent.clone()), STORAGE);
        assert_eq!(companion_apply_error(&old, "E_SNAPSHOT_VALUE", old.clone()), "E_SNAPSHOT_VALUE");
        assert_eq!(companion_apply_error(&old, STORAGE, absent.clone()), "E_UNCERTAIN");
        assert_eq!(companion_apply_error(&old, STORAGE, new.clone()), "E_UNCERTAIN");
        assert_eq!(companion_apply_error(&absent, STORAGE, new.clone()), "E_UNCERTAIN");
        assert_eq!(companion_clear_error(&old, STORAGE, old.clone()), STORAGE);
        assert_eq!(companion_clear_error(&old, STORAGE, new.clone()), "E_UNCERTAIN");
        assert_eq!(companion_clear_error(&absent, STORAGE, absent.clone()), "E_UNCERTAIN");
        assert_eq!(companion_clear_error(&AppliedSnapshotState::Corrupt, STORAGE, AppliedSnapshotState::Corrupt), STORAGE);
    }
}

#[cfg(test)]
mod t6a_tests {
    use super::*;
    use crate::mod_host::{companion::AppliedSnapshot, import, store::{retry_reopen_while_busy, AppliedSnapshotState, REOPEN_BUSY_DEADLINE}};
    use serde_json::{json, Value};
    use std::{fs, path::Path};
    const ID: &str = "profile.screens";
    const OTHER: &str = "other.screens";
    fn pin(id: &str, bytes: &[u8]) -> Pin { Pin { id: id.into(), version: Version::parse("1.0.0").unwrap(), digest: import::sha256(bytes) } }
    fn v4_manifest(id: &str) -> Vec<u8> {
        let fields = r#"[{"id":"name","label":"Name","type":"string","maxLength":32,"default":""},{"id":"personality","label":"Personality","type":"text","maxLength":8192,"default":""},{"id":"avatar","label":"Avatar","type":"string","maxLength":64,"default":""},{"id":"idle","label":"Idle","type":"id-set","maxItems":4,"maxItemLength":16,"default":[]},{"id":"ready","label":"Ready","required":true,"type":"boolean","default":false}]"#;
        let doc: Value = serde_json::from_str(&format!(r#"{{"schemaVersion":4,"kind":"screens","id":"{id}","version":"1.0.0","hostApi":{{"min":"1.0.0","max":"1.0.0"}},"capabilities":["ui.screens","companion.profile"],"settings":{{}},"companion":{{"name":"name","personality":"personality","avatar":"avatar","animations.idle":"idle"}},"screen":{{"id":"list","title":"Fixture","titleField":"name","maxRecords":8,"fields":{fields},"actions":["create","edit","delete","select"]}}}}"#)).unwrap();
        serde_json::to_vec(&doc).unwrap()
    }
    fn install_active(host: &mut Host, dir: &Path, id: &str, bytes: &[u8]) -> u64 {
        let path = dir.join(format!("{id}.json")); fs::write(&path, bytes).unwrap();
        let revision = host.get_snapshot().revision; let installed = host.install(&path, revision + 1, revision).unwrap();
        host.activate(id, installed.revision).unwrap().revision
    }
    fn values(overrides: Value) -> BTreeMap<String, Value> {
        let mut map = json!({"name":"Aki","personality":"Calm","avatar":"default-vita","idle":["idle-1"],"ready":true}).as_object().unwrap().clone();
        for (key, value) in overrides.as_object().unwrap() { if value.is_null() { map.remove(key); } else { map.insert(key.clone(), value.clone()); } }
        map.into_iter().collect()
    }
    fn add_record(host: &mut Host, id: &str, vals: BTreeMap<String, Value>, select: bool) -> (String, u64) {
        let revision = match host.load_records(id, "list").unwrap() { RecordsLoad::Missing => 0, RecordsLoad::Loaded(doc) => doc.revision, RecordsLoad::Incompatible(_) => panic!("incompatible") };
        let made = host.create_record(id, "list", revision, vals).unwrap();
        (made.id.clone(), if select { host.select_record(id, "list", made.revision, &made.id).unwrap().revision } else { made.revision })
    }
    fn applied(host: &Host) -> AppliedSnapshot { match host.store.load_applied_snapshot() { AppliedSnapshotState::Valid(s) => s, other => panic!("expected valid snapshot: {other:?}") } }
    fn snapshot_bytes(root: &Path) -> Vec<u8> { fs::read(root.join("companion/snapshot.json")).unwrap() }
    fn seed_snapshot(root: &Path, bytes: &[u8]) { let dir = root.join("companion"); if !dir.exists() { let mut b = std::fs::DirBuilder::new(); #[cfg(unix)] { use std::os::unix::fs::DirBuilderExt; b.mode(0o700); } b.create(&dir).unwrap(); } fs::write(dir.join("snapshot.json"), bytes).unwrap(); }
    fn reopen(root: &Path, pins: Vec<Pin>) -> Host { retry_reopen_while_busy(root, REOPEN_BUSY_DEADLINE, || Host::open(root, pins.clone())) }
    fn reopen_safe(root: &Path, pins: Vec<Pin>) -> Host { retry_reopen_while_busy(root, REOPEN_BUSY_DEADLINE, || Host::open_in_safe_mode(root, pins.clone())) }
    fn active_fixture(dir: &Path, root: &Path, bytes: &[u8]) -> Host { let mut host = Host::open(root, vec![pin(ID, bytes)]).unwrap(); install_active(&mut host, dir, ID, bytes); host }
    fn owner_applied(dir: &Path, root: &Path, bytes: &[u8], pins: Vec<Pin>) -> (Host, Vec<u8>, u64) { let mut host = Host::open(root, pins).unwrap(); install_active(&mut host, dir, ID, bytes); let (_, rev) = add_record(&mut host, ID, values(json!({})), true); assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(())); (host, snapshot_bytes(root), rev) }
    fn bad_states() -> Vec<(&'static str, Vec<u8>)> { vec![("empty", vec![]), ("corrupt", b"{not json".to_vec()), ("unknown-key", b"{\"schema\":1,\"unknown\":true}".to_vec()), ("invalid-schema", b"{\"schema\":2}".to_vec()), ("oversized", vec![b'a'; companion::MAX_BYTES + 1]), ("unreadable", vec![])] }
    fn seed_bad(root: &Path, state: &str, bytes: &[u8]) { seed_snapshot(root, b""); if state == "unreadable" { fs::remove_file(root.join("companion/snapshot.json")).unwrap(); fs::create_dir(root.join("companion/snapshot.json")).unwrap(); } else { seed_snapshot(root, bytes); } }
    fn untouched_bad(root: &Path, state: &str, bytes: &[u8]) { if state == "unreadable" { assert!(root.join("companion/snapshot.json").is_dir()); } else { assert_eq!(snapshot_bytes(root), bytes); } }
    #[test]
    fn safe_mode_startup_clears_snapshot_and_restore_stays_base() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID); let pins = vec![pin(ID, &bytes)];
        let mut host = Host::open(&root, pins.clone()).unwrap();
        install_active(&mut host, dir.path(), ID, &bytes);
        let (_, rev) = add_record(&mut host, ID, values(json!({})), true);
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        let valid = snapshot_bytes(&root); let counter = fs::read(root.join("companion/revision")).unwrap();
        assert_eq!(counter, b"1");
        let records_path = root.join("data").join(ID).join("screens/list.json"); let records = fs::read(&records_path).unwrap();
        let settings_path = root.join("data").join(ID).join("settings.json"); let settings = fs::read(&settings_path).ok();
        let registry_rev = host.get_snapshot().revision; drop(host);
        let package = root.join("packages").join(ID).join("1.0.0/mod.json");
        fs::write(&package, b"tampered").unwrap();
        let mut host = reopen_safe(&root, pins.clone());
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::Base);
        assert_eq!(fs::read(root.join("companion/revision")).unwrap(), b"2");
        assert_eq!(host.effective_companion_revision(), Ok(2));
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Err(SAFE_MODE));
        assert_eq!(host.clear_companion_snapshot(), Err(SAFE_MODE));
        assert_eq!(fs::read(&records_path).unwrap(), records); assert_eq!(fs::read(&settings_path).ok(), settings);
        assert_eq!(host.get_snapshot().revision, registry_rev);
        drop(host);
        fs::write(&package, &bytes).unwrap();
        let host = reopen(&root, pins.clone());
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::Base);
        drop(host);
        fs::write(&package, b"tampered").unwrap();
        let host = reopen_safe(&root, pins);
        seed_snapshot(&root, &valid);
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::Base);
        assert_eq!(snapshot_bytes(&root), valid);
    }
    #[test]
    fn automatic_unclean_start_safe_mode_clears_snapshot() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID); let pins = vec![pin(ID, &bytes)];
        let mut host = Host::open(&root, pins.clone()).unwrap();
        install_active(&mut host, dir.path(), ID, &bytes);
        let (_, rev) = add_record(&mut host, ID, values(json!({})), true);
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        let applied_revision = applied(&host).applied_revision;
        assert_eq!(fs::read(root.join("companion/revision")).unwrap(), b"1");
        let records_path = root.join("data").join(ID).join("screens/list.json"); let records = fs::read(&records_path).unwrap();
        host.leave_run_marker(); drop(host);
        let mut host = reopen(&root, pins.clone());
        let snapshot = applied(&host);
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::Restored(snapshot.clone()));
        assert_eq!(snapshot.applied_revision, applied_revision);
        host.leave_run_marker(); drop(host);
        let mut host = reopen(&root, pins.clone());
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::Base);
        assert_eq!(fs::read(root.join("companion/revision")).unwrap(), b"2");
        assert_eq!(host.effective_companion_revision(), Ok(2));
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Err(SAFE_MODE));
        assert_eq!(host.clear_companion_snapshot(), Err(SAFE_MODE));
        assert_eq!(fs::read(&records_path).unwrap(), records);
        assert_eq!(host.get_snapshot().revision, 2);
        host.mark_clean().unwrap(); drop(host);
        let host = reopen(&root, pins.clone());
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::Base);
        drop(host);
        fs::create_dir(root.join("companion/snapshot.json")).unwrap();
        assert_eq!(Host::open_in_safe_mode(&root, pins).err(), Some(STORAGE));
    }
    #[test]
    fn lifecycle_deactivate_clears_owner_snapshot_only() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID); let other_bytes = v4_manifest(OTHER);
        let mut host = Host::open(&root, vec![pin(ID, &bytes), pin(OTHER, &other_bytes)]).unwrap();
        let active = install_active(&mut host, dir.path(), ID, &bytes);
        let (_, rev) = add_record(&mut host, ID, values(json!({})), true);
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        let first_revision = applied(&host).applied_revision; let valid = snapshot_bytes(&root);
        let records_path = root.join("data").join(ID).join("screens/list.json"); let records = fs::read(&records_path).unwrap();
        let deactivated = host.deactivate(ID, active).unwrap();
        assert_eq!(deactivated.revision, active + 1);
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert_eq!(fs::read(&records_path).unwrap(), records);
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::Base);
        seed_snapshot(&root, &valid);
        let activated = host.activate(ID, deactivated.revision).unwrap();
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::Base);
        match host.load_records(ID, "list").unwrap() { RecordsLoad::Loaded(doc) => assert_eq!(doc.revision, rev), _ => panic!("records missing") }
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        assert!(applied(&host).applied_revision > first_revision);
        let owner_bytes = snapshot_bytes(&root);
        let other_revision = install_active(&mut host, dir.path(), OTHER, &other_bytes);
        host.deactivate(OTHER, other_revision).unwrap();
        assert_eq!(activated.revision, deactivated.revision + 1);
        assert_eq!(snapshot_bytes(&root), owner_bytes);
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::Restored(applied(&host)));
    }
    #[test]
    fn lifecycle_revoke_clears_owner_snapshot_only() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID); let other_bytes = v4_manifest(OTHER);
        let mut host = Host::open(&root, vec![pin(ID, &bytes), pin(OTHER, &other_bytes)]).unwrap();
        install_active(&mut host, dir.path(), ID, &bytes);
        let (_, rev) = add_record(&mut host, ID, values(json!({})), true);
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        let records_path = root.join("data").join(ID).join("screens/list.json"); let records = fs::read(&records_path).unwrap();
        let registry = host.get_snapshot().revision;
        let revoked = host.revoke(ID, registry).unwrap();
        assert_eq!(revoked.revision, registry + 1);
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert_eq!(fs::read(&records_path).unwrap(), records);
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::Base);
        let path = dir.path().join(format!("{ID}.json"));
        let approved = host.approve_import(&path, 9, revoked.revision).unwrap();
        host.activate(ID, approved.revision).unwrap();
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::Base);
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        let owner_bytes = snapshot_bytes(&root);
        let other_revision = install_active(&mut host, dir.path(), OTHER, &other_bytes);
        host.revoke(OTHER, other_revision).unwrap();
        assert_eq!(snapshot_bytes(&root), owner_bytes);
        assert_eq!(applied(&host).owner.id, ID);
    }
    #[test]
    fn lifecycle_uninstall_clears_owner_snapshot_only() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID); let other_bytes = v4_manifest(OTHER);
        let pins = vec![pin(ID, &bytes), pin(OTHER, &other_bytes)];
        let mut host = Host::open(&root, pins.clone()).unwrap();
        install_active(&mut host, dir.path(), ID, &bytes);
        let (_, rev) = add_record(&mut host, ID, values(json!({})), true);
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        let records_path = root.join("data").join(ID).join("screens/list.json"); let records = fs::read(&records_path).unwrap();
        let owner_bytes = snapshot_bytes(&root);
        let other_revision = install_active(&mut host, dir.path(), OTHER, &other_bytes);
        host.uninstall(OTHER, other_revision).unwrap();
        assert_eq!(snapshot_bytes(&root), owner_bytes);
        let revision = host.get_snapshot().revision;
        host.uninstall(ID, revision).unwrap();
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert_eq!(fs::read(&records_path).unwrap(), records);
        drop(host);
        let host = reopen(&root, pins);
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::Base);
        assert_eq!(fs::read(&records_path).unwrap(), records);
    }
    #[test]
    fn purge_clears_only_the_owner_snapshot_and_preserves_gates() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID); let other_bytes = v4_manifest(OTHER);
        let mut host = Host::open(&root, vec![pin(ID, &bytes), pin(OTHER, &other_bytes)]).unwrap();
        install_active(&mut host, dir.path(), ID, &bytes);
        let (_, rev) = add_record(&mut host, ID, values(json!({})), true);
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        let valid = snapshot_bytes(&root);
        let revision = host.get_snapshot().revision;
        host.uninstall(ID, revision).unwrap();
        let after_id = host.get_snapshot().revision;
        let other_revision = install_active(&mut host, dir.path(), OTHER, &other_bytes);
        host.uninstall(OTHER, other_revision).unwrap();
        let revision = host.get_snapshot().revision;
        let data_id = root.join("data").join(ID); let data_other = root.join("data").join(OTHER);
        assert!(data_id.exists() && data_other.exists() && after_id < revision);
        seed_snapshot(&root, &valid);
        assert_eq!(host.purge(ID, revision, false), Err(UNAUTHORIZED));
        assert!(data_id.exists()); assert_eq!(snapshot_bytes(&root), valid);
        host.purge(OTHER, revision, true).unwrap();
        assert!(!data_other.exists()); assert_eq!(snapshot_bytes(&root), valid);
        host.store.fail_snapshot_clear_sync();
        assert_eq!(host.purge(ID, revision, true), Err(STORAGE));
        assert!(data_id.exists()); assert_eq!(host.get_snapshot().revision, revision);
        seed_snapshot(&root, &valid);
        host.purge(ID, revision, true).unwrap();
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert!(!data_id.exists());
        seed_snapshot(&root, b"{not json");
        assert_eq!(host.purge(ID, revision, true), Err(UNCERTAIN));
        assert_eq!(snapshot_bytes(&root), b"{not json".to_vec());
    }
    #[test]
    fn restore_revalidates_owner_state_and_warns_without_clearing_unreadable() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID); let mut host = Host::open(&root, vec![pin(ID, &bytes)]).unwrap();
        install_active(&mut host, dir.path(), ID, &bytes);
        let (_, rev) = add_record(&mut host, ID, values(json!({})), true);
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        let snapshot = applied(&host); let valid = snapshot_bytes(&root);
        let records_path = root.join("data").join(ID).join("screens/list.json"); let records = fs::read(&records_path).unwrap();
        let registry_path = root.join("registry.json"); let registry = fs::read(&registry_path).unwrap();
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::Restored(snapshot.clone()));
        assert_eq!(snapshot_bytes(&root), valid); assert_eq!(fs::read(&records_path).unwrap(), records); assert_eq!(fs::read(&registry_path).unwrap(), registry);
        let mut reversed: Value = serde_json::from_slice(&valid).unwrap();
        reversed["owner"]["capabilities"] = json!(["companion.profile", "ui.screens"]);
        let reversed_bytes = serde_json::to_vec(&reversed).unwrap(); seed_snapshot(&root, &reversed_bytes);
        match host.restore_companion_snapshot() { RestoreOutcome::Restored(s) => assert_eq!(s.owner.capabilities, vec!["companion.profile".to_string(), "ui.screens".to_string()]), other => panic!("expected restored: {other:?}") }
        assert_eq!(snapshot_bytes(&root), reversed_bytes);
        let mut wrong_digest: Value = serde_json::from_slice(&valid).unwrap();
        wrong_digest["owner"]["digest"] = json!("b".repeat(64));
        seed_snapshot(&root, &serde_json::to_vec(&wrong_digest).unwrap());
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::BaseWithWarning("E_SNAPSHOT_STALE"));
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        seed_snapshot(&root, &valid);
        host.state.mods.get_mut(ID).unwrap().capabilities = vec!["ui.screens".into()];
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::BaseWithWarning("E_SNAPSHOT_STALE"));
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        host.state.mods.get_mut(ID).unwrap().capabilities = vec!["ui.screens".into(), "companion.profile".into()];
        let revision = host.get_snapshot().revision;
        host.deactivate(ID, revision).unwrap();
        seed_snapshot(&root, &valid);
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::BaseWithWarning("E_SNAPSHOT_STALE"));
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        let revision = host.get_snapshot().revision;
        host.activate(ID, revision).unwrap();
        let revision = host.get_snapshot().revision;
        host.revoke(ID, revision).unwrap();
        seed_snapshot(&root, &valid);
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::BaseWithWarning("E_SNAPSHOT_STALE"));
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        let revision = host.get_snapshot().revision;
        host.uninstall(ID, revision).unwrap();
        seed_snapshot(&root, &valid);
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::BaseWithWarning("E_SNAPSHOT_STALE"));
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        seed_snapshot(&root, b"{not json");
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::BaseWithWarning("E_SNAPSHOT_JSON"));
        assert_eq!(snapshot_bytes(&root), b"{not json".to_vec());
        let oversized = vec![b'a'; companion::MAX_BYTES + 1];
        seed_snapshot(&root, &oversized);
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::BaseWithWarning("E_SNAPSHOT_LIMIT"));
        assert_eq!(snapshot_bytes(&root), oversized);
        let dir2 = tempfile::tempdir().unwrap(); let root2 = dir2.path().join("host");
        let mut fresh = Host::open(&root2, vec![pin(ID, &bytes)]).unwrap();
        install_active(&mut fresh, dir2.path(), ID, &bytes);
        add_record(&mut fresh, ID, values(json!({})), true);
        assert_eq!(fresh.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert_eq!(fresh.restore_companion_snapshot(), RestoreOutcome::Base);
        assert!(!root2.join("companion/snapshot.json").exists());
    }
    #[test]
    fn restore_warns_stale_without_disclosing_for_revalidation_failures() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID); let mut host = Host::open(&root, vec![pin(ID, &bytes)]).unwrap();
        install_active(&mut host, dir.path(), ID, &bytes);
        let (_, rev) = add_record(&mut host, ID, values(json!({})), true);
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        let valid = snapshot_bytes(&root);
        let mut provenance: Value = serde_json::from_slice(&valid).unwrap();
        provenance["owner"]["provenance"] = json!("local");
        seed_snapshot(&root, &serde_json::to_vec(&provenance).unwrap());
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::BaseWithWarning("E_SNAPSHOT_STALE"));
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert!(!root.join("companion/snapshot.json").exists());
        let mut digest: Value = serde_json::from_slice(&valid).unwrap();
        digest["owner"]["digest"] = json!("b".repeat(64));
        seed_snapshot(&root, &serde_json::to_vec(&digest).unwrap());
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::BaseWithWarning("E_SNAPSHOT_STALE"));
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        let dir2 = tempfile::tempdir().unwrap(); let root2 = dir2.path().join("host");
        let uninstalled = Host::open(&root2, Vec::new()).unwrap();
        seed_snapshot(&root2, &valid);
        assert_eq!(uninstalled.restore_companion_snapshot(), RestoreOutcome::BaseWithWarning("E_SNAPSHOT_STALE"));
        assert_eq!(uninstalled.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        let dir3 = tempfile::tempdir().unwrap(); let root3 = dir3.path().join("host");
        let safe = Host::open_in_safe_mode(&root3, Vec::new()).unwrap();
        seed_snapshot(&root3, &valid);
        assert_eq!(safe.restore_companion_snapshot(), RestoreOutcome::Base);
        assert_eq!(snapshot_bytes(&root3), valid);
    }
    #[test]
    fn post_commit_clear_failure_returns_uncertain_and_keeps_commit() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID); let mut host = Host::open(&root, vec![pin(ID, &bytes)]).unwrap();
        let active = install_active(&mut host, dir.path(), ID, &bytes);
        let (_, rev) = add_record(&mut host, ID, values(json!({})), true);
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        let valid = snapshot_bytes(&root);
        host.store.fail_snapshot_clear_sync();
        assert_eq!(host.deactivate(ID, active), Err(UNCERTAIN));
        assert_eq!(host.get_snapshot().revision, active + 1);
        assert!(!host.get_snapshot().mods.iter().find(|m| m.id == ID).unwrap().active);
        seed_snapshot(&root, &valid);
        let revision = host.get_snapshot().revision;
        host.store.fail_snapshot_clear_sync();
        assert_eq!(host.uninstall(ID, revision), Err(UNCERTAIN));
        assert!(host.get_snapshot().mods.is_empty());
        assert_eq!(host.get_snapshot().revision, revision + 1);
        assert!(root.join("data").join(ID).join("screens/list.json").exists());
    }
    #[test]
    fn refused_lifecycle_operations_leave_the_snapshot_intact() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID); let mut host = Host::open(&root, vec![pin(ID, &bytes)]).unwrap();
        let active = install_active(&mut host, dir.path(), ID, &bytes);
        let (_, rev) = add_record(&mut host, ID, values(json!({})), true);
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        let valid = snapshot_bytes(&root);
        assert_eq!(host.deactivate("ghost.mod", active), Err(NOT_FOUND));
        assert_eq!(host.deactivate(ID, active - 1), Err(CONFLICT));
        assert_eq!(host.deactivate_checked(ID, active, || Err(STORAGE)), Err(STORAGE));
        assert_eq!(host.revoke("ghost.mod", active), Err(NOT_FOUND));
        assert_eq!(host.revoke(ID, active - 1), Err(CONFLICT));
        assert_eq!(host.revoke_checked(ID, active, || Err(STORAGE)), Err(STORAGE));
        assert_eq!(host.uninstall(ID, active - 1), Err(CONFLICT));
        assert_eq!(host.uninstall_checked(ID, active, || Err(STORAGE)), Err(STORAGE));
        assert_eq!(host.purge(ID, active, false), Err(UNAUTHORIZED));
        assert_eq!(host.purge(ID, active, true), Err(CONFLICT));
        assert_eq!(snapshot_bytes(&root), valid);
        assert_eq!(host.get_snapshot().revision, active);
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::Restored(applied(&host)));
    }
    #[test]
    fn other_mod_lifecycle_never_clears_the_owner_snapshot() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID); let other_bytes = v4_manifest(OTHER);
        let mut host = Host::open(&root, vec![pin(ID, &bytes), pin(OTHER, &other_bytes)]).unwrap();
        install_active(&mut host, dir.path(), ID, &bytes);
        let (_, rev) = add_record(&mut host, ID, values(json!({})), true);
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        let valid = snapshot_bytes(&root);
        install_active(&mut host, dir.path(), OTHER, &other_bytes);
        assert_eq!(snapshot_bytes(&root), valid);
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::Restored(applied(&host)));
        let revision = host.get_snapshot().revision;
        host.uninstall(ID, revision).unwrap();
        seed_snapshot(&root, &valid);
        let revision = host.get_snapshot().revision;
        host.install(&dir.path().join(format!("{ID}.json")), 7, revision).unwrap();
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
    }
    #[test]
    fn non_attributable_snapshot_makes_deactivate_revoke_uninstall_uncertain() {
        let bytes = v4_manifest(ID);
        for (state, bad) in bad_states() {
            let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
            let mut host = active_fixture(dir.path(), &root, &bytes);
            add_record(&mut host, ID, values(json!({})), true);
            let revision = host.get_snapshot().revision;
            seed_bad(&root, state, &bad);
            assert_eq!(host.deactivate(ID, revision), Err(UNCERTAIN));
            assert_eq!(host.get_snapshot().revision, revision + 1);
            assert!(!host.get_snapshot().mods.iter().find(|m| m.id == ID).unwrap().active);
            untouched_bad(&root, state, &bad);
            drop(host);
            let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
            let mut host = active_fixture(dir.path(), &root, &bytes);
            add_record(&mut host, ID, values(json!({})), true);
            let revision = host.get_snapshot().revision;
            seed_bad(&root, state, &bad);
            assert_eq!(host.revoke(ID, revision), Err(UNCERTAIN));
            assert_eq!(host.get_snapshot().revision, revision + 1);
            assert!(!host.get_snapshot().mods.iter().find(|m| m.id == ID).unwrap().active);
            untouched_bad(&root, state, &bad);
            drop(host);
            let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
            let mut host = active_fixture(dir.path(), &root, &bytes);
            add_record(&mut host, ID, values(json!({})), true);
            let records = root.join("data").join(ID).join("screens/list.json"); let records_before = fs::read(&records).unwrap();
            let revision = host.get_snapshot().revision;
            seed_bad(&root, state, &bad);
            assert_eq!(host.uninstall(ID, revision), Err(UNCERTAIN));
            assert_eq!(host.get_snapshot().revision, revision + 1);
            assert!(host.get_snapshot().mods.is_empty());
            assert_eq!(fs::read(&records).unwrap(), records_before);
            untouched_bad(&root, state, &bad);
        }
    }
    #[test]
    fn non_attributable_snapshot_makes_install_activate_purge_uncertain() {
        let bytes = v4_manifest(ID);
        for (state, bad) in bad_states() {
            let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
            let mut host = Host::open(&root, vec![pin(ID, &bytes)]).unwrap();
            let input = dir.path().join(format!("{ID}.json")); fs::write(&input, &bytes).unwrap();
            seed_bad(&root, state, &bad);
            assert_eq!(host.install(&input, 1, 0), Err(UNCERTAIN));
            assert_eq!(host.get_snapshot().revision, 1);
            assert!(host.get_snapshot().mods.iter().any(|m| m.id == ID && !m.active));
            untouched_bad(&root, state, &bad);
            drop(host);
            let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
            let mut host = Host::open(&root, vec![pin(ID, &bytes)]).unwrap();
            let input = dir.path().join(format!("{ID}.json")); fs::write(&input, &bytes).unwrap();
            let installed = host.install(&input, 1, 0).unwrap();
            seed_bad(&root, state, &bad);
            assert_eq!(host.activate(ID, installed.revision), Err(UNCERTAIN));
            assert_eq!(host.get_snapshot().revision, installed.revision + 1);
            assert!(host.get_snapshot().mods.iter().find(|m| m.id == ID).unwrap().active);
            untouched_bad(&root, state, &bad);
            drop(host);
            let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
            let mut host = active_fixture(dir.path(), &root, &bytes);
            add_record(&mut host, ID, values(json!({})), true);
            let records = root.join("data").join(ID).join("screens/list.json"); let records_before = fs::read(&records).unwrap();
            let data = root.join("data").join(ID);
            let revision = host.get_snapshot().revision;
            host.uninstall(ID, revision).unwrap();
            let revision = host.get_snapshot().revision;
            seed_bad(&root, state, &bad);
            assert_eq!(host.purge(ID, revision, true), Err(UNCERTAIN));
            assert!(data.exists()); assert_eq!(fs::read(&records).unwrap(), records_before);
            assert_eq!(host.get_snapshot().revision, revision);
            untouched_bad(&root, state, &bad);
        }
    }
    #[test]
    fn restore_warns_for_every_non_attributable_state_without_clearing() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let host = Host::open(&root, Vec::new()).unwrap();
        let codes = [("empty", "E_SNAPSHOT_EMPTY"), ("corrupt", "E_SNAPSHOT_JSON"), ("unknown-key", "E_SNAPSHOT_UNKNOWN_KEY"), ("invalid-schema", "E_SNAPSHOT_SCHEMA"), ("oversized", "E_SNAPSHOT_LIMIT"), ("unreadable", "E_SNAPSHOT_UNREADABLE")];
        for (state, bad) in bad_states() {
            seed_bad(&root, state, &bad);
            let code = codes.iter().find(|(name, _)| *name == state).unwrap().1;
            assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::BaseWithWarning(code), "{state}");
            untouched_bad(&root, state, &bad);
        }
    }
    #[test]
    fn restore_clears_valid_snapshot_for_uninstalled_owner_and_wrong_screen() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID); let mut host = Host::open(&root, vec![pin(ID, &bytes)]).unwrap();
        install_active(&mut host, dir.path(), ID, &bytes);
        let (_, rev) = add_record(&mut host, ID, values(json!({})), true);
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        let valid = snapshot_bytes(&root);
        let mut wrong: Value = serde_json::from_slice(&valid).unwrap();
        wrong["source"]["screen"] = json!("other");
        seed_snapshot(&root, &serde_json::to_vec(&wrong).unwrap());
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::BaseWithWarning("E_SNAPSHOT_STALE"));
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        let dir2 = tempfile::tempdir().unwrap(); let root2 = dir2.path().join("host");
        let empty = Host::open(&root2, Vec::new()).unwrap();
        seed_snapshot(&root2, &valid);
        assert_eq!(empty.restore_companion_snapshot(), RestoreOutcome::BaseWithWarning("E_SNAPSHOT_STALE"));
        assert_eq!(empty.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
    }
    #[test]
    fn restore_after_clean_restart_restores_valid_and_clears_invalid() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID); let pins = vec![pin(ID, &bytes)];
        let mut host = Host::open(&root, pins.clone()).unwrap();
        install_active(&mut host, dir.path(), ID, &bytes);
        let (_, rev) = add_record(&mut host, ID, values(json!({})), true);
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        let snapshot = applied(&host); let valid = snapshot_bytes(&root);
        drop(host);
        let host = reopen(&root, pins.clone());
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::Restored(snapshot));
        assert_eq!(snapshot_bytes(&root), valid);
        let mut wrong: Value = serde_json::from_slice(&valid).unwrap();
        wrong["owner"]["digest"] = json!("b".repeat(64));
        seed_snapshot(&root, &serde_json::to_vec(&wrong).unwrap());
        drop(host);
        let host = reopen(&root, pins);
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::BaseWithWarning("E_SNAPSHOT_STALE"));
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
    }
    #[test]
    fn effective_revision_is_monotonic_across_apply_clear_invalidate_and_reopen() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID); let pins = vec![pin(ID, &bytes)];
        let mut host = Host::open(&root, pins.clone()).unwrap();
        assert_eq!(host.effective_companion_revision(), Ok(0));
        install_active(&mut host, dir.path(), ID, &bytes);
        let (_, rev) = add_record(&mut host, ID, values(json!({})), true);
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        let first = applied(&host).applied_revision;
        assert_eq!(host.effective_companion_revision(), Ok(first));
        assert_eq!(host.clear_companion_snapshot(), Ok(()));
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        let cleared = host.effective_companion_revision().unwrap();
        assert!(cleared > first);
        assert_eq!(host.clear_companion_snapshot(), Ok(()));
        assert_eq!(host.effective_companion_revision(), Ok(cleared));
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        let reapplied = host.effective_companion_revision().unwrap();
        assert!(reapplied > cleared && reapplied == applied(&host).applied_revision);
        let revision = host.get_snapshot().revision;
        host.deactivate(ID, revision).unwrap();
        let invalidated = host.effective_companion_revision().unwrap();
        assert!(invalidated > reapplied);
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        drop(host);
        let host = reopen(&root, pins);
        assert_eq!(host.effective_companion_revision(), Ok(invalidated));
    }
    #[test]
    fn no_op_clears_and_other_or_non_attributable_invalidations_leave_counter_unchanged() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID); let other_bytes = v4_manifest(OTHER);
        let pins = vec![pin(ID, &bytes), pin(OTHER, &other_bytes)];
        let mut host = Host::open(&root, pins).unwrap();
        install_active(&mut host, dir.path(), ID, &bytes);
        let (_, rev) = add_record(&mut host, ID, values(json!({})), true);
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        let valid = snapshot_bytes(&root); let counter = fs::read(root.join("companion/revision")).unwrap();
        let other_rev = install_active(&mut host, dir.path(), OTHER, &other_bytes);
        host.deactivate(OTHER, other_rev).unwrap();
        assert_eq!(snapshot_bytes(&root), valid);
        assert_eq!(fs::read(root.join("companion/revision")).unwrap(), counter);
        seed_snapshot(&root, b"{not json");
        let revision = host.get_snapshot().revision;
        assert_eq!(host.deactivate(ID, revision), Err(UNCERTAIN));
        assert_eq!(snapshot_bytes(&root), b"{not json".to_vec());
        assert_eq!(fs::read(root.join("companion/revision")).unwrap(), counter);
        assert_eq!(host.effective_companion_revision(), Ok(1));
        let dir2 = tempfile::tempdir().unwrap(); let root2 = dir2.path().join("host");
        let mut absent = Host::open(&root2, Vec::new()).unwrap();
        assert_eq!(absent.clear_companion_snapshot(), Ok(()));
        assert!(!root2.join("companion").exists());
        assert_eq!(absent.effective_companion_revision(), Ok(0));
    }
    #[test]
    fn restore_never_writes_the_revision_counter() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID); let pins = vec![pin(ID, &bytes)];
        let mut host = Host::open(&root, pins.clone()).unwrap();
        install_active(&mut host, dir.path(), ID, &bytes);
        let (_, rev) = add_record(&mut host, ID, values(json!({})), true);
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        let snapshot = applied(&host); let counter = fs::read(root.join("companion/revision")).unwrap();
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::Restored(snapshot.clone()));
        assert_eq!(fs::read(root.join("companion/revision")).unwrap(), counter);
        drop(host);
        let host = reopen(&root, pins);
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::Restored(snapshot));
        assert_eq!(fs::read(root.join("companion/revision")).unwrap(), counter);
        seed_snapshot(&root, b"{not json");
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::BaseWithWarning("E_SNAPSHOT_JSON"));
        assert_eq!(fs::read(root.join("companion/revision")).unwrap(), counter);
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Corrupt);
        let dir2 = tempfile::tempdir().unwrap(); let root2 = dir2.path().join("host");
        let host2 = Host::open(&root2, Vec::new()).unwrap();
        assert_eq!(host2.restore_companion_snapshot(), RestoreOutcome::Base);
        assert!(!root2.join("companion").exists());
    }
    #[test]
    fn restore_clear_of_unauthorized_snapshot_bumps_the_counter() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID); let mut host = Host::open(&root, vec![pin(ID, &bytes)]).unwrap();
        install_active(&mut host, dir.path(), ID, &bytes);
        let (_, rev) = add_record(&mut host, ID, values(json!({})), true);
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        let valid = snapshot_bytes(&root); let cleared = applied(&host).applied_revision;
        let mut wrong: Value = serde_json::from_slice(&valid).unwrap();
        wrong["source"]["screen"] = json!("other");
        seed_snapshot(&root, &serde_json::to_vec(&wrong).unwrap());
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::BaseWithWarning("E_SNAPSHOT_STALE"));
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        let bumped = host.effective_companion_revision().unwrap();
        assert!(bumped > cleared);
        assert_eq!(fs::read(root.join("companion/revision")).unwrap(), bumped.to_string().into_bytes());
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::Base);
        assert_eq!(host.effective_companion_revision(), Ok(bumped));
    }
    #[test]
    fn best_effort_paths_remove_snapshot_when_counter_cannot_be_bumped() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID); let pins = vec![pin(ID, &bytes)];
        let (host, valid, rev) = owner_applied(dir.path(), &root, &bytes, pins.clone());
        drop(host);
        fs::write(root.join("companion/revision"), b"abc").unwrap();
        let host = reopen_safe(&root, pins.clone());
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert_eq!(fs::read(root.join("companion/revision")).unwrap(), b"abc");
        assert_eq!(host.effective_companion_revision(), Err(STORAGE));
        drop(host);
        let mut host = reopen(&root, pins.clone());
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Err(STORAGE));
        assert_eq!(host.effective_companion_revision(), Err(STORAGE));
        let dir_a = tempfile::tempdir().unwrap(); let root_a = dir_a.path().join("host");
        let (mut auto_host, _, _) = owner_applied(dir_a.path(), &root_a, &bytes, pins.clone());
        auto_host.leave_run_marker(); drop(auto_host);
        let mut auto_host = reopen(&root_a, pins.clone());
        assert!(matches!(auto_host.store.load_applied_snapshot(), AppliedSnapshotState::Valid(_)));
        auto_host.leave_run_marker(); drop(auto_host);
        fs::write(root_a.join("companion/revision"), b"abc").unwrap();
        let host = reopen(&root_a, pins.clone());
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert_eq!(fs::read(root_a.join("companion/revision")).unwrap(), b"abc");
        let dir_c = tempfile::tempdir().unwrap(); let root_c = dir_c.path().join("host");
        let (clear_host, _, _) = owner_applied(dir_c.path(), &root_c, &bytes, pins.clone());
        drop(clear_host);
        fs::write(root_c.join("companion/revision"), b"abc").unwrap();
        let mut clear_host = reopen(&root_c, pins.clone());
        assert_eq!(clear_host.clear_companion_snapshot(), Err(UNCERTAIN));
        assert_eq!(clear_host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert!(!root_c.join("companion/snapshot.json").exists());
        assert_eq!(fs::read(root_c.join("companion/revision")).unwrap(), b"abc");
        assert_eq!(clear_host.effective_companion_revision(), Err(STORAGE));
        let dir_d = tempfile::tempdir().unwrap(); let root_d = dir_d.path().join("host");
        let (deactivate_host, _, _) = owner_applied(dir_d.path(), &root_d, &bytes, pins.clone());
        drop(deactivate_host);
        fs::write(root_d.join("companion/revision"), b"abc").unwrap();
        let mut deactivate_host = reopen(&root_d, pins.clone());
        let revision = deactivate_host.get_snapshot().revision;
        assert_eq!(deactivate_host.deactivate(ID, revision), Err(UNCERTAIN));
        assert_eq!(deactivate_host.get_snapshot().revision, revision + 1);
        assert!(!deactivate_host.get_snapshot().mods.iter().find(|m| m.id == ID).unwrap().active);
        assert_eq!(deactivate_host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert!(!root_d.join("companion/snapshot.json").exists());
        assert_eq!(fs::read(root_d.join("companion/revision")).unwrap(), b"abc");
        assert_eq!(deactivate_host.effective_companion_revision(), Err(STORAGE));
        let dir_p = tempfile::tempdir().unwrap(); let root_p = dir_p.path().join("host");
        let (mut purge_host, valid_p, _) = owner_applied(dir_p.path(), &root_p, &bytes, pins.clone());
        let revision = purge_host.get_snapshot().revision;
        purge_host.uninstall(ID, revision).unwrap();
        seed_snapshot(&root_p, &valid_p);
        fs::write(root_p.join("companion/revision"), b"abc").unwrap();
        let revision = purge_host.get_snapshot().revision;
        purge_host.purge(ID, revision, true).unwrap();
        assert!(!root_p.join("data").join(ID).exists());
        assert_eq!(purge_host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert_eq!(fs::read(root_p.join("companion/revision")).unwrap(), b"abc");
        assert_eq!(purge_host.get_snapshot().revision, revision);
        let dir_u = tempfile::tempdir().unwrap(); let root_u = dir_u.path().join("host");
        let (host, valid_u, _) = owner_applied(dir_u.path(), &root_u, &bytes, pins.clone());
        drop(host);
        let counter_u = root_u.join("companion/revision");
        fs::remove_file(&counter_u).unwrap(); fs::create_dir(&counter_u).unwrap();
        let host = reopen_safe(&root_u, pins.clone());
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert!(counter_u.is_dir());
        drop(host);
        let mut host = reopen(&root_u, pins.clone());
        let revision = host.get_snapshot().revision;
        host.uninstall(ID, revision).unwrap();
        seed_snapshot(&root_u, &valid_u);
        let revision = host.get_snapshot().revision;
        host.purge(ID, revision, true).unwrap();
        assert!(!root_u.join("data").join(ID).exists());
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert!(counter_u.is_dir());
        let dir_h = tempfile::tempdir().unwrap(); let root_h = dir_h.path().join("host");
        let (mut healthy, valid_h, _) = owner_applied(dir_h.path(), &root_h, &bytes, pins);
        let revision = healthy.get_snapshot().revision;
        healthy.uninstall(ID, revision).unwrap();
        seed_snapshot(&root_h, &valid_h);
        let before = fs::read(root_h.join("companion/revision")).unwrap();
        let expected = (std::str::from_utf8(&before).unwrap().parse::<u64>().unwrap() + 1).to_string().into_bytes();
        let revision = healthy.get_snapshot().revision;
        healthy.purge(ID, revision, true).unwrap();
        assert_eq!(fs::read(root_h.join("companion/revision")).unwrap(), expected);
    }
    fn dual_active() -> (tempfile::TempDir, PathBuf, Host, u64, u64) {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID); let other_bytes = v4_manifest(OTHER);
        let mut host = Host::open(&root, vec![pin(ID, &bytes), pin(OTHER, &other_bytes)]).unwrap();
        install_active(&mut host, dir.path(), ID, &bytes);
        install_active(&mut host, dir.path(), OTHER, &other_bytes);
        let (_, rev) = add_record(&mut host, ID, values(json!({})), true);
        let (_, other_rev) = add_record(&mut host, OTHER, values(json!({})), true);
        (dir, root, host, rev, other_rev)
    }
    #[test]
    fn active_turn_choices_are_pending_without_writing_snapshot_or_registry() {
        let (_dir, root, mut host, rev, other_rev) = dual_active();
        let registry = host.get_snapshot().revision;
        let records = root.join("data").join(ID).join("screens/list.json"); let records_before = fs::read(&records).unwrap();
        let _turn = host.start_turn(TurnWindow::Main).unwrap();
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        assert!(matches!(host.pending_companion_choice(), Some(PendingCompanionChoice::Apply(pending)) if pending.snapshot.owner.id == ID && pending.snapshot.source.record == "r1"));
        assert!(!root.join("companion").exists());
        assert_eq!(host.effective_companion_revision(), Ok(0));
        assert_eq!(host.apply_companion_snapshot(OTHER, "list", other_rev, "r1"), Ok(()));
        assert!(matches!(host.pending_companion_choice(), Some(PendingCompanionChoice::Apply(pending)) if pending.snapshot.owner.id == OTHER));
        assert_eq!(host.clear_companion_snapshot(), Ok(()));
        assert_eq!(host.pending_companion_choice().cloned(), Some(PendingCompanionChoice::Clear));
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        assert!(matches!(host.pending_companion_choice(), Some(PendingCompanionChoice::Apply(pending)) if pending.snapshot.owner.id == ID));
        assert!(!root.join("companion").exists());
        assert_eq!(host.get_snapshot().revision, registry);
        assert_eq!(fs::read(&records).unwrap(), records_before);
        assert_eq!(host.effective_companion_revision(), Ok(0));
    }
    #[test]
    fn invalid_active_turn_candidates_preserve_actual_snapshot_and_pending() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID); let other_bytes = v4_manifest(OTHER);
        let (mut host, valid, rev) = owner_applied(dir.path(), &root, &bytes, vec![pin(ID, &bytes), pin(OTHER, &other_bytes)]);
        install_active(&mut host, dir.path(), OTHER, &other_bytes);
        let (_, other_rev) = add_record(&mut host, OTHER, values(json!({})), true);
        let effective = host.effective_companion_revision().unwrap();
        let _turn = host.start_turn(TurnWindow::Main).unwrap();
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        let pending = host.pending_companion_choice().cloned();
        assert!(matches!(pending, Some(PendingCompanionChoice::Apply(_))));
        for (result, code) in [
            (host.apply_companion_snapshot(ID, "list", rev - 1, "r1"), REVISION),
            (host.apply_companion_snapshot(ID, "list", rev, "ghost"), RECORD_MISSING),
            (host.apply_companion_snapshot_with_takeover(OTHER, "list", other_rev, "r1", false, None, None), CONFLICT),
            (host.apply_companion_snapshot_with_takeover(OTHER, "list", other_rev, "r1", true, Some(ID), Some(effective + 1)), CONFLICT),
            (host.apply_companion_snapshot_with_takeover(OTHER, "list", other_rev - 1, "r1", true, Some(ID), Some(effective)), REVISION),
        ] {
            assert_eq!(result.err(), Some(code));
            assert_eq!(host.pending_companion_choice().cloned(), pending);
            assert_eq!(snapshot_bytes(&root), valid);
            assert_eq!(host.effective_companion_revision(), Ok(effective));
        }
        assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", other_rev, "r1", true, Some(ID), Some(effective)), Ok(()));
        assert!(matches!(host.pending_companion_choice(), Some(PendingCompanionChoice::Apply(pending)) if pending.snapshot.owner.id == OTHER));
        assert_eq!(snapshot_bytes(&root), valid);
        assert_eq!(host.effective_companion_revision(), Ok(effective));
    }
    #[test]
    fn active_turn_cancel_and_boundary_drain_reset_across_restart() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID); let pins = vec![pin(ID, &bytes)];
        let mut host = Host::open(&root, pins.clone()).unwrap();
        install_active(&mut host, dir.path(), ID, &bytes);
        let (_, rev) = add_record(&mut host, ID, values(json!({})), true);
        let turn = host.start_turn(TurnWindow::Main).unwrap();
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        assert_eq!(host.cancel_pending_companion_choice(), true);
        assert_eq!(host.pending_companion_choice(), None);
        assert_eq!(host.cancel_pending_companion_choice(), false);
        assert_eq!(host.clear_companion_snapshot(), Ok(()));
        assert_eq!(host.pending_companion_choice().cloned(), Some(PendingCompanionChoice::Clear));
        assert_eq!(host.end_turn(TurnWindow::Main, turn), Ok(TurnEndOutcome::LastActiveEnded));
        assert_eq!(host.pending_companion_choice(), None);
        assert!(!root.join("companion").exists());
        assert_eq!(host.effective_companion_revision(), Ok(0));
        let _turn = host.start_turn(TurnWindow::Main).unwrap();
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        drop(host);
        let mut host = reopen(&root, pins);
        assert_eq!(host.pending_companion_choice(), None);
        assert!(!root.join("companion").exists());
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        assert!(matches!(host.store.load_applied_snapshot(), AppliedSnapshotState::Valid(_)));
        assert_eq!(host.effective_companion_revision(), Ok(1));
    }
    #[test]
    fn idle_apply_and_clear_commit_immediately_and_supersede_pending() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID); let mut host = Host::open(&root, vec![pin(ID, &bytes)]).unwrap();
        install_active(&mut host, dir.path(), ID, &bytes);
        let (_, rev) = add_record(&mut host, ID, values(json!({})), true);
        let turn = host.start_turn(TurnWindow::Main).unwrap();
        assert_eq!(host.clear_companion_snapshot(), Ok(()));
        assert_eq!(host.pending_companion_choice().cloned(), Some(PendingCompanionChoice::Clear));
        assert_eq!(host.end_turn(TurnWindow::Main, turn), Ok(TurnEndOutcome::LastActiveEnded));
        assert_eq!(host.pending_companion_choice(), None);
        assert_eq!(host.effective_companion_revision(), Ok(0));
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        assert_eq!(host.pending_companion_choice(), None);
        assert!(matches!(host.store.load_applied_snapshot(), AppliedSnapshotState::Valid(_)));
        assert_eq!(host.effective_companion_revision(), Ok(1));
        assert_eq!(host.clear_companion_snapshot(), Ok(()));
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert_eq!(host.effective_companion_revision(), Ok(2));
    }
    #[test]
    fn lifecycle_invalidation_clears_applicable_pending_even_without_persisted_snapshot() {
        let (_dir, root, mut host, rev, _) = dual_active();
        let _turn = host.start_turn(TurnWindow::Main).unwrap();
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        let pending = host.pending_companion_choice().cloned();
        let revision = host.get_snapshot().revision;
        host.deactivate(OTHER, revision).unwrap();
        assert_eq!(host.pending_companion_choice().cloned(), pending);
        let revision = host.get_snapshot().revision;
        host.deactivate(ID, revision).unwrap();
        assert_eq!(host.pending_companion_choice(), None);
        assert!(!root.join("companion").exists());
        let (_dir, root, mut host, rev, _) = dual_active();
        let _turn = host.start_turn(TurnWindow::Main).unwrap();
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        let revision = host.get_snapshot().revision;
        host.revoke(OTHER, revision).unwrap();
        assert!(matches!(host.pending_companion_choice(), Some(PendingCompanionChoice::Apply(pending)) if pending.snapshot.owner.id == ID));
        let revision = host.get_snapshot().revision;
        host.revoke(ID, revision).unwrap();
        assert_eq!(host.pending_companion_choice(), None);
        assert!(!root.join("companion").exists());
        let (_dir, root, mut host, rev, _) = dual_active();
        let _turn = host.start_turn(TurnWindow::Main).unwrap();
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        let revision = host.get_snapshot().revision;
        host.uninstall(ID, revision).unwrap();
        assert_eq!(host.pending_companion_choice(), None);
        assert!(!root.join("companion").exists());
        let (_dir, root, mut host, _, _) = dual_active();
        let _turn = host.start_turn(TurnWindow::Main).unwrap();
        assert_eq!(host.clear_companion_snapshot(), Ok(()));
        assert_eq!(host.pending_companion_choice().cloned(), Some(PendingCompanionChoice::Clear));
        let revision = host.get_snapshot().revision;
        host.deactivate(OTHER, revision).unwrap();
        assert_eq!(host.pending_companion_choice(), None);
        assert!(!root.join("companion").exists());
    }
    fn pending_lifecycle_fixture(clear: bool) -> (tempfile::TempDir, PathBuf, Host, u64) {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host"); let bytes = v4_manifest(ID);
        let mut host = Host::open(&root, vec![pin(ID, &bytes)]).unwrap(); install_active(&mut host, dir.path(), ID, &bytes);
        let (_, rev) = add_record(&mut host, ID, values(json!({})), true); let _turn = host.start_turn(TurnWindow::Main).unwrap();
        if clear { assert_eq!(host.clear_companion_snapshot(), Ok(())); } else { assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(())); }
        let revision = host.get_snapshot().revision;
        (dir, root, host, revision)
    }
    #[test]
    fn adopted_post_rename_lifecycle_effects_invalidate_pending_and_pre_rename_failures_preserve_it() {
        #[derive(Clone, Copy)] enum Op { Deactivate, Revoke, Uninstall }
        for op in [Op::Deactivate, Op::Revoke, Op::Uninstall] {
            for clear in [false, true] {
                for post_rename in [false, true] {
                    let (_dir, root, mut host, revision) = pending_lifecycle_fixture(clear); let state_before = host.get_snapshot(); let pending_before = host.pending_companion_choice().cloned();
                    if post_rename { host.fail_after_rename(); } else { fs::write(root.join("registry.pending"), b"{\"revision\":99").unwrap(); }
                    let result = match op { Op::Deactivate => host.deactivate(ID, revision), Op::Revoke => host.revoke(ID, revision), Op::Uninstall => host.uninstall(ID, revision) };
                    if post_rename {
                        assert_eq!(result, Err("E_SAFE_MODE")); let visible = host.get_snapshot(); assert_eq!(visible.revision, revision + 1);
                        match op {
                            Op::Deactivate => assert!(!visible.mods.iter().find(|m| m.id == ID).unwrap().active),
                            Op::Revoke => { assert!(!visible.mods.iter().find(|m| m.id == ID).unwrap().active); assert!(host.state.revocations.get(ID).is_some_and(|digests| !digests.is_empty())); }
                            Op::Uninstall => assert!(visible.mods.is_empty()),
                        }
                        assert_eq!(host.pending_companion_choice(), None);
                    } else {
                        assert_eq!(result, Err(STORAGE)); assert_eq!(host.get_snapshot(), state_before); assert_eq!(host.pending_companion_choice().cloned(), pending_before);
                    }
                    assert!(!root.join("companion").exists()); assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
                }
            }
        }
    }
    #[test]
    fn install_and_activate_post_rename_effects_keep_their_pending_rules() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host"); let bytes = v4_manifest(ID); let path = dir.path().join("input.json"); fs::write(&path, &bytes).unwrap();
        let mut host = Host::open(&root, vec![pin(ID, &bytes)]).unwrap(); let installed = host.install(&path, 1, 0).unwrap();
        let _turn = host.start_turn(TurnWindow::Main).unwrap(); assert_eq!(host.clear_companion_snapshot(), Ok(())); host.fail_after_rename();
        assert_eq!(host.activate(ID, installed.revision), Err("E_SAFE_MODE")); assert_eq!(host.get_snapshot().revision, installed.revision + 1);
        assert!(host.get_snapshot().mods.iter().find(|m| m.id == ID).unwrap().active); assert_eq!(host.pending_companion_choice().cloned(), Some(PendingCompanionChoice::Clear));
        assert!(!root.join("companion").exists());
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let path = dir.path().join("input.json"); fs::write(&path, &bytes).unwrap();
        let mut host = Host::open(&root, vec![pin(ID, &bytes)]).unwrap();
        let installed = host.install(&path, 1, 0).unwrap(); let state = host.get_snapshot();
        let _turn = host.start_turn(TurnWindow::Main).unwrap(); assert_eq!(host.clear_companion_snapshot(), Ok(()));
        fs::write(root.join("registry.pending"), b"{\"revision\":99").unwrap();
        assert_eq!(host.activate(ID, installed.revision), Err(STORAGE));
        assert_eq!(host.get_snapshot(), state);
        assert_eq!(host.pending_companion_choice().cloned(), Some(PendingCompanionChoice::Clear));
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host"); let path = dir.path().join("new.json"); fs::write(&path, &bytes).unwrap();
        let mut host = Host::open(&root, Vec::new()).unwrap(); let approved = host.approve_import(&path, 1, 0).unwrap();
        let _turn = host.start_turn(TurnWindow::Main).unwrap(); assert_eq!(host.clear_companion_snapshot(), Ok(())); host.fail_after_rename();
        assert_eq!(host.install(&path, 2, approved.revision), Err("E_SAFE_MODE")); assert_eq!(host.get_snapshot().revision, approved.revision + 1);
        assert!(host.get_snapshot().mods.iter().any(|m| m.id == ID && !m.active)); assert_eq!(host.pending_companion_choice().cloned(), Some(PendingCompanionChoice::Clear));
        assert!(!root.join("companion").exists());
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let path = dir.path().join("new.json"); fs::write(&path, &bytes).unwrap();
        let mut host = Host::open(&root, Vec::new()).unwrap();
        let approved = host.approve_import(&path, 1, 0).unwrap(); let state = host.get_snapshot();
        let _turn = host.start_turn(TurnWindow::Main).unwrap(); assert_eq!(host.clear_companion_snapshot(), Ok(()));
        fs::write(root.join("registry.pending"), b"{\"revision\":99").unwrap();
        assert_eq!(host.install(&path, 2, approved.revision), Err(STORAGE));
        assert_eq!(host.get_snapshot(), state);
        assert_eq!(host.pending_companion_choice().cloned(), Some(PendingCompanionChoice::Clear));
    }
    #[test]
    fn turn_registry_tokens_scope_supersede_end_once_and_no_wrap() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let mut host = Host::open(&root, Vec::new()).unwrap();
        assert!(!host.turn_active());
        let main1 = host.start_turn(TurnWindow::Main).unwrap();
        let overlay1 = host.start_turn(TurnWindow::Overlay).unwrap();
        assert!(host.turn_active()); assert_ne!(main1, overlay1);
        assert_eq!(host.end_turn(TurnWindow::Main, overlay1), Ok(TurnEndOutcome::NoOp));
        assert_eq!(host.end_turn(TurnWindow::Overlay, main1), Ok(TurnEndOutcome::NoOp));
        let main2 = host.start_turn(TurnWindow::Main).unwrap();
        assert_ne!(main2, main1); assert!(host.turn_active());
        assert_eq!(host.end_turn(TurnWindow::Main, main1), Ok(TurnEndOutcome::NoOp));
        assert_eq!(host.end_turn(TurnWindow::Main, main2), Ok(TurnEndOutcome::StillActive));
        let last = host.end_turn(TurnWindow::Overlay, overlay1).unwrap();
        assert_eq!(last, TurnEndOutcome::LastActiveEnded); assert!(last.last_active_ended()); assert!(!host.turn_active());
        assert_eq!(host.end_turn(TurnWindow::Overlay, overlay1), Ok(TurnEndOutcome::NoOp));
        assert!(!host.end_turn(TurnWindow::Main, overlay1).unwrap().last_active_ended());
        let main3 = host.start_turn(TurnWindow::Main).unwrap();
        assert_ne!(main3, main1); assert_ne!(main3, main2);
        assert_eq!(host.end_turn(TurnWindow::Main, main3), Ok(TurnEndOutcome::LastActiveEnded));
        let fresh_dir = tempfile::tempdir().unwrap();
        let mut fresh = Host::open(&fresh_dir.path().join("host"), Vec::new()).unwrap();
        assert_eq!(fresh.end_turn(TurnWindow::Main, main3), Ok(TurnEndOutcome::NoOp));
        let kept = fresh.start_turn(TurnWindow::Main).unwrap();
        fresh.turns.next_token = u64::MAX;
        assert_eq!(fresh.start_turn(TurnWindow::Overlay), Err(STORAGE));
        assert!(fresh.turn_active());
        assert_eq!(fresh.end_turn(TurnWindow::Main, kept), Ok(TurnEndOutcome::LastActiveEnded));
    }
    #[test]
    fn pending_apply_retains_baseline_and_repeated_turns_drain_once_on_last_end() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID); let other_bytes = v4_manifest(OTHER);
        let pins = vec![pin(ID, &bytes), pin(OTHER, &other_bytes)];
        let mut host = Host::open(&root, pins.clone()).unwrap();
        install_active(&mut host, dir.path(), ID, &bytes); install_active(&mut host, dir.path(), OTHER, &other_bytes);
        let (_, rev) = add_record(&mut host, ID, values(json!({})), true);
        let (_, other_rev) = add_record(&mut host, OTHER, values(json!({})), true);
        let registry = host.get_snapshot().revision;
        let records = root.join("data").join(ID).join("screens/list.json"); let records_before = fs::read(&records).unwrap();
        let main1 = host.start_turn(TurnWindow::Main).unwrap();
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        match host.pending_companion_choice() {
            Some(PendingCompanionChoice::Apply(pending)) => {
                assert_eq!(pending.snapshot.owner.id, ID);
                assert_eq!(pending.snapshot.source.screen, "list");
                assert_eq!(pending.snapshot.source.record, "r1");
                assert_eq!(pending.snapshot.source.revision, rev);
                assert_eq!(pending.baseline, AppliedBaseline::Absent);
                assert!(!pending.takeover);
                assert_eq!(pending.expected_owner, None);
                assert_eq!(pending.expected_applied_revision, None);
            }
            other => panic!("expected pending apply: {other:?}"),
        }
        let pending = host.pending_companion_choice().cloned();
        let main2 = host.start_turn(TurnWindow::Main).unwrap();
        assert_eq!(host.end_turn(TurnWindow::Main, main1), Ok(TurnEndOutcome::NoOp));
        assert_eq!(host.pending_companion_choice().cloned(), pending);
        let overlay = host.start_turn(TurnWindow::Overlay).unwrap();
        assert_eq!(host.end_turn(TurnWindow::Main, main2), Ok(TurnEndOutcome::StillActive));
        assert_eq!(host.pending_companion_choice().cloned(), pending);
        assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", other_rev, "r1", true, None, None), Ok(()));
        assert!(matches!(host.pending_companion_choice(), Some(PendingCompanionChoice::Apply(p)) if p.snapshot.owner.id == OTHER && p.baseline == AppliedBaseline::Absent && p.takeover && p.expected_owner.is_none() && p.expected_applied_revision.is_none()));
        assert!(!root.join("companion").exists()); assert_eq!(host.effective_companion_revision(), Ok(0));
        assert_eq!(host.end_turn(TurnWindow::Overlay, overlay), Ok(TurnEndOutcome::LastActiveEnded));
        assert!(!host.turn_active()); assert_eq!(host.pending_companion_choice(), None);
        assert_eq!(applied(&host).owner.id, OTHER); assert_eq!(applied(&host).applied_revision, 1);
        assert_eq!(host.effective_companion_revision(), Ok(1));
        assert_eq!(host.get_snapshot().revision, registry); assert_eq!(fs::read(&records).unwrap(), records_before);
        let written = snapshot_bytes(&root);
        assert_eq!(host.end_turn(TurnWindow::Overlay, overlay), Ok(TurnEndOutcome::NoOp));
        assert_eq!(snapshot_bytes(&root), written); assert_eq!(host.effective_companion_revision(), Ok(1));
        drop(host);
        let host = reopen(&root, pins);
        assert_eq!(host.pending_companion_choice(), None);
        assert_eq!(applied(&host).owner.id, OTHER); assert_eq!(host.effective_companion_revision(), Ok(1));
    }
    #[test]
    fn pending_takeover_metadata_uses_valid_baseline_and_rejects_corrupt_baseline() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID); let other_bytes = v4_manifest(OTHER);
        let pins = vec![pin(ID, &bytes), pin(OTHER, &other_bytes)];
        let (mut host, valid, _) = owner_applied(dir.path(), &root, &bytes, pins);
        install_active(&mut host, dir.path(), OTHER, &other_bytes);
        let (_, other_rev) = add_record(&mut host, OTHER, values(json!({})), true);
        let effective = host.effective_companion_revision().unwrap();
        let _turn = host.start_turn(TurnWindow::Main).unwrap();
        assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", other_rev, "r1", true, Some(ID), Some(effective)), Ok(()));
        match host.pending_companion_choice() {
            Some(PendingCompanionChoice::Apply(pending)) => {
                assert_eq!(pending.baseline, AppliedBaseline::Valid { owner: ID.to_owned(), applied_revision: effective });
                assert!(pending.takeover);
                assert_eq!(pending.expected_owner.as_deref(), Some(ID));
                assert_eq!(pending.expected_applied_revision, Some(effective));
                assert_eq!(pending.snapshot.owner.id, OTHER);
                assert_eq!(pending.snapshot.source.screen, "list");
                assert_eq!(pending.snapshot.source.record, "r1");
                assert_eq!(pending.snapshot.source.revision, other_rev);
            }
            other => panic!("expected pending takeover: {other:?}"),
        }
        let pending = host.pending_companion_choice().cloned();
        assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", other_rev, "r1", true, Some(ID), Some(effective + 1)), Err(CONFLICT));
        assert_eq!(host.pending_companion_choice().cloned(), pending);
        assert_eq!(snapshot_bytes(&root), valid); assert_eq!(host.effective_companion_revision(), Ok(effective));
        seed_snapshot(&root, b"{not json"); let corrupt = snapshot_bytes(&root);
        assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", other_rev, "r1", true, Some(ID), Some(effective)), Err(STORAGE));
        assert_eq!(snapshot_bytes(&root), corrupt); assert_eq!(host.pending_companion_choice().cloned(), pending);
    }
    fn seeded_valid_snapshot(owner: &str, revision: u64) -> Vec<u8> {
        serde_json::to_vec(&json!({"schema":1,"owner":{"id":owner,"digest":"a".repeat(64),"capabilities":["ui.screens","companion.profile"],"provenance":"curated"},"source":{"screen":"list","record":"r1","revision":revision},"appliedRevision":revision,"roles":{}})).unwrap()
    }
    #[test]
    fn boundary_drains_newest_pending_apply_once_on_last_end_in_both_window_orders() {
        for first_overlay in [false, true] {
            let (_dir, root, mut host, rev, other_rev) = dual_active();
            let main = host.start_turn(TurnWindow::Main).unwrap();
            let overlay = host.start_turn(TurnWindow::Overlay).unwrap();
            assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
            assert_eq!(host.apply_companion_snapshot(OTHER, "list", other_rev, "r1"), Ok(()));
            assert!(matches!(host.pending_companion_choice(), Some(PendingCompanionChoice::Apply(p)) if p.snapshot.owner.id == OTHER));
            assert!(!root.join("companion").exists()); assert_eq!(host.effective_companion_revision(), Ok(0));
            let (first_window, first_token, last_window, last_token) = if first_overlay { (TurnWindow::Overlay, overlay, TurnWindow::Main, main) } else { (TurnWindow::Main, main, TurnWindow::Overlay, overlay) };
            assert_eq!(host.end_turn(first_window, first_token), Ok(TurnEndOutcome::StillActive));
            assert!(matches!(host.pending_companion_choice(), Some(PendingCompanionChoice::Apply(p)) if p.snapshot.owner.id == OTHER));
            assert!(!root.join("companion").exists()); assert_eq!(host.effective_companion_revision(), Ok(0));
            assert_eq!(host.end_turn(last_window, last_token), Ok(TurnEndOutcome::LastActiveEnded));
            assert_eq!(host.pending_companion_choice(), None); assert!(!host.turn_active());
            assert_eq!(applied(&host).owner.id, OTHER); assert_eq!(applied(&host).applied_revision, 1);
            assert_eq!(host.effective_companion_revision(), Ok(1));
            let written = snapshot_bytes(&root);
            assert_eq!(host.end_turn(last_window, last_token), Ok(TurnEndOutcome::NoOp));
            assert_eq!(host.end_turn(first_window, first_token), Ok(TurnEndOutcome::NoOp));
            assert_eq!(snapshot_bytes(&root), written); assert_eq!(host.effective_companion_revision(), Ok(1));
        }
        let (_dir, root, mut host, rev, _) = dual_active();
        let turn = host.start_turn(TurnWindow::Main).unwrap();
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        assert_eq!(host.cancel_pending_companion_choice(), true);
        assert_eq!(host.end_turn(TurnWindow::Main, turn), Ok(TurnEndOutcome::LastActiveEnded));
        assert_eq!(host.pending_companion_choice(), None); assert!(!host.turn_active());
        assert!(!root.join("companion").exists()); assert_eq!(host.effective_companion_revision(), Ok(0));
    }
    #[test]
    fn boundary_clear_commits_once_and_absent_clear_does_not_bump() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID); let pins = vec![pin(ID, &bytes)];
        let (mut host, valid, rev) = owner_applied(dir.path(), &root, &bytes, pins);
        let main = host.start_turn(TurnWindow::Main).unwrap(); let overlay = host.start_turn(TurnWindow::Overlay).unwrap();
        assert_eq!(host.clear_companion_snapshot(), Ok(()));
        assert_eq!(host.end_turn(TurnWindow::Overlay, overlay), Ok(TurnEndOutcome::StillActive));
        assert_eq!(snapshot_bytes(&root), valid); assert_eq!(host.effective_companion_revision(), Ok(1));
        assert_eq!(host.end_turn(TurnWindow::Main, main), Ok(TurnEndOutcome::LastActiveEnded));
        assert_eq!(host.pending_companion_choice(), None); assert!(!host.turn_active());
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert_eq!(fs::read(root.join("companion/revision")).unwrap(), b"2");
        assert_eq!(host.effective_companion_revision(), Ok(2));
        let turn = host.start_turn(TurnWindow::Main).unwrap();
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        assert_eq!(host.clear_companion_snapshot(), Ok(()));
        assert_eq!(host.end_turn(TurnWindow::Main, turn), Ok(TurnEndOutcome::LastActiveEnded));
        assert_eq!(host.pending_companion_choice(), None);
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert_eq!(fs::read(root.join("companion/revision")).unwrap(), b"2");
        assert_eq!(host.effective_companion_revision(), Ok(2));
        let dir2 = tempfile::tempdir().unwrap(); let root2 = dir2.path().join("host");
        let mut absent = Host::open(&root2, Vec::new()).unwrap();
        let turn = absent.start_turn(TurnWindow::Main).unwrap();
        assert_eq!(absent.clear_companion_snapshot(), Ok(()));
        assert_eq!(absent.end_turn(TurnWindow::Main, turn), Ok(TurnEndOutcome::LastActiveEnded));
        assert_eq!(absent.pending_companion_choice(), None);
        assert!(!root2.join("companion").exists()); assert_eq!(absent.effective_companion_revision(), Ok(0));
    }
    #[test]
    fn boundary_discards_stale_baseline_fence_record_and_projection_changes() {
        let (_dir, root, mut host, rev, _) = dual_active();
        let turn = host.start_turn(TurnWindow::Main).unwrap();
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        let seeded = seeded_valid_snapshot(ID, 1); seed_snapshot(&root, &seeded);
        assert_eq!(host.end_turn(TurnWindow::Main, turn), Ok(TurnEndOutcome::LastActiveEnded));
        assert_eq!(host.pending_companion_choice(), None); assert!(!host.turn_active());
        assert_eq!(snapshot_bytes(&root), seeded); assert_eq!(host.effective_companion_revision(), Ok(1));
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID); let other_bytes = v4_manifest(OTHER);
        let pins = vec![pin(ID, &bytes), pin(OTHER, &other_bytes)];
        let (mut host, valid, _) = owner_applied(dir.path(), &root, &bytes, pins);
        install_active(&mut host, dir.path(), OTHER, &other_bytes);
        let (_, other_rev) = add_record(&mut host, OTHER, values(json!({})), true);
        let effective = host.effective_companion_revision().unwrap();
        let turn = host.start_turn(TurnWindow::Main).unwrap();
        assert_eq!(host.apply_companion_snapshot_with_takeover(OTHER, "list", other_rev, "r1", true, Some(ID), Some(effective)), Ok(()));
        if let Some(PendingCompanionChoice::Apply(pending)) = host.pending_choice.as_mut() { pending.expected_applied_revision = Some(effective + 1); }
        assert_eq!(host.end_turn(TurnWindow::Main, turn), Ok(TurnEndOutcome::LastActiveEnded));
        assert_eq!(host.pending_companion_choice(), None); assert_eq!(snapshot_bytes(&root), valid); assert_eq!(host.effective_companion_revision(), Ok(effective));
        for tamper in 0..3 {
            let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
            let (mut host, valid, rev) = owner_applied(dir.path(), &root, &bytes, vec![pin(ID, &bytes)]);
            let turn = host.start_turn(TurnWindow::Main).unwrap();
            assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
            if let Some(PendingCompanionChoice::Apply(pending)) = host.pending_choice.as_mut() {
                match tamper {
                    0 => pending.snapshot.source.screen = "other".into(),
                    1 => pending.snapshot.source.record = "r2".into(),
                    _ => { pending.snapshot.roles.insert(manifest::CompanionRole::Name, Some(companion::RoleValue::Scalar("Tampered".into()))); }
                }
            }
            assert_eq!(host.end_turn(TurnWindow::Main, turn), Ok(TurnEndOutcome::LastActiveEnded));
            assert_eq!(host.pending_companion_choice(), None); assert_eq!(snapshot_bytes(&root), valid); assert_eq!(host.effective_companion_revision(), Ok(1));
        }
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (mut host, valid, rev) = owner_applied(dir.path(), &root, &bytes, vec![pin(ID, &bytes)]);
        let turn = host.start_turn(TurnWindow::Main).unwrap();
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        assert_eq!(host.edit_record(ID, "list", rev, "r1", values(json!({"name":"New"}))).unwrap().revision, rev + 1);
        assert_eq!(host.end_turn(TurnWindow::Main, turn), Ok(TurnEndOutcome::LastActiveEnded));
        assert_eq!(host.pending_companion_choice(), None); assert_eq!(snapshot_bytes(&root), valid);
        assert_eq!(applied(&host).roles.get(&manifest::CompanionRole::Name), Some(&Some(companion::RoleValue::Scalar("Aki".into()))));
        assert_eq!(host.effective_companion_revision(), Ok(1));
    }
    #[test]
    fn boundary_discards_pending_when_identity_grant_package_or_state_changes() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let bytes = v4_manifest(ID);
        for tamper in 0..5 {
            let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
            let (mut host, valid, rev) = owner_applied(dir.path(), &root, &bytes, vec![pin(ID, &bytes)]);
            let turn = host.start_turn(TurnWindow::Main).unwrap();
            assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
            match tamper {
                0 => fs::write(root.join("packages").join(ID).join("1.0.0/mod.json"), b"tampered").unwrap(),
                1 => { let digest = host.state.mods.get(ID).unwrap().digest.clone(); host.state.revocations.entry(ID.to_owned()).or_default().insert(digest); }
                2 => host.state.mods.get_mut(ID).unwrap().active = false,
                3 => host.state.mods.get_mut(ID).unwrap().capabilities = vec!["ui.screens".into()],
                _ => host.state.mods.get_mut(ID).unwrap().provenance.approval = ApprovalKind::LocalApproval,
            }
            assert_eq!(host.end_turn(TurnWindow::Main, turn), Ok(TurnEndOutcome::LastActiveEnded));
            assert_eq!(host.pending_companion_choice(), None); assert!(!host.turn_active());
            assert_eq!(snapshot_bytes(&root), valid); assert_eq!(host.effective_companion_revision(), Ok(1));
        }
        let dir2 = tempfile::tempdir().unwrap(); let root2 = dir2.path().join("host");
        let (mut safe, _, rev) = owner_applied(dir2.path(), &root2, &bytes, vec![pin(ID, &bytes)]);
        let turn = safe.start_turn(TurnWindow::Main).unwrap();
        assert_eq!(safe.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        safe.safe_mode = true;
        assert_eq!(safe.end_turn(TurnWindow::Main, turn), Ok(TurnEndOutcome::LastActiveEnded));
        assert_eq!(safe.pending_companion_choice(), None); assert!(!safe.turn_active());
        assert_eq!(safe.store.load_applied_snapshot(), AppliedSnapshotState::Valid(applied(&safe)));
        assert_eq!(safe.effective_companion_revision(), Ok(1));
        let (_dir3, root3, mut corrupt_host, rev3, _) = dual_active();
        let turn = corrupt_host.start_turn(TurnWindow::Main).unwrap();
        assert_eq!(corrupt_host.apply_companion_snapshot(ID, "list", rev3, "r1"), Ok(()));
        seed_snapshot(&root3, b"{not json");
        assert_eq!(corrupt_host.end_turn(TurnWindow::Main, turn), Ok(TurnEndOutcome::LastActiveEnded));
        assert_eq!(corrupt_host.pending_companion_choice(), None); assert_eq!(snapshot_bytes(&root3), b"{not json".to_vec());
        assert_eq!(corrupt_host.effective_companion_revision(), Ok(0));
        let _ = (dir, root);
    }
    #[test]
    fn boundary_persistence_errors_keep_classification_and_never_retry() {
        let (_dir, root, mut host, rev, _) = dual_active();
        let turn = host.start_turn(TurnWindow::Main).unwrap();
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        host.store.fail_snapshot_before_rename();
        assert_eq!(host.end_turn(TurnWindow::Main, turn), Err(STORAGE));
        assert_eq!(host.pending_companion_choice(), None); assert!(!host.turn_active());
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert_eq!(fs::read(root.join("companion/revision")).unwrap(), b"1");
        assert_eq!(host.effective_companion_revision(), Ok(1));
        assert_eq!(host.end_turn(TurnWindow::Main, turn), Ok(TurnEndOutcome::NoOp));
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent); assert_eq!(host.effective_companion_revision(), Ok(1));
        let (_dir2, _root2, mut host2, rev2, _) = dual_active();
        let turn2 = host2.start_turn(TurnWindow::Main).unwrap();
        assert_eq!(host2.apply_companion_snapshot(ID, "list", rev2, "r1"), Ok(()));
        host2.store.fail_snapshot_after_rename();
        assert_eq!(host2.end_turn(TurnWindow::Main, turn2), Err(UNCERTAIN));
        assert_eq!(host2.pending_companion_choice(), None); assert!(!host2.turn_active());
        assert_eq!(applied(&host2).owner.id, ID); assert_eq!(applied(&host2).applied_revision, 1);
        assert_eq!(host2.effective_companion_revision(), Ok(1));
        let written = snapshot_bytes(&_root2);
        assert_eq!(host2.end_turn(TurnWindow::Main, turn2), Ok(TurnEndOutcome::NoOp));
        assert_eq!(snapshot_bytes(&_root2), written); assert_eq!(host2.effective_companion_revision(), Ok(1));
        let dir3 = tempfile::tempdir().unwrap(); let root3 = dir3.path().join("host");
        let bytes = v4_manifest(ID);
        let (mut host3, _, _) = owner_applied(dir3.path(), &root3, &bytes, vec![pin(ID, &bytes)]);
        let turn3 = host3.start_turn(TurnWindow::Main).unwrap();
        assert_eq!(host3.clear_companion_snapshot(), Ok(()));
        host3.store.fail_snapshot_clear_sync();
        assert_eq!(host3.end_turn(TurnWindow::Main, turn3), Err(UNCERTAIN));
        assert_eq!(host3.pending_companion_choice(), None); assert!(!host3.turn_active());
        assert_eq!(host3.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert_eq!(host3.effective_companion_revision(), Ok(2));
        assert_eq!(host3.end_turn(TurnWindow::Main, turn3), Ok(TurnEndOutcome::NoOp));
        assert_eq!(host3.effective_companion_revision(), Ok(2));
    }
    #[test]
    fn turn_token_encoding_is_canonical_and_lossless() {
        assert_eq!(TurnToken(u64::MAX).encode(), u64::MAX.to_string());
        assert_eq!(TurnToken::decode(&u64::MAX.to_string()), Some(TurnToken(u64::MAX)));
        let large = (1u64 << 53) + 7;
        assert_eq!(TurnToken::decode(&TurnToken(large).encode()), Some(TurnToken(large)));
        for bad in ["", "0", "01", "+1", "-1", " 1", "1 ", "18446744073709551616", "abc"] {
            assert_eq!(TurnToken::decode(bad), None, "{bad:?}");
        }
        assert_eq!(TurnToken::decode("1"), Some(TurnToken(1)));
    }
    #[test]
    fn credential_entropy_failure_preserves_storage_error() {
        struct Failing;
        impl std::io::Read for Failing {
            fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> {
                Err(std::io::Error::new(std::io::ErrorKind::Other, "entropy unavailable"))
            }
        }
        let mut bytes = [0u8; 16];
        assert_eq!(read_credential_bytes(std::io::Cursor::new(b"short".as_slice()), &mut bytes), Err(STORAGE));
        assert_eq!(read_credential_bytes(Failing, &mut bytes), Err(STORAGE));
        assert_eq!(read_credential_bytes(std::io::Cursor::new([7u8; 16]), &mut bytes), Ok(()));
        assert_eq!(bytes, [7u8; 16]);
    }
}

#[cfg(test)]
mod t6b_tests {
    use super::*;
    use crate::mod_host::{companion::AppliedSnapshot, import, store::AppliedSnapshotState};
    use serde_json::{json, Value};
    use std::{fs, path::Path};
    const ID: &str = "profile.screens";
    const OTHER: &str = "other.screens";
    fn pin(id: &str, version: &str, bytes: &[u8]) -> Pin { Pin { id: id.into(), version: Version::parse(version).unwrap(), digest: import::sha256(bytes) } }
    fn v4_manifest(id: &str, version: &str) -> Vec<u8> {
        let fields = r#"[{"id":"name","label":"Name","type":"string","maxLength":32,"default":""},{"id":"personality","label":"Personality","type":"text","maxLength":8192,"default":""},{"id":"avatar","label":"Avatar","type":"string","maxLength":64,"default":""},{"id":"idle","label":"Idle","type":"id-set","maxItems":4,"maxItemLength":16,"default":[]},{"id":"ready","label":"Ready","required":true,"type":"boolean","default":false}]"#;
        let doc: Value = serde_json::from_str(&format!(r#"{{"schemaVersion":4,"kind":"screens","id":"{id}","version":"{version}","hostApi":{{"min":"1.0.0","max":"1.0.0"}},"capabilities":["ui.screens","companion.profile"],"settings":{{}},"companion":{{"name":"name","personality":"personality","avatar":"avatar","animations.idle":"idle"}},"screen":{{"id":"list","title":"Fixture","titleField":"name","maxRecords":8,"fields":{fields},"actions":["create","edit","delete","select"]}}}}"#)).unwrap();
        serde_json::to_vec(&doc).unwrap()
    }
    fn v3_manifest(id: &str, version: &str) -> Vec<u8> {
        let fields = r#"[{"id":"name","label":"Name","type":"string","maxLength":32,"default":""},{"id":"ready","label":"Ready","required":true,"type":"boolean","default":false}]"#;
        serde_json::to_vec(&json!({"schemaVersion":3,"kind":"screens","id":id,"version":version,"hostApi":{"min":"1.0.0","max":"1.0.0"},"capabilities":["ui.screens"],"settings":{},"screen":{"id":"list","title":"Fixture","titleField":"name","maxRecords":8,"fields":serde_json::from_str::<Value>(fields).unwrap(),"actions":["create","edit","delete","select"]}})).unwrap()
    }
    fn data_manifest(id: &str, version: &str, capabilities: &[&str]) -> Vec<u8> { serde_json::to_vec(&json!({"schemaVersion":1,"id":id,"version":version,"hostApi":{"min":"1.0.0","max":"1.0.0"},"capabilities":capabilities,"exclusive":[],"settings":{}})).unwrap() }
    fn install_active(host: &mut Host, dir: &Path, id: &str, bytes: &[u8]) -> u64 {
        let path = dir.join(format!("{id}.json")); fs::write(&path, bytes).unwrap();
        let revision = host.get_snapshot().revision; let installed = host.install(&path, revision + 1, revision).unwrap();
        host.activate(id, installed.revision).unwrap().revision
    }
    fn write_input(dir: &Path, name: &str, bytes: &[u8]) -> std::path::PathBuf { let path = dir.join(name); fs::write(&path, bytes).unwrap(); path }
    fn values() -> BTreeMap<String, Value> { json!({"name":"Aki","personality":"Calm","avatar":"default-vita","idle":["idle-1"],"ready":true}).as_object().unwrap().clone().into_iter().collect() }
    fn add_record(host: &mut Host, id: &str, vals: BTreeMap<String, Value>) -> u64 {
        let revision = match host.load_records(id, "list").unwrap() { RecordsLoad::Missing => 0, RecordsLoad::Loaded(doc) => doc.revision, RecordsLoad::Incompatible(_) => panic!("incompatible") };
        let made = host.create_record(id, "list", revision, vals).unwrap();
        host.select_record(id, "list", made.revision, &made.id).unwrap().revision
    }
    fn snapshot_bytes(root: &Path) -> Vec<u8> { fs::read(root.join("companion/snapshot.json")).unwrap() }
    fn applied(host: &Host) -> AppliedSnapshot { match host.store.load_applied_snapshot() { AppliedSnapshotState::Valid(s) => s, other => panic!("expected valid snapshot: {other:?}") } }
    fn seed_snapshot(root: &Path, bytes: &[u8]) { let dir = root.join("companion"); if !dir.exists() { let mut b = std::fs::DirBuilder::new(); #[cfg(unix)] { use std::os::unix::fs::DirBuilderExt; b.mode(0o700); } b.create(&dir).unwrap(); } fs::write(dir.join("snapshot.json"), bytes).unwrap(); }
    fn seed_bad(root: &Path, state: &str, bytes: &[u8]) { seed_snapshot(root, b""); if state == "unreadable" { fs::remove_file(root.join("companion/snapshot.json")).unwrap(); fs::create_dir(root.join("companion/snapshot.json")).unwrap(); } else { seed_snapshot(root, bytes); } }
    fn untouched_bad(root: &Path, state: &str, bytes: &[u8]) { if state == "unreadable" { assert!(root.join("companion/snapshot.json").is_dir()); } else { assert_eq!(snapshot_bytes(root), bytes); } }
    fn owner_host(dir: &Path, root: &Path, bytes: &[u8], pins: Vec<Pin>) -> (Host, u64, u64) {
        let mut host = Host::open(root, pins).unwrap();
        let active = install_active(&mut host, dir, ID, bytes);
        let rev = add_record(&mut host, ID, values());
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        (host, active, rev)
    }
    #[test]
    fn update_and_rollback_of_owner_clear_snapshot_and_preserve_data() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let v1 = v4_manifest(ID, "1.0.0"); let v2 = v4_manifest(ID, "1.1.0");
        let (mut host, active, rev) = owner_host(dir.path(), &root, &v1, vec![pin(ID, "1.0.0", &v1), pin(ID, "1.1.0", &v2)]);
        let records_path = root.join("data").join(ID).join("screens/list.json"); let records = fs::read(&records_path).unwrap();
        let settings_path = root.join("data").join(ID).join("settings.json"); let settings = fs::read(&settings_path).ok();
        let input = write_input(dir.path(), "v11.json", &v2);
        let updated = host.update(&input, 3, active, false).unwrap();
        assert_eq!(updated.revision, active + 1); assert_eq!(updated.mods.iter().find(|m| m.id == ID).unwrap().version, "1.1.0");
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert_eq!(fs::read(&records_path).unwrap(), records); assert_eq!(fs::read(&settings_path).ok(), settings);
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        let rolled = host.rollback(ID, updated.revision).unwrap();
        assert_eq!(rolled.revision, updated.revision + 1); assert_eq!(rolled.mods.iter().find(|m| m.id == ID).unwrap().version, "1.0.0");
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert_eq!(fs::read(&records_path).unwrap(), records); assert_eq!(fs::read(&settings_path).ok(), settings);
    }
    #[test]
    fn update_changing_capabilities_clears_owner_snapshot() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let v3 = v3_manifest(ID, "1.0.0"); let v4 = v4_manifest(ID, "1.1.0");
        let mut host = Host::open(&root, vec![pin(ID, "1.0.0", &v3), pin(ID, "1.1.0", &v4)]).unwrap();
        let active = install_active(&mut host, dir.path(), ID, &v3);
        let vals = BTreeMap::from([("name".to_string(), json!("Aki")), ("ready".to_string(), json!(true))]);
        let made = host.create_record(ID, "list", 0, vals).unwrap(); host.select_record(ID, "list", made.revision, &made.id).unwrap();
        let records_path = root.join("data").join(ID).join("screens/list.json"); let records = fs::read(&records_path).unwrap();
        let legacy = json!({"schema":1,"owner":{"id":ID,"digest":import::sha256(&v3),"capabilities":["ui.screens","companion.profile"],"provenance":"curated"},"source":{"screen":"list","record":"r1","revision":1},"roles":{}});
        seed_snapshot(&root, &serde_json::to_vec(&legacy).unwrap());
        let input = write_input(dir.path(), "v11.json", &v4);
        let updated = host.update(&input, 3, active, true).unwrap();
        assert_eq!(updated.mods.iter().find(|m| m.id == ID).unwrap().capabilities, vec!["ui.screens".to_string(), "companion.profile".to_string()]);
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert_eq!(fs::read(&records_path).unwrap(), records);
    }
    #[test]
    fn update_and_rollback_of_other_mod_leave_owner_snapshot_untouched() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let v1 = v4_manifest(ID, "1.0.0"); let ov1 = v4_manifest(OTHER, "1.0.0"); let ov2 = v4_manifest(OTHER, "1.1.0");
        let pins = vec![pin(ID, "1.0.0", &v1), pin(OTHER, "1.0.0", &ov1), pin(OTHER, "1.1.0", &ov2)];
        let (mut host, _, _) = owner_host(dir.path(), &root, &v1, pins);
        let valid = snapshot_bytes(&root);
        let other_active = install_active(&mut host, dir.path(), OTHER, &ov1);
        assert_eq!(snapshot_bytes(&root), valid);
        let input = write_input(dir.path(), "other11.json", &ov2);
        let updated = host.update(&input, 4, other_active, false).unwrap();
        assert_eq!(snapshot_bytes(&root), valid);
        host.rollback(OTHER, updated.revision).unwrap();
        assert_eq!(snapshot_bytes(&root), valid);
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::Restored(applied(&host)));
    }
    #[test]
    fn refused_update_and_rollback_leave_snapshot_untouched() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let v1 = v4_manifest(ID, "1.0.0"); let v2 = v4_manifest(ID, "1.1.0"); let older = v4_manifest(ID, "0.9.0"); let unpinned = v4_manifest(ID, "1.2.0");
        let (mut host, active, _) = owner_host(dir.path(), &root, &v1, vec![pin(ID, "1.0.0", &v1), pin(ID, "1.1.0", &v2)]);
        let valid = snapshot_bytes(&root);
        let input = write_input(dir.path(), "v11.json", &v2); let older_input = write_input(dir.path(), "v09.json", &older); let unpinned_input = write_input(dir.path(), "v12.json", &unpinned);
        assert_eq!(host.rollback(ID, active), Err(ROLLBACK));
        assert_eq!(host.update(&input, 3, active - 1, false), Err(CONFLICT));
        assert_eq!(host.update_checked(&input, 3, active, Some(&"0".repeat(64)), false, |_| Ok(())), Err("E_DIGEST"));
        assert_eq!(host.update(&older_input, 3, active, false), Err(CONFLICT));
        assert_eq!(host.update(&unpinned_input, 3, active, false), Err(TRUST));
        assert_eq!(host.rollback(ID, active - 1), Err(CONFLICT));
        assert_eq!(snapshot_bytes(&root), valid); assert_eq!(host.get_snapshot().revision, active);
        let updated = host.update(&input, 3, active, false).unwrap();
        seed_snapshot(&root, &valid);
        assert_eq!(host.rollback(ID, updated.revision - 1), Err(CONFLICT));
        assert_eq!(snapshot_bytes(&root), valid);
        fs::write(root.join("packages").join(ID).join("1.0.0/mod.json"), b"bad").unwrap();
        assert_eq!(host.rollback(ID, updated.revision), Err("E_DIGEST"));
        assert_eq!(snapshot_bytes(&root), valid);
        assert_eq!(host.get_snapshot().revision, updated.revision);
        assert_eq!(host.get_snapshot().mods.iter().find(|m| m.id == ID).unwrap().version, "1.1.0");
    }
    #[test]
    fn non_attributable_snapshot_makes_update_and_rollback_uncertain() {
        let v1 = v4_manifest(ID, "1.0.0"); let v2 = v4_manifest(ID, "1.1.0");
        let pins = || vec![pin(ID, "1.0.0", &v1), pin(ID, "1.1.0", &v2)];
        for (state, bad) in [("corrupt", b"{not json".to_vec()), ("unreadable", Vec::new())] {
            let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
            let (mut host, active, _) = owner_host(dir.path(), &root, &v1, pins());
            seed_bad(&root, state, &bad);
            let input = write_input(dir.path(), "v11.json", &v2);
            assert_eq!(host.update(&input, 3, active, false), Err(UNCERTAIN));
            assert_eq!(host.get_snapshot().revision, active + 1);
            assert_eq!(host.get_snapshot().mods.iter().find(|m| m.id == ID).unwrap().version, "1.1.0");
            untouched_bad(&root, state, &bad);
            drop(host);
            let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
            let (mut host, active, _) = owner_host(dir.path(), &root, &v1, pins());
            let input = write_input(dir.path(), "v11.json", &v2);
            let updated = host.update(&input, 3, active, false).unwrap();
            seed_bad(&root, state, &bad);
            assert_eq!(host.rollback(ID, updated.revision), Err(UNCERTAIN));
            assert_eq!(host.get_snapshot().revision, updated.revision + 1);
            assert_eq!(host.get_snapshot().mods.iter().find(|m| m.id == ID).unwrap().version, "1.0.0");
            untouched_bad(&root, state, &bad);
        }
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (mut host, active, _) = owner_host(dir.path(), &root, &v1, pins());
        host.store.fail_snapshot_clear_sync();
        let input = write_input(dir.path(), "v11.json", &v2);
        assert_eq!(host.update(&input, 3, active, false), Err(UNCERTAIN));
        assert_eq!(host.get_snapshot().revision, active + 1);
        assert_eq!(host.get_snapshot().mods.iter().find(|m| m.id == ID).unwrap().version, "1.1.0");
    }
    #[test]
    fn commit_failure_with_visible_change_clears_and_keeps_original_error() {
        let v1 = v4_manifest(ID, "1.0.0"); let v2 = v4_manifest(ID, "1.1.0"); let pins = || vec![pin(ID, "1.0.0", &v1), pin(ID, "1.1.0", &v2)];
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (mut host, active, _) = owner_host(dir.path(), &root, &v1, pins());
        let valid = snapshot_bytes(&root); let input = write_input(dir.path(), "v11.json", &v2);
        fs::write(root.join("registry.pending"), b"{\"revision\":99").unwrap();
        assert_eq!(host.update(&input, 3, active, false), Err(STORAGE));
        assert_eq!(snapshot_bytes(&root), valid); assert_eq!(host.get_snapshot().revision, active);
        drop(host);
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (mut host, active, _) = owner_host(dir.path(), &root, &v1, pins());
        let input = write_input(dir.path(), "v11.json", &v2);
        host.fail_after_rename();
        assert_eq!(host.update(&input, 3, active, false), Err("E_SAFE_MODE"));
        assert_eq!(host.get_snapshot().revision, active + 1);
        assert_eq!(host.get_snapshot().mods.iter().find(|m| m.id == ID).unwrap().version, "1.1.0");
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        drop(host);
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (mut host, active, _) = owner_host(dir.path(), &root, &v1, pins());
        let input = write_input(dir.path(), "v11.json", &v2);
        host.fail_after_rename(); host.store.fail_snapshot_clear_sync();
        assert_eq!(host.update(&input, 3, active, false), Err(UNCERTAIN));
        assert_eq!(host.get_snapshot().revision, active + 1);
        assert_eq!(host.get_snapshot().mods.iter().find(|m| m.id == ID).unwrap().version, "1.1.0");
        drop(host);
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let (mut host, active, _) = owner_host(dir.path(), &root, &v1, pins());
        let valid = snapshot_bytes(&root); let input = write_input(dir.path(), "v11.json", &v2);
        let updated = host.update(&input, 3, active, false).unwrap();
        seed_snapshot(&root, &valid);
        host.fail_after_rename();
        assert_eq!(host.rollback(ID, updated.revision), Err("E_SAFE_MODE"));
        assert_eq!(host.get_snapshot().revision, updated.revision + 1);
        assert_eq!(host.get_snapshot().mods.iter().find(|m| m.id == ID).unwrap().version, "1.0.0");
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
    }
    #[test]
    fn reinstall_clear_and_other_reinstall_preserve() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let v1 = v4_manifest(ID, "1.0.0"); let ov1 = v4_manifest(OTHER, "1.0.0");
        let (mut host, _, _) = owner_host(dir.path(), &root, &v1, vec![pin(ID, "1.0.0", &v1), pin(OTHER, "1.0.0", &ov1)]);
        let valid = snapshot_bytes(&root);
        let records_path = root.join("data").join(ID).join("screens/list.json"); let records = fs::read(&records_path).unwrap();
        let other_active = install_active(&mut host, dir.path(), OTHER, &ov1);
        host.uninstall(OTHER, other_active).unwrap(); assert_eq!(snapshot_bytes(&root), valid);
        let revision = host.get_snapshot().revision;
        host.install(&dir.path().join(format!("{OTHER}.json")), 8, revision).unwrap(); assert_eq!(snapshot_bytes(&root), valid);
        let revision = host.get_snapshot().revision;
        host.uninstall(ID, revision).unwrap(); seed_snapshot(&root, &valid);
        let revision = host.get_snapshot().revision;
        host.install(&dir.path().join(format!("{ID}.json")), 9, revision).unwrap();
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert_eq!(fs::read(&records_path).unwrap(), records);
    }
    #[test]
    fn identity_helper_keeps_unchanged_and_clears_changed() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let v1 = v4_manifest(ID, "1.0.0");
        let (host, _, _) = owner_host(dir.path(), &root, &v1, vec![pin(ID, "1.0.0", &v1)]);
        let valid = snapshot_bytes(&root);
        let installed = host.state.mods.get(ID).unwrap(); let (digest, caps) = (installed.digest.clone(), installed.capabilities.clone());
        assert_eq!(host.invalidate_companion_snapshot_if_changed(ID, &digest, &caps), Ok(()));
        assert_eq!(snapshot_bytes(&root), valid);
        assert_eq!(host.invalidate_companion_snapshot_if_changed(ID, &"0".repeat(64), &caps), Ok(()));
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        seed_snapshot(&root, &valid);
        assert_eq!(host.invalidate_companion_snapshot_if_changed(ID, &digest, &["ui.screens".to_string()]), Ok(()));
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
    }
    #[test]
    fn rollback_to_v3_destination_clears_snapshot_and_restores_base() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let v3 = v3_manifest(ID, "1.0.0"); let v4 = v4_manifest(ID, "1.1.0");
        let mut host = Host::open(&root, vec![pin(ID, "1.0.0", &v3), pin(ID, "1.1.0", &v4)]).unwrap();
        let active = install_active(&mut host, dir.path(), ID, &v3);
        let vals = BTreeMap::from([("name".to_string(), json!("Aki")), ("ready".to_string(), json!(true))]);
        let made = host.create_record(ID, "list", 0, vals).unwrap();
        let rev = host.select_record(ID, "list", made.revision, &made.id).unwrap().revision;
        let records_path = root.join("data").join(ID).join("screens/list.json"); let records = fs::read(&records_path).unwrap();
        let input = write_input(dir.path(), "v11.json", &v4);
        let updated = host.update(&input, 3, active, true).unwrap();
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        let rolled = host.rollback(ID, updated.revision).unwrap();
        assert_eq!(rolled.revision, updated.revision + 1);
        assert_eq!(rolled.mods.iter().find(|m| m.id == ID).unwrap().version, "1.0.0");
        assert_eq!(rolled.mods.iter().find(|m| m.id == ID).unwrap().capabilities, vec!["ui.screens".to_string()]);
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert_eq!(host.restore_companion_snapshot(), RestoreOutcome::Base);
        assert_eq!(fs::read(&records_path).unwrap(), records);
    }
    #[test]
    fn rollback_between_capability_sets_and_after_lifecycle_ops_succeeds() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let first = data_manifest("fixture.data", "1.0.0", &[]); let second = data_manifest("fixture.data", "1.1.0", &["bubble.visibility"]);
        let first_path = write_input(dir.path(), "first.json", &first); let second_path = write_input(dir.path(), "second.json", &second);
        let mut host = Host::open(&root, vec![pin("fixture.data", "1.0.0", &first), pin("fixture.data", "1.1.0", &second)]).unwrap();
        let installed = host.install(&first_path, 1, 0).unwrap();
        let active = host.activate("fixture.data", installed.revision).unwrap();
        let updated = host.update(&second_path, 2, active.revision, true).unwrap();
        assert_eq!(updated.mods[0].capabilities, vec!["bubble.visibility".to_string()]);
        let deactivated = host.deactivate("fixture.data", updated.revision).unwrap();
        let activated = host.activate("fixture.data", deactivated.revision).unwrap();
        let rolled = host.rollback("fixture.data", activated.revision).unwrap();
        assert_eq!(rolled.mods[0].version, "1.0.0");
        assert!(rolled.mods[0].capabilities.is_empty());
    }
    #[test]
    fn rollback_rejects_tampered_prior_capabilities_without_side_effects() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let v1 = v4_manifest(ID, "1.0.0"); let v2 = v4_manifest(ID, "1.1.0");
        let pins = vec![pin(ID, "1.0.0", &v1), pin(ID, "1.1.0", &v2)];
        let (mut host, active, rev) = owner_host(dir.path(), &root, &v1, pins.clone());
        let input = write_input(dir.path(), "v11.json", &v2);
        let updated = host.update(&input, 3, active, false).unwrap();
        drop(host);
        let registry_path = root.join("registry.json");
        let mut registry: Value = serde_json::from_slice(&fs::read(&registry_path).unwrap()).unwrap();
        registry["mods"][ID]["previous"]["capabilities"] = json!(["bubble.visibility"]);
        fs::write(&registry_path, serde_json::to_vec(&registry).unwrap()).unwrap();
        let mut host = Host::open(&root, pins).unwrap();
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        let valid = snapshot_bytes(&root); let revision = host.get_snapshot().revision;
        assert_eq!(revision, updated.revision);
        assert_eq!(host.rollback(ID, revision), Err(STORAGE));
        assert_eq!(snapshot_bytes(&root), valid);
        assert_eq!(host.get_snapshot().revision, revision);
        assert_eq!(host.get_snapshot().mods.iter().find(|m| m.id == ID).unwrap().version, "1.1.0");
    }
    #[test]
    fn update_and_rollback_hooks_report_uncertain_removing_snapshot_when_counter_is_corrupt() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let v1 = v4_manifest(ID, "1.0.0"); let v2 = v4_manifest(ID, "1.1.0");
        let pins = vec![pin(ID, "1.0.0", &v1), pin(ID, "1.1.0", &v2)];
        let (mut host, active, _) = owner_host(dir.path(), &root, &v1, pins);
        let valid = snapshot_bytes(&root);
        fs::write(root.join("companion/revision"), b"abc").unwrap();
        let input = write_input(dir.path(), "v11.json", &v2);
        assert_eq!(host.update(&input, 3, active, false), Err(UNCERTAIN));
        assert_eq!(host.get_snapshot().revision, active + 1);
        assert_eq!(host.get_snapshot().mods.iter().find(|m| m.id == ID).unwrap().version, "1.1.0");
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        seed_snapshot(&root, &valid);
        let revision = host.get_snapshot().revision;
        assert_eq!(host.rollback(ID, revision), Err(UNCERTAIN));
        assert_eq!(host.get_snapshot().revision, revision + 1);
        assert_eq!(host.get_snapshot().mods.iter().find(|m| m.id == ID).unwrap().version, "1.0.0");
        assert_eq!(host.store.load_applied_snapshot(), AppliedSnapshotState::Absent);
        assert_eq!(fs::read(root.join("companion/revision")).unwrap(), b"abc");
        assert_eq!(host.effective_companion_revision(), Err(STORAGE));
    }
    #[test]
    fn update_and_rollback_clear_owner_pending_without_persisted_snapshot() {
        let dir = tempfile::tempdir().unwrap(); let root = dir.path().join("host");
        let v1 = v4_manifest(ID, "1.0.0"); let v2 = v4_manifest(ID, "1.1.0");
        let pins = vec![pin(ID, "1.0.0", &v1), pin(ID, "1.1.0", &v2)];
        let mut host = Host::open(&root, pins).unwrap();
        install_active(&mut host, dir.path(), ID, &v1);
        let rev = add_record(&mut host, ID, values());
        let _turn = host.start_turn(TurnWindow::Main).unwrap();
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        assert!(matches!(host.pending_companion_choice(), Some(PendingCompanionChoice::Apply(pending)) if pending.snapshot.owner.id == ID));
        let input = write_input(dir.path(), "v11.json", &v2);
        let updated = host.update(&input, 3, host.get_snapshot().revision, false).unwrap();
        assert_eq!(host.pending_companion_choice(), None);
        assert!(!root.join("companion").exists());
        assert_eq!(updated.mods.iter().find(|m| m.id == ID).unwrap().version, "1.1.0");
        assert_eq!(host.apply_companion_snapshot(ID, "list", rev, "r1"), Ok(()));
        assert!(matches!(host.pending_companion_choice(), Some(PendingCompanionChoice::Apply(pending)) if pending.snapshot.owner.id == ID));
        let rolled = host.rollback(ID, updated.revision).unwrap();
        assert_eq!(host.pending_companion_choice(), None);
        assert!(!root.join("companion").exists());
        assert_eq!(rolled.mods.iter().find(|m| m.id == ID).unwrap().version, "1.0.0");
    }
}

#[cfg(test)]
mod ui_tests {
    use super::*;
    use crate::mod_host::store::{retry_reopen_while_busy, REOPEN_BUSY_DEADLINE};
    use crate::mod_host::trust::Pin;
    use semver::Version;
    use serde_json::json;
    use std::fs;

    fn pin(id: &str, version: &str, bytes: &[u8]) -> Pin {
        Pin {
            id: id.to_owned(),
            version: Version::parse(version).unwrap(),
            digest: import::sha256(bytes),
        }
    }

    fn v5_manifest_ui(id: &str, version: &str, files: &[(&str, &[u8])]) -> Vec<u8> {
        let entry = files
            .iter()
            .find(|(path, _)| path.ends_with(".html"))
            .unwrap()
            .0;
        serde_json::to_vec(&json!({
            "schemaVersion": 5,
            "kind": "screens",
            "id": id,
            "version": version,
            "hostApi": {"min": "1.0.0", "max": "1.0.0"},
            "capabilities": ["ui.screens", "companion.profile"],
            "settings": {},
            "screen": {
                "id": "list",
                "title": "Fixture",
                "titleField": "name",
                "maxRecords": 8,
                "fields": [{"id": "name", "label": "Name", "type": "string", "maxLength": 80, "default": ""}],
                "actions": ["create", "edit", "delete", "select"]
            },
            "ui": {
                "entry": entry,
                "files": files.iter().map(|(path, bytes)| json!({
                    "path": path,
                    "sha256": import::sha256(bytes),
                    "bytes": bytes.len(),
                })).collect::<Vec<_>>()
            }
        }))
        .unwrap()
    }

    fn write_v5_package(
        directory: &Path,
        name: &str,
        id: &str,
        version: &str,
        files: &[(&str, &[u8])],
    ) -> (PathBuf, Vec<u8>) {
        let package = directory.join(name);
        fs::create_dir_all(&package).unwrap();
        for (path, bytes) in files {
            let destination = package.join(path);
            fs::create_dir_all(destination.parent().unwrap()).unwrap();
            fs::write(destination, bytes).unwrap();
        }
        let bytes = v5_manifest_ui(id, version, files);
        let path = package.join("mod.json");
        fs::write(&path, &bytes).unwrap();
        (path, bytes)
    }

    fn v4_ui_manifest(id: &str, version: &str) -> Vec<u8> {
        serde_json::to_vec(&json!({
            "schemaVersion": 4,
            "kind": "screens",
            "id": id,
            "version": version,
            "hostApi": {"min": "1.0.0", "max": "1.0.0"},
            "capabilities": ["ui.screens", "companion.profile"],
            "settings": {},
            "screen": {
                "id": "list",
                "title": "Fixture",
                "titleField": "name",
                "maxRecords": 8,
                "fields": [{"id": "name", "label": "Name", "type": "string", "maxLength": 80, "default": ""}],
                "actions": ["create", "edit", "delete", "select"]
            }
        }))
        .unwrap()
    }

    fn modifier_files() -> Vec<(&'static str, &'static [u8])> {
        vec![
            ("ui/index.html", b"<!doctype html><html><body>v1</body></html>".as_slice()),
            ("ui/app.js", b"console.log('v1');".as_slice()),
            ("ui/assets/style.css", b"body { color: blue; }".as_slice()),
        ]
    }

    #[test]
    fn v5_import_copies_ui_bundle_and_exposes_ui_entry_in_snapshot() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let id = "fixture.ui";
        let files = modifier_files();
        let (path, bytes) = write_v5_package(directory.path(), "v1", id, "1.0.0", &files);
        let pins = vec![pin(id, "1.0.0", &bytes)];
        let mut host = Host::open(&root, pins.clone()).unwrap();
        let installed = host.install(&path, 1, 0).unwrap();

        let package = root.join("packages").join(id).join("1.0.0");
        assert_eq!(fs::read(package.join("mod.json")).unwrap(), bytes);
        for (relative, content) in &files {
            let stored = package.join(relative);
            assert_eq!(fs::read(&stored).unwrap(), *content, "{relative}");
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                assert_eq!(fs::metadata(&stored).unwrap().permissions().mode() & 0o777, 0o600);
            }
        }
        assert_eq!(fs::read_dir(root.join("staging")).unwrap().count(), 0);

        let view_json = serde_json::to_value(&installed).unwrap();
        assert_eq!(view_json["mods"][0]["uiEntry"], json!("ui/index.html"));
        let view = installed.mods.iter().find(|view| view.id == id).unwrap();
        assert_eq!(view.version, "1.0.0");

        // Not active yet: neither the host nor the store resolves the bundle.
        assert_eq!(host.active_ui_bundle(id, "1.0.0").unwrap(), None);
        assert_eq!(host.store.active_ui_bundle(id, "1.0.0").unwrap(), None);

        let active = host.activate(id, installed.revision).unwrap();
        let (ui_root, spec) = host.active_ui_bundle(id, "1.0.0").unwrap().unwrap();
        assert_eq!(ui_root, package.join("ui"));
        assert_eq!(spec.entry, "ui/index.html");
        assert_eq!(spec.files.len(), files.len());
        assert_eq!(
            host.store
                .active_ui_bundle(id, "1.0.0")
                .unwrap()
                .unwrap()
                .0,
            fs::canonicalize(package.join("ui")).unwrap()
        );
        assert_eq!(host.active_ui_bundle(id, "1.1.0").unwrap(), None);
        assert_eq!(host.active_ui_bundle("fixture.other", "1.0.0").unwrap(), None);

        let deactivated = host.deactivate(id, active.revision).unwrap();
        assert_eq!(host.active_ui_bundle(id, "1.0.0").unwrap(), None);
        assert_eq!(host.store.active_ui_bundle(id, "1.0.0").unwrap(), None);
        let _reactivated = host.activate(id, deactivated.revision).unwrap();

        // Host resolution uses only the committed validated declaration (no
        // bundle hashing or filesystem I/O); the standalone store accessor and
        // startup/rollback still re-verify the complete bundle.
        let stored = package.join("ui/app.js");
        let original = fs::read(&stored).unwrap();
        let mut changed = original.clone();
        changed[0] ^= 1;
        fs::write(&stored, &changed).unwrap();
        assert!(host.active_ui_bundle(id, "1.0.0").unwrap().is_some());
        assert_eq!(host.store.active_ui_bundle(id, "1.0.0").err(), Some("E_DIGEST"));
        fs::write(&stored, &original).unwrap();

        fs::write(package.join("ui/extra.js"), b"extra").unwrap();
        assert!(host.active_ui_bundle(id, "1.0.0").unwrap().is_some());
        assert_eq!(host.store.active_ui_bundle(id, "1.0.0").err(), Some("E_SCHEMA"));
        fs::remove_file(package.join("ui/extra.js")).unwrap();

        fs::remove_file(&stored).unwrap();
        assert!(host.active_ui_bundle(id, "1.0.0").unwrap().is_some());
        assert_eq!(host.store.active_ui_bundle(id, "1.0.0").err(), Some("E_SCHEMA"));
        fs::write(&stored, &original).unwrap();
        assert!(host.active_ui_bundle(id, "1.0.0").unwrap().is_some());

        // Safe mode suspends the effective claim in the host view; the store
        // still answers from the persisted active registry plus verification.
        drop(host);
        let safe = retry_reopen_while_busy(&root, REOPEN_BUSY_DEADLINE, || {
            Host::open_in_safe_mode(&root, pins.clone())
        });
        assert_eq!(safe.active_ui_bundle(id, "1.0.0").unwrap(), None);
        assert!(safe.store.active_ui_bundle(id, "1.0.0").unwrap().is_some());
    }

    #[test]
    fn v4_package_with_stray_ui_directory_stays_compatible_and_has_no_ui_entry() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let id = "fixture.ui";
        let source = directory.path().join("v4");
        fs::create_dir_all(source.join("ui/nested")).unwrap();
        fs::write(source.join("ui/index.html"), b"stray").unwrap();
        fs::write(source.join("ui/nested/extra.js"), b"stray").unwrap();
        let bytes = v4_ui_manifest(id, "1.0.0");
        let path = source.join("mod.json");
        fs::write(&path, &bytes).unwrap();

        let mut host = Host::open(&root, vec![pin(id, "1.0.0", &bytes)]).unwrap();
        let installed = host.install(&path, 1, 0).unwrap();
        let package = root.join("packages").join(id).join("1.0.0");
        let names: Vec<_> = fs::read_dir(&package)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        assert_eq!(names, ["mod.json"]);
        assert!(!package.join("ui").exists());
        let view = installed.mods.iter().find(|view| view.id == id).unwrap();
        assert_eq!(view.version, "1.0.0");
        let json = serde_json::to_value(&installed).unwrap();
        assert!(json["mods"][0].get("uiEntry").is_none());

        let active = host.activate(id, installed.revision).unwrap();
        assert_eq!(host.active_ui_bundle(id, "1.0.0").unwrap(), None);
        assert_eq!(host.store.active_ui_bundle(id, "1.0.0").unwrap(), None);
        let active_json = serde_json::to_value(&active).unwrap();
        assert!(active_json["mods"][0].get("uiEntry").is_none());
    }

    #[test]
    fn invalid_v5_ui_packages_leave_no_installed_version_or_staging_residue() {
        use std::os::unix::fs::symlink;
        for (case, expected) in [
            ("digest", "E_DIGEST"),
            ("length", "E_DIGEST"),
            ("missing", "E_SCHEMA"),
            ("non-regular", "E_SCHEMA"),
            ("extra", "E_SCHEMA"),
            ("symlink", "E_SCHEMA"),
        ] {
            let directory = tempfile::tempdir().unwrap();
            let root = directory.path().join("host");
            let id = "fixture.ui";
            let files = modifier_files();
            let (path, _bytes) = write_v5_package(directory.path(), "v1", id, "1.0.0", &files);
            let package = path.parent().unwrap().to_path_buf();
            match case {
                "digest" => {
                    let mut changed = files[1].1.to_vec();
                    changed[0] ^= 1;
                    fs::write(package.join("ui/app.js"), changed).unwrap();
                }
                "length" => {
                    let mut extended = files[1].1.to_vec();
                    extended.push(b'!');
                    fs::write(package.join("ui/app.js"), extended).unwrap();
                }
                "missing" => {
                    fs::remove_file(package.join("ui/app.js")).unwrap();
                }
                "non-regular" => {
                    fs::remove_file(package.join("ui/app.js")).unwrap();
                    fs::create_dir(package.join("ui/app.js")).unwrap();
                }
                "extra" => {
                    fs::write(package.join("ui/extra.js"), b"extra").unwrap();
                }
                "symlink" => {
                    let outside = directory.path().join("outside.js");
                    fs::write(&outside, files[1].1).unwrap();
                    fs::remove_file(package.join("ui/app.js")).unwrap();
                    symlink(&outside, package.join("ui/app.js")).unwrap();
                }
                _ => unreachable!(),
            }
            let mut host = Host::open(&root, Vec::new()).unwrap();
            assert_eq!(host.install(&path, 1, 0).err(), Some(expected), "{case}");
            assert_eq!(host.approve_import(&path, 1, 0).err(), Some(expected), "{case}");
            assert!(!root.join("packages").join(id).exists(), "{case}");
            assert!(!root.join("registry.json").exists(), "{case}");
            let staging = root.join("staging");
            if staging.exists() {
                assert_eq!(fs::read_dir(&staging).unwrap().count(), 0, "{case}");
            }
            assert!(host.get_snapshot().mods.is_empty(), "{case}");
        }
    }

    #[test]
    fn v5_rollback_uninstall_and_purge_clean_up_ui_bundles() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let id = "fixture.ui";
        let first = modifier_files();
        let second = vec![
            ("ui/index.html", b"<!doctype html><html><body>v2</body></html>".as_slice()),
            ("ui/other.js", b"console.log('v2');".as_slice()),
        ];
        let (first_path, first_bytes) =
            write_v5_package(directory.path(), "v1", id, "1.0.0", &first);
        let (second_path, second_bytes) =
            write_v5_package(directory.path(), "v2", id, "1.1.0", &second);
        let pins = vec![
            pin(id, "1.0.0", &first_bytes),
            pin(id, "1.1.0", &second_bytes),
        ];
        let mut host = Host::open(&root, pins).unwrap();
        let installed = host.install(&first_path, 1, 0).unwrap();
        let active = host.activate(id, installed.revision).unwrap();
        let updated = host
            .update(&second_path, 2, active.revision, false)
            .unwrap();
        assert_eq!(updated.mods[0].version, "1.1.0");
        let updated_json = serde_json::to_value(&updated).unwrap();
        assert_eq!(updated_json["mods"][0]["uiEntry"], json!("ui/index.html"));
        assert_eq!(
            fs::read(root.join("packages/fixture.ui/1.1.0/ui/other.js")).unwrap(),
            second[1].1
        );
        assert!(root.join("packages/fixture.ui/1.0.0/ui/index.html").exists());

        // Rollback swaps the active bundle atomically; the prior version's ui
        // files remain intact and its entry is projected again.
        let rolled = host.rollback(id, updated.revision).unwrap();
        assert_eq!(rolled.mods[0].version, "1.0.0");
        let rolled_json = serde_json::to_value(&rolled).unwrap();
        assert_eq!(rolled_json["mods"][0]["uiEntry"], json!("ui/index.html"));
        let (root_path, spec) = host.active_ui_bundle(id, "1.0.0").unwrap().unwrap();
        assert_eq!(
            root_path,
            root.join("packages/fixture.ui/1.0.0/ui")
        );
        assert_eq!(spec.files.len(), first.len());
        assert_eq!(
            fs::read(root_path.join("app.js")).unwrap(),
            first[1].1
        );

        // A tampered prior ui bundle refuses rollback without touching state.
        let prior_js = root.join("packages/fixture.ui/1.1.0/ui/other.js");
        let prior_original = fs::read(&prior_js).unwrap();
        fs::write(&prior_js, b"bad!").unwrap();
        let before_revision = rolled.revision;
        assert_eq!(host.rollback(id, rolled.revision), Err("E_DIGEST"));
        assert_eq!(host.get_snapshot().revision, before_revision);
        assert_eq!(host.active_ui_bundle(id, "1.0.0").unwrap().unwrap().1.files.len(), first.len());
        fs::write(&prior_js, &prior_original).unwrap();

        // Uninstall detaches and discards every version directory with its ui/.
        let removed = host.uninstall(id, before_revision).unwrap();
        assert!(removed.mods.is_empty());
        assert!(!root.join("packages/fixture.ui").exists());
        assert!(!root.join("packages/fixture.ui/1.0.0/ui").exists());
        assert!(!root.join("packages/fixture.ui/1.1.0/ui").exists());
        assert_eq!(host.active_ui_bundle(id, "1.0.0").unwrap(), None);
        assert_eq!(host.store.active_ui_bundle(id, "1.0.0").unwrap(), None);
        let data = root.join("data/fixture.ui");
        assert!(data.exists());
        assert_eq!(host.purge(id, removed.revision, false), Err("E_UNAUTHORIZED"));
        let purged = host.purge(id, removed.revision, true).unwrap();
        assert_eq!(purged.revision, removed.revision);
        assert!(!data.exists());
        assert!(!root.join("packages/fixture.ui").exists());
        let staging = root.join("staging");
        if staging.exists() {
            assert_eq!(fs::read_dir(&staging).unwrap().count(), 0);
        }
    }
}
