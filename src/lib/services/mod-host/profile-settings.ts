import type { ModUiStandbyState } from './profile-standby.ts';

export const PROFILE_MAX_IDLE_POOL = 64;
export const PROFILE_MAX_EMOTES = 64;
export const PROFILE_MAX_NAME_LENGTH = 255;
export const PROFILE_MAX_TEXT_LENGTH = 8192;
export const PROFILE_MAX_ID_LENGTH = 2048;
// Built-in VRM meta thumbnails (Tsuki, Yuki, Momo) are 2048×2048 PNGs.
// imageToDataUrl / embeddedThumbnailToDataUrl emit canvas.toDataURL('image/png').
// Those data URLs are 2.72–2.99M characters; a weak zlib re-encode of Tsuki is ~3.77M.
// 8_000_000 accepts that canvas output and still rejects unbounded payloads.
export const PROFILE_MAX_PREVIEW_URL_LENGTH = 8_000_000;
export const PROFILE_MAX_ENTRY_ID_LENGTH = 512;
export const PROFILE_MAX_MODELS = 512;

export type ModUiAnimationKind = 'emote' | 'idle' | 'custom';

export interface ModUiAvatar {
	id: string;
	name: string;
	isCustom: boolean;
	previewUrl: string | null;
}

export interface ModUiTtsModel {
	id: string;
	label: string;
}

export interface ModUiTtsProvider {
	id: string;
	label: string;
	configured: boolean;
	models: ModUiTtsModel[];
	defaultModel: string;
}

export interface ModUiAnimationOption {
	id: string;
	name: string;
	kind: ModUiAnimationKind;
	isCustom: boolean;
	description: string;
	enabled: boolean;
}

export interface ModUiAnimationCatalog {
	idleCandidates: ModUiAnimationOption[];
	thinkingOptions: ModUiAnimationOption[];
	emotes: ModUiAnimationOption[];
}

export interface ModUiProfileCatalogs {
	avatars: ModUiAvatar[];
	ttsProviders: ModUiTtsProvider[];
	animations: ModUiAnimationCatalog;
}

export interface ModUiProfileTtsSettings {
	providerId: string;
	model: string;
	voiceId: string;
}

export interface ModUiProfileAnimationsSettings {
	idlePool: string[];
	thinkingId: string | null;
	enabledEmotes: string[];
}

export interface ModUiProfileSettings {
	companionName: string;
	personality: string;
	systemPrompt: string;
	avatarId: string;
	tts: ModUiProfileTtsSettings;
	animations: ModUiProfileAnimationsSettings;
}

export interface ModUiCurrentSettings extends ModUiProfileSettings {
	defaultSystemPrompt: string;
}

export interface ModUiSettingsSnapshot {
	currentSettings: ModUiCurrentSettings;
	standby: ModUiStandbyState;
}

export type ModUiProfileResult<T> =
	| { status: 'ok'; value: T }
	| { status: 'invalid'; message: string }
	| { status: 'forbidden' }
	| { status: 'unavailable' };

export interface AvatarCatalogSource {
	id: string;
	name: string;
	isDefault?: boolean;
	isCustom?: boolean;
	previewUrl?: string | null;
}

export interface TtsProviderCatalogSource {
	id: string;
	name: string;
	models?: readonly { id: string; name?: string }[];
}

export interface TtsProviderCatalogOptions {
	isConfigured(id: string): boolean;
	cachedModels?(id: string): readonly { id: string; name?: string }[] | null;
}

export interface AnimationCatalogSource {
	id: string;
	name: string;
	kind: string;
	description?: string;
	llmEnabled?: boolean;
}

export interface CurrentSettingsSource {
	companionName: string;
	personality: string;
	systemPrompt: string;
	defaultSystemPrompt: string;
	avatarId: string;
	tts: { providerId: string; model?: string; voiceId?: string };
	animations: { idlePool: readonly string[]; thinkingId?: string | null; enabledEmotes: readonly string[] };
}

export interface ProfileCatalogIndex {
	avatarIds: readonly string[];
	ttsProviderIds: readonly string[];
	idleIds: readonly string[];
	thinkingIds: readonly string[];
	emoteIds: readonly string[];
}

export type ModUiProfileValidation =
	| { ok: true; value: ModUiProfileSettings }
	| { ok: false; message: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

const CONTROL_EXCEPT_TEXT_WHITESPACE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/;

function isText(value: string): boolean {
	return !CONTROL_EXCEPT_TEXT_WHITESPACE.test(value);
}

function isPlainId(value: string): boolean {
	return value.length > 0 && value.length <= PROFILE_MAX_ENTRY_ID_LENGTH && !/[\u0000-\u001F\u007F-\u009F]/.test(value);
}

// Metadata strings in the TTS catalog and the current TTS snapshot are shown
// to the sandboxed mod screen. Any URL credentials, local/blob schemes or
// obvious token/secret shapes must never cross that boundary.
const SENSITIVE_TTS_PATTERNS: readonly RegExp[] = [
	/[a-z][a-z0-9+.-]*:\/\/[^\s/@]+@/i,
	/\b(?:file|blob):/i,
	/\b(?:authorization|proxy-authorization|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|bearer|password|passwd|secret)\b/i,
	/\b(?:sk|pk|rk|ghp|gho|ghs|ghu|github_pat|xox[baprs])[-_][A-Za-z0-9_-]{4,}\b/i,
	/\b(?:AIza|AKIA)[A-Za-z0-9._-]{8,}\b/,
	/(?:^|[?&;\s])(?:api[_-]?key|access[_-]?token|auth[_-]?token|token|secret|password|passwd|authorization)\s*[:=]/i,
];

function isSensitiveTtsMetadata(value: string): boolean {
	return SENSITIVE_TTS_PATTERNS.some((pattern) => pattern.test(value));
}

function isSafeTtsId(value: unknown): value is string {
	return typeof value === 'string' && isPlainId(value) && !isSensitiveTtsMetadata(value);
}

function isSafeTtsLabel(value: unknown): value is string {
	return (
		typeof value === 'string'
		&& value.length > 0
		&& value.length <= PROFILE_MAX_ENTRY_ID_LENGTH
		&& !/[\u0000-\u001F\u007F-\u009F]/.test(value)
		&& !isSensitiveTtsMetadata(value)
	);
}

function sanitizeTtsSnapshotValue(value: unknown): string {
	if (typeof value !== 'string') return '';
	if (value.length > PROFILE_MAX_ID_LENGTH) return '';
	if (/[\u0000-\u001F\u007F-\u009F]/.test(value)) return '';
	if (isSensitiveTtsMetadata(value)) return '';
	return value;
}

export function sanitizePreviewUrl(value: unknown): string | null {
	if (typeof value !== 'string' || value.length === 0 || value.length > PROFILE_MAX_PREVIEW_URL_LENGTH) {
		return null;
	}
	if (/[\u0000-\u001F\u007F]/.test(value)) return null;
	if (value.startsWith('data:')) {
		return /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/i.test(value)
			? value
			: null;
	}
	if (value.startsWith('/')) {
		if (value.startsWith('//') || value.includes('\\')) return null;
		if (/(^|\/)\.\.(\/|$)/.test(value)) return null;
		if (!/^\/[A-Za-z0-9._~/-]+$/.test(value)) return null;
		return value;
	}
	return null;
}

export function shapeAvatarCatalog(models: readonly AvatarCatalogSource[]): ModUiAvatar[] {
	const avatars: ModUiAvatar[] = [];
	for (const model of models) {
		if (!isRecord(model)) continue;
		const { id, name } = model;
		if (typeof id !== 'string' || !isPlainId(id)) continue;
		if (typeof name !== 'string' || name.length === 0 || name.length > PROFILE_MAX_ENTRY_ID_LENGTH) continue;
		const isCustom =
			typeof model.isCustom === 'boolean' ? model.isCustom : model.isDefault !== true;
		avatars.push({
			id,
			name,
			isCustom,
			previewUrl: sanitizePreviewUrl(model.previewUrl),
		});
	}
	return avatars;
}

export function shapeTtsProviderCatalog(
	providers: readonly TtsProviderCatalogSource[],
	options: TtsProviderCatalogOptions
): ModUiTtsProvider[] {
	const result: ModUiTtsProvider[] = [];
	for (const provider of providers) {
		if (!isRecord(provider)) continue;
		const { id, name } = provider;
		if (!isSafeTtsId(id)) continue;
		if (!isSafeTtsLabel(name)) continue;
		const models: ModUiTtsModel[] = [];
		const seen = new Set<string>();
		const addModels = (entries: unknown) => {
			if (!Array.isArray(entries)) return;
			for (const entry of entries) {
				if (models.length >= PROFILE_MAX_MODELS) return;
				if (!isRecord(entry)) continue;
				const modelId = entry.id;
				if (!isSafeTtsId(modelId) || seen.has(modelId)) continue;
				const rawLabel = entry.name;
				let label = modelId;
				if (typeof rawLabel === 'string' && rawLabel.length > 0) {
					if (/[\u0000-\u001F\u007F-\u009F]/.test(rawLabel) || isSensitiveTtsMetadata(rawLabel)) continue;
					if (rawLabel.length <= PROFILE_MAX_ENTRY_ID_LENGTH) label = rawLabel;
				}
				seen.add(modelId);
				models.push({ id: modelId, label });
			}
		};
		addModels(provider.models);
		try {
			addModels(options.cachedModels?.(id));
		} catch {
			// Cached model metadata is best effort and never exposes provider config.
		}
		result.push({
			id,
			label: name,
			configured: options.isConfigured(id) === true,
			models,
			defaultModel: models[0]?.id ?? '',
		});
	}
	return result;
}

function toAnimationOption(entry: AnimationCatalogSource): ModUiAnimationOption {
	return {
		id: entry.id,
		name: entry.name,
		kind: entry.kind as ModUiAnimationKind,
		isCustom: entry.kind === 'custom',
		description: typeof entry.description === 'string' ? entry.description : '',
		enabled: entry.llmEnabled === true,
	};
}

export function shapeAnimationCatalog(entries: readonly AnimationCatalogSource[]): ModUiAnimationCatalog {
	const options: ModUiAnimationOption[] = [];
	for (const entry of entries) {
		if (!isRecord(entry)) continue;
		const { id, name, kind } = entry;
		if (typeof id !== 'string' || !isPlainId(id)) continue;
		if (typeof name !== 'string' || name.length === 0 || name.length > PROFILE_MAX_ENTRY_ID_LENGTH) continue;
		if (kind !== 'emote' && kind !== 'idle' && kind !== 'custom') continue;
		options.push(
			toAnimationOption({
				id,
				name,
				kind,
				description: typeof entry.description === 'string' ? entry.description : '',
				llmEnabled: entry.llmEnabled === true,
			})
		);
	}
	return {
		idleCandidates: options
			.filter((entry) => entry.kind !== 'emote')
			.map((entry) => ({ ...entry })),
		thinkingOptions: options.map((entry) => ({ ...entry })),
		emotes: options
			.filter((entry) => entry.kind === 'emote' || entry.kind === 'custom')
			.map((entry) => ({ ...entry })),
	};
}

export function shapeCurrentSettings(source: CurrentSettingsSource): ModUiCurrentSettings {
	const tts = isRecord(source.tts) ? source.tts : { providerId: '' };
	const animations = isRecord(source.animations) ? source.animations : { idlePool: [], enabledEmotes: [] };
	const idlePool = Array.isArray(animations.idlePool)
		? animations.idlePool.filter((id): id is string => typeof id === 'string')
		: [];
	const enabledEmotes = Array.isArray(animations.enabledEmotes)
		? animations.enabledEmotes.filter((id): id is string => typeof id === 'string')
		: [];
	return {
		companionName: typeof source.companionName === 'string' ? source.companionName : '',
		personality: typeof source.personality === 'string' ? source.personality : '',
		systemPrompt: typeof source.systemPrompt === 'string' ? source.systemPrompt : '',
		defaultSystemPrompt: typeof source.defaultSystemPrompt === 'string' ? source.defaultSystemPrompt : '',
		avatarId: typeof source.avatarId === 'string' ? source.avatarId : '',
		tts: {
			providerId: sanitizeTtsSnapshotValue(tts.providerId),
			model: sanitizeTtsSnapshotValue(tts.model),
			voiceId: sanitizeTtsSnapshotValue(tts.voiceId),
		},
		animations: {
			idlePool,
			thinkingId: typeof animations.thinkingId === 'string' ? animations.thinkingId : null,
			enabledEmotes,
		},
	};
}

export function profileCatalogIndex(catalogs: ModUiProfileCatalogs): ProfileCatalogIndex {
	const unique = (ids: readonly string[]) => [...new Set(ids)];
	return {
		avatarIds: unique(catalogs.avatars.map((entry) => entry.id)),
		ttsProviderIds: unique(catalogs.ttsProviders.map((entry) => entry.id)),
		idleIds: unique(catalogs.animations.idleCandidates.map((entry) => entry.id)),
		thinkingIds: unique(catalogs.animations.thinkingOptions.map((entry) => entry.id)),
		emoteIds: unique(catalogs.animations.emotes.map((entry) => entry.id)),
	};
}

export function profileTtsIsTextOnly(tts: ModUiProfileTtsSettings): boolean {
	return tts.providerId.trim() === '' || tts.voiceId.trim() === '';
}

export function modHasCompanionProfileCapability(capabilities: readonly unknown[] | null | undefined): boolean {
	return (
		Array.isArray(capabilities)
		&& capabilities.every((capability) => typeof capability === 'string')
		&& capabilities.includes('companion.profile')
	);
}

const PROFILE_KEYS = ['companionName', 'personality', 'systemPrompt', 'avatarId', 'tts', 'animations'] as const;
const TTS_KEYS = ['providerId', 'model', 'voiceId'] as const;
const ANIMATION_KEYS = ['idlePool', 'thinkingId', 'enabledEmotes'] as const;

function invalid(message: string): ModUiProfileValidation {
	return { ok: false, message };
}

function validateIdString(
	value: unknown,
	label: string,
	context?: { id: boolean }
): { ok: true; value: string } | { ok: false; message: string } {
	if (typeof value !== 'string') return { ok: false, message: `${label} must be a string` };
	const trimmed = value.trim();
	const maxLength = context?.id ? PROFILE_MAX_ID_LENGTH : PROFILE_MAX_ENTRY_ID_LENGTH;
	if (trimmed.length > maxLength) return { ok: false, message: `${label} is too long` };
	if (/[\u0000-\u001F\u007F-\u009F]/.test(trimmed)) return { ok: false, message: `${label} is invalid` };
	return { ok: true, value: trimmed };
}

export function validateProfileSettings(input: unknown, catalog: ProfileCatalogIndex): ModUiProfileValidation {
	if (!isRecord(input)) return invalid('Profile settings must be an object');
	for (const key of Object.keys(input)) {
		if (!(PROFILE_KEYS as readonly string[]).includes(key)) {
			return invalid(`Unknown profile field: ${key}`);
		}
	}
	for (const key of PROFILE_KEYS) {
		if (!Object.hasOwn(input, key)) return invalid(`Missing profile field: ${key}`);
	}

	const companionNameRaw = input.companionName;
	if (typeof companionNameRaw !== 'string') return invalid('Companion name must be a string');
	const companionName = companionNameRaw.trim();
	if (companionName.length === 0) return invalid('Companion name is required');
	if (companionName.length > PROFILE_MAX_NAME_LENGTH) return invalid('Companion name is too long');
	if (!isText(companionName)) return invalid('Companion name contains invalid characters');

	const personalityRaw = input.personality;
	if (typeof personalityRaw !== 'string') return invalid('Personality must be a string');
	if (personalityRaw.length > PROFILE_MAX_TEXT_LENGTH) return invalid('Personality is too long');
	if (!isText(personalityRaw)) return invalid('Personality contains invalid characters');

	const systemPromptRaw = input.systemPrompt;
	if (typeof systemPromptRaw !== 'string') return invalid('System prompt must be a string');
	if (systemPromptRaw.length > PROFILE_MAX_TEXT_LENGTH) return invalid('System prompt is too long');
	if (!isText(systemPromptRaw)) return invalid('System prompt contains invalid characters');

	const avatarIdRaw = input.avatarId;
	if (typeof avatarIdRaw !== 'string') return invalid('Avatar id must be a string');
	const avatarId = avatarIdRaw.trim();
	if (avatarId.length === 0) return invalid('Avatar id is required');
	if (avatarId.length > PROFILE_MAX_ID_LENGTH) return invalid('Avatar id is too long');
	if (/[\u0000-\u001F\u007F-\u009F]/.test(avatarId)) return invalid('Avatar id is invalid');
	const avatarIds = new Set(catalog.avatarIds);
	if (!avatarIds.has(avatarId)) return invalid(`Unknown avatar id: ${avatarId}`);

	const ttsRaw = input.tts;
	if (!isRecord(ttsRaw)) return invalid('TTS settings must be an object');
	for (const key of Object.keys(ttsRaw)) {
		if (!(TTS_KEYS as readonly string[]).includes(key)) return invalid(`Unknown TTS field: ${key}`);
	}
	for (const key of TTS_KEYS) {
		if (!Object.hasOwn(ttsRaw, key)) return invalid(`Missing TTS field: ${key}`);
	}
	const providerParsed = validateIdString(ttsRaw.providerId, 'TTS provider id', { id: true });
	if (!providerParsed.ok) return invalid(providerParsed.message);
	const providerRaw = providerParsed.value;
	const providerIdLower = providerRaw.toLowerCase();
	let providerId = providerRaw;
	if (providerRaw === '' || providerIdLower === 'none') providerId = '';
	else if (!catalog.ttsProviderIds.includes(providerId)) {
		return invalid(`Unknown TTS provider id: ${providerRaw}`);
	}
	const modelParsed = validateIdString(ttsRaw.model, 'TTS model', { id: true });
	if (!modelParsed.ok) return invalid(modelParsed.message);
	const voiceParsed = validateIdString(ttsRaw.voiceId, 'TTS voice id', { id: true });
	if (!voiceParsed.ok) return invalid(voiceParsed.message);
	let model = modelParsed.value;
	let voiceId = voiceParsed.value;
	if (providerId === '') {
		model = '';
		voiceId = '';
	}

	const animationsRaw = input.animations;
	if (!isRecord(animationsRaw)) return invalid('Animations settings must be an object');
	for (const key of Object.keys(animationsRaw)) {
		if (!(ANIMATION_KEYS as readonly string[]).includes(key)) {
			return invalid(`Unknown animation field: ${key}`);
		}
	}
	for (const key of ANIMATION_KEYS) {
		if (!Object.hasOwn(animationsRaw, key)) return invalid(`Missing animation field: ${key}`);
	}

	const idleRaw = animationsRaw.idlePool;
	if (!Array.isArray(idleRaw)) return invalid('idlePool must be a list');
	if (idleRaw.length > PROFILE_MAX_IDLE_POOL) return invalid('idlePool supports at most 64 items');
	const idleIds = new Set(catalog.idleIds);
	const idlePool: string[] = [];
	const seenIdle = new Set<string>();
	for (const item of idleRaw) {
		if (typeof item !== 'string') return invalid('idlePool entries must be strings');
		const id = item.trim();
		if (id.length === 0) return invalid('idlePool entries must not be empty');
		if (id.length > PROFILE_MAX_ID_LENGTH) return invalid('Animation id is too long');
		if (/[\u0000-\u001F\u007F-\u009F]/.test(id)) return invalid(`Invalid animation id: ${id}`);
		if (seenIdle.has(id)) return invalid(`Duplicate animation id: ${id}`);
		seenIdle.add(id);
		if (!idleIds.has(id)) return invalid(`Unknown animation id: ${id}`);
		idlePool.push(id);
	}

	const thinkingRaw = animationsRaw.thinkingId;
	let thinkingId: string | null;
	if (thinkingRaw === null) {
		thinkingId = null;
	} else if (typeof thinkingRaw === 'string') {
		const trimmed = thinkingRaw.trim();
		if (/[\u0000-\u001F\u007F-\u009F]/.test(trimmed)) return invalid('Thinking animation id is invalid');
		if (trimmed === '' || trimmed.toLowerCase() === 'none') {
			thinkingId = null;
		} else {
			if (trimmed.length > PROFILE_MAX_ID_LENGTH) return invalid('Thinking animation id is too long');
			if (!catalog.thinkingIds.includes(trimmed)) return invalid(`Unknown animation id: ${trimmed}`);
			thinkingId = trimmed;
		}
	} else {
		return invalid('Thinking animation id must be a string or null');
	}

	const emotesRaw = animationsRaw.enabledEmotes;
	if (!Array.isArray(emotesRaw)) return invalid('enabledEmotes must be a list');
	if (emotesRaw.length > PROFILE_MAX_EMOTES) return invalid('enabledEmotes supports at most 64 items');
	const emoteIds = new Set(catalog.emoteIds);
	const enabledEmotes: string[] = [];
	const seenEmotes = new Set<string>();
	for (const item of emotesRaw) {
		if (typeof item !== 'string') return invalid('enabledEmotes entries must be strings');
		const id = item.trim();
		if (id.length === 0) return invalid('enabledEmotes entries must not be empty');
		if (id.length > PROFILE_MAX_ID_LENGTH) return invalid('Animation id is too long');
		if (/[\u0000-\u001F\u007F-\u009F]/.test(id)) return invalid(`Invalid animation id: ${id}`);
		if (seenEmotes.has(id)) return invalid(`Duplicate animation id: ${id}`);
		seenEmotes.add(id);
		if (!emoteIds.has(id)) return invalid(`Unknown animation id: ${id}`);
		enabledEmotes.push(id);
	}

	return {
		ok: true,
		value: {
			companionName,
			personality: personalityRaw,
			systemPrompt: systemPromptRaw,
			avatarId,
			tts: { providerId, model, voiceId },
			animations: { idlePool, thinkingId, enabledEmotes },
		},
	};
}

function fnv1a(text: string, seed: number): string {
	let hash = seed >>> 0;
	for (let index = 0; index < text.length; index++) {
		hash ^= text.charCodeAt(index);
		hash = Math.imul(hash, 0x01000193);
	}
	return (hash >>> 0).toString(16).padStart(8, '0');
}

export function profileSettingsFingerprint(settings: ModUiProfileSettings): string {
	const canonical = JSON.stringify({
		companionName: settings.companionName,
		personality: settings.personality,
		systemPrompt: settings.systemPrompt,
		avatarId: settings.avatarId,
		tts: {
			providerId: settings.tts.providerId,
			model: settings.tts.model,
			voiceId: settings.tts.voiceId,
		},
		animations: {
			idlePool: [...settings.animations.idlePool].sort(),
			thinkingId: settings.animations.thinkingId,
			enabledEmotes: [...settings.animations.enabledEmotes].sort(),
		},
	});
	return `${fnv1a(canonical, 0x811c9dc5)}${fnv1a(canonical, 0x9e3779b9)}`;
}

function isAnimationKind(value: unknown): value is ModUiAnimationKind {
	return value === 'emote' || value === 'idle' || value === 'custom';
}

function sanitizeAnimationOption(value: unknown): ModUiAnimationOption | null {
	if (!isRecord(value)) return null;
	const { id, name, kind, isCustom, description, enabled } = value;
	if (typeof id !== 'string' || !isPlainId(id)) return null;
	if (typeof name !== 'string' || name.length === 0 || name.length > PROFILE_MAX_ENTRY_ID_LENGTH) return null;
	if (!isAnimationKind(kind)) return null;
	if (typeof isCustom !== 'boolean' || typeof description !== 'string' || typeof enabled !== 'boolean') return null;
	return {
		id,
		name,
		kind,
		isCustom,
		description: description.slice(0, PROFILE_MAX_ENTRY_ID_LENGTH),
		enabled,
	};
}

export function sanitizeProfileCatalogs(value: unknown): ModUiProfileCatalogs | null {
	if (!isRecord(value)) return null;
	if (!Array.isArray(value.avatars) || !Array.isArray(value.ttsProviders) || !isRecord(value.animations)) {
		return null;
	}
	const avatars: ModUiAvatar[] = [];
	for (const item of value.avatars) {
		if (!isRecord(item)) continue;
		const { id, name, isCustom } = item;
		if (typeof id !== 'string' || !isPlainId(id)) continue;
		if (typeof name !== 'string' || name.length === 0 || name.length > PROFILE_MAX_ENTRY_ID_LENGTH) continue;
		if (typeof isCustom !== 'boolean') continue;
		avatars.push({ id, name, isCustom, previewUrl: sanitizePreviewUrl(item.previewUrl) });
	}
	const ttsProviders: ModUiTtsProvider[] = [];
	for (const item of value.ttsProviders) {
		if (!isRecord(item)) continue;
		const { id, label, configured, models, defaultModel } = item;
		if (!isSafeTtsId(id)) continue;
		if (!isSafeTtsLabel(label)) continue;
		if (typeof configured !== 'boolean' || !Array.isArray(models) || typeof defaultModel !== 'string') continue;
		const cleanModels: ModUiTtsModel[] = [];
		const seen = new Set<string>();
		for (const model of models) {
			if (cleanModels.length >= PROFILE_MAX_MODELS) break;
			if (!isRecord(model)) continue;
			const modelId = model.id;
			if (!isSafeTtsId(modelId) || seen.has(modelId)) continue;
			const rawLabel = model.label;
			let modelLabel = modelId;
			if (typeof rawLabel === 'string' && rawLabel.length > 0) {
				if (/[\u0000-\u001F\u007F-\u009F]/.test(rawLabel) || isSensitiveTtsMetadata(rawLabel)) continue;
				if (rawLabel.length <= PROFILE_MAX_ENTRY_ID_LENGTH) modelLabel = rawLabel;
			}
			seen.add(modelId);
			cleanModels.push({ id: modelId, label: modelLabel });
		}
		const cleanDefaultModel = isSafeTtsId(defaultModel) ? defaultModel : '';
		ttsProviders.push({ id, label, configured, models: cleanModels, defaultModel: cleanDefaultModel });
	}
	const animationsRaw = value.animations;
	const cleanGroup = (entries: unknown): ModUiAnimationOption[] | null => {
		if (!Array.isArray(entries)) return null;
		const options: ModUiAnimationOption[] = [];
		for (const entry of entries) {
			const option = sanitizeAnimationOption(entry);
			if (option) options.push(option);
		}
		return options;
	};
	const idleCandidates = cleanGroup(animationsRaw.idleCandidates);
	const thinkingOptions = cleanGroup(animationsRaw.thinkingOptions);
	const emotes = cleanGroup(animationsRaw.emotes);
	if (idleCandidates === null || thinkingOptions === null || emotes === null) return null;
	return {
		avatars,
		ttsProviders,
		animations: { idleCandidates, thinkingOptions, emotes },
	};
}

export function sanitizeSettingsSnapshot(value: unknown): ModUiSettingsSnapshot | null {
	if (!isRecord(value) || !isRecord(value.currentSettings) || !isRecord(value.standby)) return null;
	const current = value.currentSettings;
	const keys = [
		'companionName',
		'personality',
		'systemPrompt',
		'defaultSystemPrompt',
		'avatarId',
	] as const;
	for (const key of keys) {
		if (typeof current[key] !== 'string') return null;
	}
	if (!isRecord(current.tts) || !isRecord(current.animations)) return null;
	const { providerId, model, voiceId } = current.tts;
	if (typeof providerId !== 'string' || typeof model !== 'string' || typeof voiceId !== 'string') return null;
	const { idlePool, thinkingId, enabledEmotes } = current.animations;
	if (!Array.isArray(idlePool) || !Array.isArray(enabledEmotes)) return null;
	if (!idlePool.every((id) => typeof id === 'string')) return null;
	if (!enabledEmotes.every((id) => typeof id === 'string')) return null;
	if (thinkingId !== null && typeof thinkingId !== 'string') return null;
	const standbyRaw = value.standby;
	if (
		typeof standbyRaw.active !== 'boolean'
		|| typeof standbyRaw.standby !== 'boolean'
		|| typeof standbyRaw.manualOverride !== 'boolean'
		|| typeof standbyRaw.revision !== 'number'
		|| !Number.isSafeInteger(standbyRaw.revision)
		|| standbyRaw.revision < 0
		|| typeof standbyRaw.updatedAt !== 'number'
		|| !Number.isFinite(standbyRaw.updatedAt)
		|| standbyRaw.updatedAt < 0
	) return null;
	return {
		currentSettings: {
			companionName: current.companionName as string,
			personality: current.personality as string,
			systemPrompt: current.systemPrompt as string,
			defaultSystemPrompt: current.defaultSystemPrompt as string,
			avatarId: current.avatarId as string,
			tts: {
				providerId: sanitizeTtsSnapshotValue(providerId),
				model: sanitizeTtsSnapshotValue(model),
				voiceId: sanitizeTtsSnapshotValue(voiceId),
			},
			animations: {
				idlePool: [...idlePool] as string[],
				thinkingId: thinkingId as string | null,
				enabledEmotes: [...enabledEmotes] as string[],
			},
		},
		standby: {
			active: standbyRaw.active,
			standby: standbyRaw.standby,
			manualOverride: standbyRaw.manualOverride,
			revision: standbyRaw.revision,
			updatedAt: standbyRaw.updatedAt,
		},
	};
}
