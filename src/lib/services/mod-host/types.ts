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
	kind: 'contribution' | 'process';
	process?: ProcessView;
}

export interface ModHostSnapshot {
	revision: number;
	bubble?: unknown;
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
