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
	process?: ProcessView;
}

/**
 * One declared editor field. Mirrors `Field` in src-tauri/src/mod_host/screen.rs:
 * a discriminated union by `type`, including the `text` variant that shares the
 * string shape with its own byte ceiling.
 */
export type ScreenField =
	| { type: 'boolean'; id: string; label: string; required: boolean; default: boolean }
	| { type: 'integer'; id: string; label: string; required: boolean; min: number; max: number; default: number }
	| { type: 'string'; id: string; label: string; required: boolean; maxLength: number; default: string }
	| { type: 'text'; id: string; label: string; required: boolean; maxLength: number; default: string }
	| { type: 'enum'; id: string; label: string; required: boolean; values: string[]; default: string };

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
	id: string;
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
