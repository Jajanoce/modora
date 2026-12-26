export type ModSettings = Record<string, boolean | number | string>;

export type SettingDeclaration =
	| { type: 'boolean'; default: boolean }
	| { type: 'integer'; min: number; max: number; default: number }
	| { type: 'string'; maxLength: number; default: string }
	| { type: 'enum'; values: string[]; default: string };

export type SettingsSchema = Record<string, SettingDeclaration>;

export type ProcessState = 'stopped' | 'starting' | 'running' | 'stopping' | 'crashed' | 'disabled';

export type MicState = 'idle' | 'listening' | 'capturing' | 'tts-suspended' | 'paused' | 'stopped';

export interface ProcessView {
	state: ProcessState;
	mic: MicState;
	generation: number;
	sequence: number;
	failures: number;
	lastError: string | null;
}

export interface ProcessStatusEntry extends ProcessView {
	id: string;
}

export interface ModView {
	id: string;
	version: string;
	active: boolean;
	capabilities: string[];
	settings: ModSettings;
	settingsSchema?: SettingsSchema;
	disabled: string | null;
	provenance: {
		source: 'local-import' | 'curated';
		digest: string;
		importedAt: number;
		approval: 'local' | 'curated';
	};
	kind: 'contribution' | 'process' | 'screens';
	/**
	 * Declared v5 `ui/` entry path (for example `ui/index.html`). Mirrors
	 * `ModView.ui_entry` in src-tauri/src/mod_host/host.rs: serialized as
	 * `uiEntry`, omitted when the mod has no UI bundle and never serialized as
	 * `null`.
	 */
	uiEntry?: string;
	process?: ProcessView;
}

/**
 * One declared editor field. Mirrors `Field` in src-tauri/src/mod_host/screen.rs:
 * a discriminated union by `type`, including the `text` variant that shares the
 * string shape with its own byte ceiling.
 *
 * `maxLength` counts UTF-8 bytes, not characters, in both the `string` and
 * `text` variants (matching Rust `str::len`); the host rejects declarations
 * above 2048 bytes for `string` and 8192 bytes for `text`.
 *
 * `id-set` is v4-only: a list of unique opaque IDs. `maxItems` and
 * `maxItemLength` (UTF-8 bytes) must each be in 1..=64, and the only valid
 * declaration default is `[]`.
 */
export type ScreenField =
	| { type: 'boolean'; id: string; label: string; required: boolean; default: boolean }
	| { type: 'integer'; id: string; label: string; required: boolean; min: number; max: number; default: number }
	| { type: 'string'; id: string; label: string; required: boolean; maxLength: number; default: string }
	| { type: 'text'; id: string; label: string; required: boolean; maxLength: number; default: string }
	| { type: 'enum'; id: string; label: string; required: boolean; values: string[]; default: string }
	| { type: 'id-set'; id: string; label: string; required: boolean; maxItems: number; maxItemLength: number; default: string[] };

/** An `id-set` field declaration: bounded unique opaque IDs, defaulting to `[]`. */
export type ScreenIdSetField = Extract<ScreenField, { type: 'id-set' }>;

/** One serialized screen field value: scalars, plus `string[]` for `id-set`. */
export type ScreenFieldValue = boolean | number | string | string[];

/** Closed host-managed screen actions, declared by the package. */
export type ScreenAction = 'create' | 'edit' | 'delete' | 'select';

/** Mirrors `Screen` in src-tauri/src/mod_host/screen.rs. */
export interface ScreenDeclaration {
	id: string;
	title: string;
	titleField: string;
	maxRecords: number;
	fields: ScreenField[];
	actions: ScreenAction[];
}

export interface ScreenRecord {
	id: string;
	values: Record<string, unknown>;
}

/** Mirrors `ScreenView` in src-tauri/src/mod_host/runtime.rs. */
export interface ScreenView {
	screen: ScreenDeclaration;
	records: ScreenRecord[];
	selection: string | null;
	revision: number;
	draft: Record<string, unknown>;
	problem: string | null;
}

/** Result of one screen write; the registry revision never moves here. */
export interface RecordWrite {
	/** Id of the record this write created or affected. */
	id: string;
	/** New revision of the records document, not the registry revision. */
	revision: number;
}

/**
 * Global bubble modes the host accepts from a `bubble.visibility` contribution.
 * `MODES` in src-tauri/src/mod_host/manifest.rs rejects every other value, so the
 * projection can only serialize one of these three.
 */
export type BubbleMode = 'observe' | 'hide-when-present' | 'show-normal';

/**
 * Resolved global Bubble policy: at most one active owner and its global mode.
 * Mirrors `BubbleView` in src-tauri/src/mod_host/host.rs, where both fields are
 * always serialized (`owner: Option<String>` becomes `owner: null`).
 */
export interface BubbleView {
	owner: string | null;
	mode: BubbleMode;
}

/**
 * Overlay-safe projection returned by `mod_host_projection`.
 * Mirrors `BubbleProjection` in src-tauri/src/mod_host/runtime.rs.
 */
export interface BubbleProjection {
	revision: number;
	bubble: BubbleView;
}

/** Fixed companion roles; an absent key is not projected, null is explicit unset. */
export interface CompanionRoles {
	name?: string | null;
	personality?: string | null;
	voice?: string | null;
	avatar?: string | null;
	'animations.thinking'?: string | null;
	'animations.idle'?: string[] | null;
	'animations.gesture'?: string[] | null;
	poses?: string[] | null;
}

export type CompanionPending = 'apply' | 'clear';

/** Main-window status: applied snapshot presence and pending choice. */
export interface CompanionStatus {
	applied: boolean;
	pending: CompanionPending | null;
}

/** Closed warnings for an unreadable applied snapshot. */
export type CompanionWarning =
	| 'E_SNAPSHOT_EMPTY'
	| 'E_SNAPSHOT_JSON'
	| 'E_SNAPSHOT_UNREADABLE'
	| 'E_SNAPSHOT_STALE'
	| 'E_SNAPSHOT_LIMIT'
	| 'E_SNAPSHOT_UNKNOWN_KEY'
	| 'E_SNAPSHOT_SCHEMA';

/**
 * Minimal effective companion view from `mod_host_companion_view`.
 * Overlay gets `revision`, `roles` and `warnings`; main also gets the limited
 * `owner`, `status` and `provenance`. Source, digest, capabilities, paths and
 * raw records never serialize here.
 */
export interface CompanionView {
	revision: number;
	roles: CompanionRoles | null;
	warnings: CompanionWarning[];
	owner?: string | null;
	provenance?: 'local' | 'curated' | null;
	status?: CompanionStatus;
}

export interface ModHostSnapshot {
	revision: number;
	bubble: BubbleView;
	mods: ModView[];
}

export interface ImportCandidate {
	id: string;
	version: string;
	digest: string;
	capabilities: string[];
	exclusive: boolean;
	requiresConsent: boolean;
	settingsSchema?: SettingsSchema;
}
