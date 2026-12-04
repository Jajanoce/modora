export type ModSettings = Record<string, boolean | number | string>;

export type SettingDeclaration =
	| { type: 'boolean'; default: boolean }
	| { type: 'integer'; min: number; max: number; default: number }
	| { type: 'string'; maxLength: number; default: string }
	| { type: 'enum'; values: string[]; default: string };

export type SettingsSchema = Record<string, SettingDeclaration>;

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
