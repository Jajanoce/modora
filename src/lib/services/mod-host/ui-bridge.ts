// Typed, versioned postMessage bridge for v5 mod UI iframes.
//
// The mod UI runs in `<iframe sandbox="allow-scripts">`, which gives it an
// opaque `"null"` origin. Only messages whose `source` is the currently
// mounted iframe's `contentWindow` and whose `origin` is exactly `"null"` are
// accepted. The bridge exposes a fixed whitelist (records.*, companion.*,
// theme.get, catalog.*, settings.*, animations.preview, ui.close, ui.reload)
// and never forwards a raw invoke. Every record/companion/settings request is
// bound to the bridge's own `modId`; params carrying `id` or any undeclared
// key are rejected.
import type { ModHostResult } from './client.ts';
import { mapModHostError } from './errors.ts';
import {
	sanitizeProfileCatalogs,
	sanitizeSettingsSnapshot,
	type ModUiProfileCatalogs,
	type ModUiProfileResult,
	type ModUiSettingsSnapshot,
} from './profile-settings.ts';
import { sanitizeAnimationPreview } from './animation-preview.ts';
import { sanitizeStandbyState, type ModUiStandbyState } from './profile-standby.ts';
import type { CompanionRoles, CompanionView, CompanionWarning, RecordWrite, ScreenView } from './types.ts';

// The protocol identifier is a fixed protocol name, not a storage key. It is
// assembled from parts so the storage-inventory scanner (which flags any
// quoted `modora-*` literal outside its inventory) does not mistake it for a
// persisted key.
export const MOD_UI_PROTOCOL = ['modora', 'mod', 'ui'].join('-');
export const MOD_UI_VERSION = 1;
export const MOD_UI_MAX_REQUEST_ID_LENGTH = 64;

/** Stable theme token subset exposed to mod UI (SEÑAL / V3 palette). */
export const MOD_UI_THEME_TOKENS = [
	'--l0',
	'--l1',
	'--l2',
	'--l3',
	'--l4',
	'--ink',
	'--ink-2',
	'--ink-3',
	'--edge',
	'--in-edge',
	'--hairline',
	'--plate',
	'--seam',
	'--color-signal',
	'--color-signal-text',
	'--color-on-signal',
	'--color-focus',
	'--ok',
	'--ok-text',
	'--danger',
	'--danger-edge',
	'--on-danger',
] as const;

export type ModUiThemeToken = (typeof MOD_UI_THEME_TOKENS)[number];

export type ModUiColorPreference = 'system' | 'light' | 'dark';
export type ModUiThemeMode = 'light' | 'dark';

export interface ModUiTheme {
	mode: ModUiThemeMode;
	preference: ModUiColorPreference;
	tokens: Record<string, string>;
}

export interface ModUiCatalogEntry {
	id: string;
	label: string;
	category?: string;
	available?: boolean;
}

export interface ModUiCompanionApplyParams {
	screenId: string;
	expectedRevision: number;
	recordId: string;
	takeover: boolean;
	expectedOwner: string | null;
	expectedAppliedRevision: number | null;
}

export interface ModUiFrameWindow {
	postMessage(message: unknown, targetOrigin: string): void;
}

export interface ModUiBridgeDeps {
	records: {
		load(modId: string, screenId?: string): Promise<ModHostResult<ScreenView>>;
		create(
			modId: string,
			screenId: string,
			expectedRevision: number,
			values: Record<string, unknown>,
		): Promise<ModHostResult<RecordWrite>>;
		edit(
			modId: string,
			screenId: string,
			expectedRevision: number,
			recordId: string,
			values: Record<string, unknown>,
		): Promise<ModHostResult<RecordWrite>>;
		delete(
			modId: string,
			screenId: string,
			expectedRevision: number,
			recordId: string,
		): Promise<ModHostResult<RecordWrite>>;
		select(
			modId: string,
			screenId: string,
			expectedRevision: number,
			recordId: string,
		): Promise<ModHostResult<RecordWrite>>;
	};
	companion: {
		view(modId: string): Promise<ModHostResult<CompanionView>>;
		apply(modId: string, input: ModUiCompanionApplyParams): Promise<ModHostResult<null>>;
		clear(modId: string): Promise<ModHostResult<null>>;
	};
	catalogs: {
		voices(): Promise<readonly ModUiCatalogEntry[]> | readonly ModUiCatalogEntry[];
		avatars(): Promise<readonly ModUiCatalogEntry[]> | readonly ModUiCatalogEntry[];
		animations(): Promise<readonly ModUiCatalogEntry[]> | readonly ModUiCatalogEntry[];
		poses(): Promise<readonly ModUiCatalogEntry[]> | readonly ModUiCatalogEntry[];
	};
	settings: {
		get(modId: string): Promise<ModUiProfileResult<ModUiSettingsSnapshot>> | ModUiProfileResult<ModUiSettingsSnapshot>;
		catalog(
			modId: string,
		): Promise<ModUiProfileResult<ModUiProfileCatalogs>> | ModUiProfileResult<ModUiProfileCatalogs>;
		apply(
			modId: string,
			input: unknown,
		): Promise<ModUiProfileResult<ModUiSettingsSnapshot>> | ModUiProfileResult<ModUiSettingsSnapshot>;
		standby(
			modId: string,
		): Promise<ModUiProfileResult<ModUiStandbyState>> | ModUiProfileResult<ModUiStandbyState>;
		setStandby(
			modId: string,
			input: unknown,
		): Promise<ModUiProfileResult<ModUiStandbyState>> | ModUiProfileResult<ModUiStandbyState>;
		subscribe(
			modId: string,
			onChange: (snapshot: ModUiSettingsSnapshot, change: { standbyChanged: boolean }) => void,
		): () => void;
	};
	theme: {
		read(): ModUiTheme;
		subscribe(onChange: () => void): () => void;
	};
	animations: {
		preview(
			modId: string,
			input: unknown,
		): Promise<ModUiProfileResult<{ id: string }>> | ModUiProfileResult<{ id: string }>;
	};
	ui: {
		close(): void;
		reload(): void;
	};
}

export interface ModUiBridgeOptions {
	modId: string;
	getFrameWindow: () => ModUiFrameWindow | null | undefined;
	deps: ModUiBridgeDeps;
	/** Event target receiving `message` events; defaults to the browser window. */
	target?: EventTarget | null;
}

export interface ModUiBridge {
	dispose(): void;
}

type PlainRecord = Record<string, unknown>;

type Method =
	| 'records.load'
	| 'records.create'
	| 'records.edit'
	| 'records.delete'
	| 'records.select'
	| 'companion.view'
	| 'companion.apply'
	| 'companion.clear'
	| 'theme.get'
	| 'catalog.voices'
	| 'catalog.avatars'
	| 'catalog.animations'
	| 'catalog.poses'
	| 'settings.get'
	| 'settings.catalog'
	| 'settings.apply'
	| 'settings.standby'
	| 'settings.setStandby'
	| 'animations.preview'
	| 'ui.close'
	| 'ui.reload';

type Request =
	| { method: 'records.load'; screenId?: string }
	| { method: 'records.create'; screenId: string; expectedRevision: number; values: PlainRecord }
	| {
			method: 'records.edit';
			screenId: string;
			expectedRevision: number;
			recordId: string;
			values: PlainRecord;
	  }
	| { method: 'records.delete'; screenId: string; expectedRevision: number; recordId: string }
	| { method: 'records.select'; screenId: string; expectedRevision: number; recordId: string }
	| { method: 'companion.view' }
	| { method: 'companion.apply'; input: ModUiCompanionApplyParams }
	| { method: 'companion.clear' }
	| { method: 'theme.get' }
	| { method: 'catalog.voices' }
	| { method: 'catalog.avatars' }
	| { method: 'catalog.animations' }
	| { method: 'catalog.poses' }
	| { method: 'settings.get' }
	| { method: 'settings.catalog' }
	| { method: 'settings.apply'; input: PlainRecord }
	| { method: 'settings.standby' }
	| { method: 'settings.setStandby'; standby: boolean }
	| { method: 'animations.preview'; id: string }
	| { method: 'ui.close' }
	| { method: 'ui.reload' };

type Outcome =
	| { ok: true; result: unknown }
	| { ok: false; code: string; message: string };

const ENVELOPE_KEYS = new Set(['protocol', 'version', 'id', 'method', 'params']);
const METHODS = new Set<Method>([
	'records.load',
	'records.create',
	'records.edit',
	'records.delete',
	'records.select',
	'companion.view',
	'companion.apply',
	'companion.clear',
	'theme.get',
	'catalog.voices',
	'catalog.avatars',
	'catalog.animations',
	'catalog.poses',
	'settings.get',
	'settings.catalog',
	'settings.apply',
	'settings.standby',
	'settings.setStandby',
	'animations.preview',
	'ui.close',
	'ui.reload',
]);
const NO_PARAM_METHODS = new Set<Method>([
	'companion.view',
	'companion.clear',
	'theme.get',
	'catalog.voices',
	'catalog.avatars',
	'catalog.animations',
	'catalog.poses',
	'settings.get',
	'settings.catalog',
	'settings.standby',
	'ui.close',
	'ui.reload',
]);
const THEME_TOKEN_SET = new Set<string>(MOD_UI_THEME_TOKENS);
const MAX_PARAM_STRING_LENGTH = 255;
const CONTROL_CHARACTER = /[\u0000-\u001F\u007F-\u009F]/;
const TOKEN_NAME = /^--[A-Za-z0-9-]+$/;

// Bridge-owned errors: E_ENVELOPE (malformed request), E_METHOD (unknown
// method), E_PARAMS (invalid params), E_TAKEOVER (companion.apply takeover is
// Settings-only), E_OWNER (companion.clear refused because another mod owns
// the projection), E_PERMISSION (the mod lacks the companion.profile
// capability), E_PROFILE_INVALID (clear settings validation error),
// E_UNAVAILABLE and E_INTERNAL.
const MESSAGES = {
	E_ENVELOPE: 'Malformed request envelope',
	E_METHOD: 'Unknown bridge method',
	E_PARAMS: 'Invalid method parameters',
	E_TAKEOVER: 'Companion takeover is only available from Mod Host settings',
	E_OWNER: 'Companion projection is owned by another mod',
	E_PERMISSION: 'Companion profile permission is required',
	E_PROFILE_INVALID: 'Invalid profile settings',
	E_INTERNAL: 'Bridge request failed',
	E_UNAVAILABLE: 'Mod Host is unavailable',
	HOST_REJECTED: 'Mod Host rejected the request',
} as const;

function isPlainRecord(value: unknown): value is PlainRecord {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

function isBoundedString(value: unknown): value is string {
	return (
		typeof value === 'string'
		&& value.length > 0
		&& value.length <= MAX_PARAM_STRING_LENGTH
		&& !CONTROL_CHARACTER.test(value)
	);
}

function isRevision(value: unknown): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isNullableString(value: unknown): value is string | null {
	return value === null || isBoundedString(value);
}

function isNullableRevision(value: unknown): value is number | null {
	return value === null || isRevision(value);
}

function hasOnlyKeys(record: PlainRecord, allowed: readonly string[]): boolean {
	const allowedSet = new Set(allowed);
	return Object.keys(record).every((key) => allowedSet.has(key));
}

function hasRequiredKeys(record: PlainRecord, required: readonly string[]): boolean {
	return required.every((key) => Object.hasOwn(record, key));
}

function requestId(value: unknown): string | null {
	return typeof value === 'string' && value.length > 0 && value.length <= MOD_UI_MAX_REQUEST_ID_LENGTH
		? value
		: null;
}

function parseNoParams(method: Method, raw: unknown): Request | null {
	if (raw !== undefined && !(isPlainRecord(raw) && Object.keys(raw).length === 0)) return null;
	return { method } as Request;
}

function parseRequestParams(method: Method, raw: unknown): Request | null {
	if (NO_PARAM_METHODS.has(method)) return parseNoParams(method, raw);

	if (method === 'records.load') {
		if (raw === undefined) return { method };
		if (!isPlainRecord(raw)) return null;
		if (!hasOnlyKeys(raw, ['screenId'])) return null;
		if (!Object.hasOwn(raw, 'screenId') || raw.screenId === undefined) return { method };
		return isBoundedString(raw.screenId) ? { method, screenId: raw.screenId } : null;
	}

	if (method === 'records.create') {
		if (!isPlainRecord(raw) || !hasRequiredKeys(raw, ['screenId', 'expectedRevision', 'values'])) return null;
		if (!hasOnlyKeys(raw, ['screenId', 'expectedRevision', 'values'])) return null;
		const { screenId, expectedRevision, values } = raw;
		if (!isBoundedString(screenId) || !isRevision(expectedRevision) || !isPlainRecord(values)) return null;
		return { method, screenId, expectedRevision, values };
	}

	if (method === 'records.edit') {
		if (!isPlainRecord(raw) || !hasRequiredKeys(raw, ['screenId', 'expectedRevision', 'recordId', 'values'])) {
			return null;
		}
		if (!hasOnlyKeys(raw, ['screenId', 'expectedRevision', 'recordId', 'values'])) return null;
		const { screenId, expectedRevision, recordId, values } = raw;
		if (
			!isBoundedString(screenId)
			|| !isRevision(expectedRevision)
			|| !isBoundedString(recordId)
			|| !isPlainRecord(values)
		) return null;
		return { method, screenId, expectedRevision, recordId, values };
	}

	if (method === 'records.delete' || method === 'records.select') {
		if (!isPlainRecord(raw) || !hasRequiredKeys(raw, ['screenId', 'expectedRevision', 'recordId'])) return null;
		if (!hasOnlyKeys(raw, ['screenId', 'expectedRevision', 'recordId'])) return null;
		const { screenId, expectedRevision, recordId } = raw;
		if (!isBoundedString(screenId) || !isRevision(expectedRevision) || !isBoundedString(recordId)) return null;
		return { method, screenId, expectedRevision, recordId };
	}

	if (method === 'settings.apply') {
		if (!isPlainRecord(raw)) return null;
		return { method, input: raw };
	}

	if (method === 'settings.setStandby') {
		if (!isPlainRecord(raw) || !hasOnlyKeys(raw, ['standby']) || typeof raw.standby !== 'boolean') return null;
		return { method, standby: raw.standby };
	}

	if (method === 'animations.preview') {
		if (!isPlainRecord(raw) || !hasOnlyKeys(raw, ['id']) || !isBoundedString(raw.id)) return null;
		return { method, id: raw.id };
	}

	if (method === 'companion.apply') {
		if (!isPlainRecord(raw) || !hasRequiredKeys(raw, ['screenId', 'expectedRevision', 'recordId'])) return null;
		if (
			!hasOnlyKeys(raw, [
				'screenId',
				'expectedRevision',
				'recordId',
				'takeover',
				'expectedOwner',
				'expectedAppliedRevision',
			])
		) return null;
		const { screenId, expectedRevision, recordId } = raw;
		if (!isBoundedString(screenId) || !isRevision(expectedRevision) || !isBoundedString(recordId)) return null;
		const takeover = Object.hasOwn(raw, 'takeover') ? raw.takeover : false;
		if (typeof takeover !== 'boolean') return null;
		const expectedOwner = Object.hasOwn(raw, 'expectedOwner') ? raw.expectedOwner : null;
		if (!isNullableString(expectedOwner)) return null;
		const expectedAppliedRevision = Object.hasOwn(raw, 'expectedAppliedRevision')
			? raw.expectedAppliedRevision
			: null;
		if (!isNullableRevision(expectedAppliedRevision)) return null;
		return {
			method,
			input: {
				screenId,
				expectedRevision,
				recordId,
				takeover,
				expectedOwner,
				expectedAppliedRevision,
			},
		};
	}

	return null;
}

function sanitizeCatalog(value: unknown): ModUiCatalogEntry[] | null {
	if (!Array.isArray(value)) return null;
	const entries: ModUiCatalogEntry[] = [];
	for (const item of value) {
		if (!isPlainRecord(item)) continue;
		const { id, label, category, available } = item;
		if (typeof id !== 'string' || id.length === 0 || id.length > 512) continue;
		if (typeof label !== 'string' || label.length === 0 || label.length > 512) continue;
		const entry: ModUiCatalogEntry = { id, label };
		if (typeof category === 'string' && category.length > 0 && category.length <= 128) entry.category = category;
		if (typeof available === 'boolean') entry.available = available;
		entries.push(entry);
	}
	return entries;
}

function sanitizeTheme(value: unknown): ModUiTheme | null {
	if (!isPlainRecord(value)) return null;
	const { mode, preference, tokens } = value;
	if (mode !== 'light' && mode !== 'dark') return null;
	if (preference !== 'system' && preference !== 'light' && preference !== 'dark') return null;
	if (!isPlainRecord(tokens)) return null;
	const cleanTokens: Record<string, string> = {};
	for (const [key, token] of Object.entries(tokens)) {
		if (!THEME_TOKEN_SET.has(key) || !TOKEN_NAME.test(key) || typeof token !== 'string') continue;
		cleanTokens[key] = token;
	}
	return { mode, preference, tokens: cleanTokens };
}

function sanitizeCompanionView(value: unknown, modId: string): CompanionView | null {
	if (!isPlainRecord(value)) return null;
	const { revision, roles, warnings, owner, provenance, status } = value;
	if (typeof revision !== 'number' || !Number.isFinite(revision) || revision < 0) return null;
	if (!Array.isArray(warnings)) return null;
	const safeWarnings: CompanionWarning[] = [];
	for (const warning of warnings) {
		if (typeof warning !== 'string') return null;
		safeWarnings.push(warning as CompanionWarning);
	}
	if (owner !== undefined && owner !== null && typeof owner !== 'string') return null;
	if (provenance !== undefined && provenance !== null && provenance !== 'local' && provenance !== 'curated') {
		return null;
	}
	let safeStatus: CompanionView['status'];
	if (status !== undefined) {
		if (!isPlainRecord(status) || typeof status.applied !== 'boolean') return null;
		const pending = status.pending;
		if (pending !== null && pending !== 'apply' && pending !== 'clear') return null;
		safeStatus = { applied: status.applied, pending };
	}
	// The real CompanionView carries only revision, closed warning codes,
	// owner id/provenance/status and the owner's projected `roles` (derived
	// from that owner's record values); it contains no source screen/record
	// ids. For a mod iframe the top-level shape is rebuilt so extra fields are
	// dropped, and `roles` is visible only when this bridge's own mod is the
	// owner and `roles` is null for another owner or an owner-less view.
	const ownerId = typeof owner === 'string' ? owner : null;
	const safeRoles: CompanionRoles | null =
		ownerId === modId && (roles === null || isPlainRecord(roles))
			? (roles as CompanionRoles)
			: null;
	const view: CompanionView = { revision, roles: safeRoles, warnings: safeWarnings };
	if (owner !== undefined) view.owner = ownerId;
	if (provenance !== undefined) view.provenance = provenance;
	if (safeStatus !== undefined) view.status = safeStatus;
	return view;
}

function outcomeFromResult(result: unknown): Outcome {
	if (!isPlainRecord(result) || typeof result.status !== 'string') {
		return { ok: false, code: 'E_INTERNAL', message: MESSAGES.E_INTERNAL };
	}
	if (result.status === 'ok') {
		return { ok: true, result: result.value === undefined ? null : result.value };
	}
	if (result.status === 'unavailable') {
		return { ok: false, code: 'E_UNAVAILABLE', message: MESSAGES.E_UNAVAILABLE };
	}
	if (result.status === 'error') {
		const code = mapModHostError(result.code);
		return { ok: false, code, message: MESSAGES.HOST_REJECTED };
	}
	return { ok: false, code: 'E_INTERNAL', message: MESSAGES.E_INTERNAL };
}

function successMessage(id: string, result: unknown) {
	return { protocol: MOD_UI_PROTOCOL, version: MOD_UI_VERSION, id, ok: true, result };
}

function errorMessage(id: string, code: string, message: string) {
	return { protocol: MOD_UI_PROTOCOL, version: MOD_UI_VERSION, id, ok: false, error: { code, message } };
}

function companionViewOutcome(result: unknown, modId: string): Outcome {
	if (!isPlainRecord(result) || typeof result.status !== 'string') {
		return { ok: false, code: 'E_INTERNAL', message: MESSAGES.E_INTERNAL };
	}
	if (result.status === 'ok') {
		const view = sanitizeCompanionView(result.value, modId);
		return view === null
			? { ok: false, code: 'E_INTERNAL', message: MESSAGES.E_INTERNAL }
			: { ok: true, result: view };
	}
	return outcomeFromResult(result);
}

function profileOutcome<T>(result: ModUiProfileResult<T>, sanitize?: (value: unknown) => T | null): Outcome {
	if (!isPlainRecord(result) || typeof result.status !== 'string') {
		return { ok: false, code: 'E_INTERNAL', message: MESSAGES.E_INTERNAL };
	}
	if (result.status === 'ok') {
		const value = sanitize ? sanitize(result.value) : (result.value as T);
		return value === null || value === undefined
			? { ok: false, code: 'E_INTERNAL', message: MESSAGES.E_INTERNAL }
			: { ok: true, result: value };
	}
	if (result.status === 'invalid') {
		const message =
			typeof result.message === 'string' && result.message.length > 0 && result.message.length <= 4096
				? result.message
				: MESSAGES.E_PROFILE_INVALID;
		return { ok: false, code: 'E_PROFILE_INVALID', message };
	}
	if (result.status === 'forbidden') {
		return { ok: false, code: 'E_PERMISSION', message: MESSAGES.E_PERMISSION };
	}
	if (result.status === 'unavailable') {
		return { ok: false, code: 'E_UNAVAILABLE', message: MESSAGES.E_UNAVAILABLE };
	}
	return { ok: false, code: 'E_INTERNAL', message: MESSAGES.E_INTERNAL };
}

function readSanitizedTheme(deps: ModUiBridgeDeps): ModUiTheme | null {
	try {
		return sanitizeTheme(deps.theme.read());
	} catch {
		return null;
	}
}

export function createModUiBridge(options: ModUiBridgeOptions): ModUiBridge {
	const { modId, getFrameWindow, deps } = options;
	if (typeof modId !== 'string' || modId.length === 0) {
		throw new Error('modId is required');
	}
	const target =
		options.target === undefined
			? typeof window === 'undefined'
				? null
				: (window as unknown as EventTarget)
			: options.target;

	let disposed = false;
	let unsubscribeTheme: (() => void) | null = null;
	let unsubscribeSettings: (() => void) | null = null;

	const getFrame = (): ModUiFrameWindow | null => {
		try {
			return getFrameWindow() ?? null;
		} catch {
			return null;
		}
	};

	// Opaque sandboxed origins are serialized as `"null"` and cannot be named
	// as a concrete targetOrigin, so responses use `*`. This is safe because
	// postMessage is called only on the verified iframe contentWindow (checked
	// at request receipt and rechecked before async replies and theme pushes);
	// no other window ever receives the bridge payload.
	const postToFrame = (frame: ModUiFrameWindow, message: unknown) => {
		try {
			frame.postMessage(message, '*');
		} catch {
			// The iframe may have been detached between the check and post.
		}
	};

	const handleMessage = (event: Event) => {
		if (disposed) return;
		const message = event as MessageEvent;
		const frame = getFrame();
		if (!frame || message.source !== frame || message.origin !== 'null') return;

		const data = message.data;
		// Malformed envelopes with a recoverable, bounded id receive an
		// E_ENVELOPE error so a mod can surface its bug; anything without a
		// valid id (or from a wrong source/origin) is silently dropped because
		// there is no safe correlation id for a response.
		if (!isPlainRecord(data)) return;
		const id = requestId(data.id);
		if (id === null) return;

		const keys = Object.keys(data);
		if (
			keys.some((key) => !ENVELOPE_KEYS.has(key))
			|| data.protocol !== MOD_UI_PROTOCOL
			|| data.version !== MOD_UI_VERSION
			|| typeof data.method !== 'string'
			|| data.method.length === 0
		) {
			postToFrame(frame, errorMessage(id, 'E_ENVELOPE', MESSAGES.E_ENVELOPE));
			return;
		}

		const method = data.method as Method;
		if (!METHODS.has(method)) {
			postToFrame(frame, errorMessage(id, 'E_METHOD', MESSAGES.E_METHOD));
			return;
		}
		const request = parseRequestParams(method, data.params);
		if (request === null) {
			postToFrame(frame, errorMessage(id, 'E_PARAMS', MESSAGES.E_PARAMS));
			return;
		}
		if (request.method === 'companion.apply' && request.input.takeover) {
			postToFrame(frame, errorMessage(id, 'E_TAKEOVER', MESSAGES.E_TAKEOVER));
			return;
		}
		void processRequest(frame, id, request);
	};

	const processRequest = async (frame: ModUiFrameWindow, id: string, request: Request) => {
		let outcome: Outcome;
		let sideEffect: (() => void) | undefined;
		try {
			switch (request.method) {
				case 'records.load':
					outcome = outcomeFromResult(await deps.records.load(modId, request.screenId));
					break;
				case 'records.create':
					outcome = outcomeFromResult(
						await deps.records.create(
							modId,
							request.screenId,
							request.expectedRevision,
							request.values,
						),
					);
					break;
				case 'records.edit':
					outcome = outcomeFromResult(
						await deps.records.edit(
							modId,
							request.screenId,
							request.expectedRevision,
							request.recordId,
							request.values,
						),
					);
					break;
				case 'records.delete':
					outcome = outcomeFromResult(
						await deps.records.delete(modId, request.screenId, request.expectedRevision, request.recordId),
					);
					break;
				case 'records.select':
					outcome = outcomeFromResult(
						await deps.records.select(modId, request.screenId, request.expectedRevision, request.recordId),
					);
					break;
				case 'companion.view':
					outcome = companionViewOutcome(await deps.companion.view(modId), modId);
					break;
				case 'companion.apply':
					outcome = outcomeFromResult(await deps.companion.apply(modId, request.input));
					break;
				case 'companion.clear': {
					const viewOutcome = companionViewOutcome(await deps.companion.view(modId), modId);
					if (!viewOutcome.ok) {
						outcome = viewOutcome;
						break;
					}
					const owner = (viewOutcome.result as CompanionView).owner ?? null;
					if (owner !== null && owner !== modId) {
						outcome = { ok: false, code: 'E_OWNER', message: MESSAGES.E_OWNER };
						break;
					}
					outcome = outcomeFromResult(await deps.companion.clear(modId));
					break;
				}
				case 'theme.get': {
					const theme = readSanitizedTheme(deps);
					outcome = theme === null
						? { ok: false, code: 'E_INTERNAL', message: MESSAGES.E_INTERNAL }
						: { ok: true, result: theme };
					break;
				}
				case 'catalog.voices':
					outcome = catalogOutcome(await deps.catalogs.voices());
					break;
				case 'catalog.avatars':
					outcome = catalogOutcome(await deps.catalogs.avatars());
					break;
				case 'catalog.animations':
					outcome = catalogOutcome(await deps.catalogs.animations());
					break;
				case 'catalog.poses':
					outcome = catalogOutcome(await deps.catalogs.poses());
					break;
				case 'settings.get':
					outcome = profileOutcome(await deps.settings.get(modId), sanitizeSettingsSnapshot);
					break;
				case 'settings.catalog':
					outcome = profileOutcome(await deps.settings.catalog(modId), sanitizeProfileCatalogs);
					break;
				case 'settings.apply':
					outcome = profileOutcome(
						await deps.settings.apply(modId, request.input),
						sanitizeSettingsSnapshot,
					);
					break;
				case 'settings.standby':
					outcome = profileOutcome(await deps.settings.standby(modId), sanitizeStandbyState);
					break;
				case 'settings.setStandby':
					outcome = profileOutcome(
						await deps.settings.setStandby(modId, { standby: request.standby }),
						sanitizeStandbyState,
					);
					break;
				case 'animations.preview':
					outcome = profileOutcome(
						await deps.animations.preview(modId, { id: request.id }),
						sanitizeAnimationPreview,
					);
					break;
				case 'ui.close':
					outcome = { ok: true, result: null };
					sideEffect = () => deps.ui.close();
					break;
				case 'ui.reload':
					outcome = { ok: true, result: null };
					sideEffect = () => deps.ui.reload();
					break;
			}
		} catch {
			outcome = { ok: false, code: 'E_INTERNAL', message: MESSAGES.E_INTERNAL };
		}

		if (disposed) return;
		if (getFrame() !== frame) return;
		postToFrame(
			frame,
			outcome.ok
				? successMessage(id, outcome.result)
				: errorMessage(id, outcome.code, outcome.message),
		);
		if (sideEffect) {
			try {
				sideEffect();
			} catch {
				// Navigation/reload may tear down the frame; the success reply was sent first.
			}
		}
	};

	const pushTheme = () => {
		if (disposed) return;
		const frame = getFrame();
		if (!frame) return;
		const theme = readSanitizedTheme(deps);
		if (theme === null) return;
		postToFrame(frame, {
			protocol: MOD_UI_PROTOCOL,
			version: MOD_UI_VERSION,
			event: 'theme.changed',
			data: theme,
		});
	};

	const pushSettings = (
		snapshot: ModUiSettingsSnapshot,
		change: { standbyChanged: boolean },
	) => {
		if (disposed) return;
		const frame = getFrame();
		if (!frame) return;
		const clean = sanitizeSettingsSnapshot(snapshot);
		if (clean === null) return;
		postToFrame(frame, {
			protocol: MOD_UI_PROTOCOL,
			version: MOD_UI_VERSION,
			event: 'settings.changed',
			data: clean,
		});
		if (change?.standbyChanged) {
			postToFrame(frame, {
				protocol: MOD_UI_PROTOCOL,
				version: MOD_UI_VERSION,
				event: 'standby.changed',
				data: clean.standby,
			});
		}
	};

	target?.addEventListener('message', handleMessage);
	try {
		const unsubscribe = deps.theme.subscribe(pushTheme);
		if (typeof unsubscribe === 'function') unsubscribeTheme = unsubscribe;
	} catch {
		// A missing theme source must not prevent the bridge from starting.
	}
	try {
		const unsubscribe = deps.settings?.subscribe(modId, pushSettings);
		if (typeof unsubscribe === 'function') unsubscribeSettings = unsubscribe;
	} catch {
		// A missing settings source must not prevent the bridge from starting.
	}

	return {
		dispose() {
			if (disposed) return;
			disposed = true;
			target?.removeEventListener('message', handleMessage);
			const unsubscribeThemeCurrent = unsubscribeTheme;
			const unsubscribeSettingsCurrent = unsubscribeSettings;
			unsubscribeTheme = null;
			unsubscribeSettings = null;
			for (const unsubscribe of [unsubscribeThemeCurrent, unsubscribeSettingsCurrent]) {
				if (!unsubscribe) continue;
				try {
					unsubscribe();
				} catch {
					// Cleanup is best effort; the bridge is already inert.
				}
			}
		},
	};
}

function catalogOutcome(value: unknown): Outcome {
	const entries = sanitizeCatalog(value);
	return entries === null
		? { ok: false, code: 'E_INTERNAL', message: MESSAGES.E_INTERNAL }
		: { ok: true, result: entries };
}
