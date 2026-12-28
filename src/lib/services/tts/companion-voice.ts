// Per-turn companion voice resolution. Validates a projected voice id against
// the active provider's catalog without switching providers or writing settings.
// Catalog data is limited to fixed ids, labels and availability.
import { getTTSProvider } from '../providers/registry.ts';
import { getTTSBaseUrl } from '../providers/local-endpoints.ts';
import { listClones } from './omnivoice-client.ts';
import { buildTTSOptions } from './tts-options.ts';
import type { TTSOptions } from './index.ts';
import type { ProviderConfig, TTSProvider } from '$lib/types';
import type { CompanionRoles } from '../mod-host/types.ts';
import type { CompanionTurnSnapshot } from '../chat/companion-turn-snapshot.ts';

export type CompanionVoiceWarning = 'E_VOICE_UNAVAILABLE';
export type CompanionVoiceStatus = 'base' | 'text-only' | 'resolved';

export interface VoiceCatalogEntry {
	readonly id: string;
	readonly label: string;
	readonly available: boolean;
}

export type DynamicVoiceCatalog =
	| { readonly ready: true; readonly entries: readonly VoiceCatalogEntry[] }
	| { readonly ready: false };

export interface CompanionVoicePlan {
	readonly status: CompanionVoiceStatus;
	readonly options: TTSOptions | null;
	readonly warning: CompanionVoiceWarning | null;
}

type CompanionVoiceInput = Pick<CompanionTurnSnapshot, 'roles' | 'speech'>;
type LoadDynamicVoiceCatalog = (providerId: string, config: ProviderConfig) => Promise<DynamicVoiceCatalog>;

export const DYNAMIC_VOICE_TIMEOUT_MS = 3000;

/** Static voices declared by the active provider, reduced to id/label/availability. */
export function voiceCatalogForProvider(providerId: string): VoiceCatalogEntry[] {
	const provider = getTTSProvider(providerId);
	return (provider?.voices ?? []).map((voice) => ({ id: voice.id, label: voice.name, available: true }));
}

/** Read-only dynamic/custom voices for the active provider, limited to id/label/availability. */
export async function loadDynamicVoiceCatalog(
	providerId: string,
	config: ProviderConfig
): Promise<DynamicVoiceCatalog> {
	if (providerId !== 'omnivoice') return { ready: true, entries: [] };
	try {
		const clones = await listClones({
			baseUrl: getTTSBaseUrl(providerId, config.baseUrl),
			apiKey: config.apiKey
		});
		if (clones === null) return { ready: false };
		return {
			ready: true,
			entries: clones.map((clone) => ({ id: clone.id, label: clone.name, available: true }))
		};
	} catch {
		return { ready: false };
	}
}

type VoiceRoleState =
	| { readonly kind: 'absent' }
	| { readonly kind: 'blank' }
	| { readonly kind: 'id'; readonly id: string };

function voiceIdFromRoles(roles: Readonly<CompanionRoles> | null | undefined): VoiceRoleState {
	if (roles == null || !('voice' in roles)) return { kind: 'absent' };
	const value = roles.voice;
	if (typeof value !== 'string' || !value.trim()) return { kind: 'blank' };
	return { kind: 'id', id: value };
}

function unavailable(): CompanionVoicePlan {
	return { status: 'text-only', options: null, warning: 'E_VOICE_UNAVAILABLE' };
}

function providerConfigured(meta: ReturnType<typeof getTTSProvider>, config: ProviderConfig): boolean {
	if (!meta) return false;
	return !meta.requiresApiKey || Boolean(config.apiKey?.trim());
}

function buildOptions(
	snapshot: CompanionVoiceInput,
	provider: TTSProvider,
	meta: ReturnType<typeof getTTSProvider>,
	voiceId?: string
): TTSOptions {
	const options = buildTTSOptions(snapshot.speech.settings, provider, snapshot.speech.config, meta);
	if (voiceId === undefined) return options;
	// A projected voice owns the whole turn: neutralize the global alternative
	// voice so no segment can route to an unvalidated alt id or alt settings.
	const resolved: TTSOptions = {
		...options,
		voiceId,
		enableAltLanguage: false,
		altLanguage: undefined,
		altVoiceId: undefined,
		altSpeed: undefined
	};
	if (provider !== 'omnivoice') return resolved;
	return {
		...resolved,
		altInstructions: undefined,
		altNumStep: undefined,
		altPositionTemperature: undefined,
		altClassTemperature: undefined
	};
}

/**
 * Resolve the optional voice role from a captured turn snapshot:
 * absent -> base behavior; blank -> explicit text-only; non-blank -> validate
 * against the active provider's static and dynamic catalogs before TTS.
 */
export function resolveCompanionVoice(
	snapshot: CompanionVoiceInput,
	dynamic?: DynamicVoiceCatalog | null
): CompanionVoicePlan {
	const role = voiceIdFromRoles(snapshot.roles);
	const provider = snapshot.speech.settings.activeProvider;
	const meta = getTTSProvider(provider);
	if (role.kind === 'absent') {
		return { status: 'base', options: buildOptions(snapshot, provider as TTSProvider, meta), warning: null };
	}
	if (role.kind === 'blank') return { status: 'text-only', options: null, warning: null };
	if (!snapshot.speech.enabled || !providerConfigured(meta, snapshot.speech.config)) return unavailable();
	const typedProvider = meta!.id as TTSProvider;
	const staticVoice = voiceCatalogForProvider(meta!.id).find((entry) => entry.id === role.id);
	if (staticVoice) {
		return { status: 'resolved', options: buildOptions(snapshot, typedProvider, meta, staticVoice.id), warning: null };
	}
	if (!dynamic?.ready) return unavailable();
	const dynamicVoice = dynamic.entries.find((entry) => entry.id === role.id);
	if (!dynamicVoice?.available) return unavailable();
	return { status: 'resolved', options: buildOptions(snapshot, typedProvider, meta, dynamicVoice.id), warning: null };
}

function needsDynamicLookup(snapshot: CompanionVoiceInput): boolean {
	const role = voiceIdFromRoles(snapshot.roles);
	if (role.kind !== 'id' || !snapshot.speech.enabled) return false;
	const meta = getTTSProvider(snapshot.speech.settings.activeProvider);
	if (!providerConfigured(meta, snapshot.speech.config)) return false;
	return !voiceCatalogForProvider(meta!.id).some((entry) => entry.id === role.id);
}

function boundedDynamicLookup(
	loadDynamic: LoadDynamicVoiceCatalog,
	providerId: string,
	config: ProviderConfig,
	timeoutMs: number
): Promise<DynamicVoiceCatalog> {
	return new Promise((resolve) => {
		let settled = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const finish = (catalog: DynamicVoiceCatalog) => {
			if (settled) return;
			settled = true;
			if (timer !== undefined) clearTimeout(timer);
			resolve(catalog);
		};
		timer = setTimeout(() => finish({ ready: false }), timeoutMs);
		try {
			void loadDynamic(providerId, config).then(
				(catalog) => finish(catalog),
				() => finish({ ready: false })
			);
		} catch {
			finish({ ready: false });
		}
	});
}

/** Plan TTS options for one turn, loading dynamic voices only when validation needs them. */
export async function planCompanionVoiceTurn(
	snapshot: CompanionVoiceInput,
	loadDynamic: LoadDynamicVoiceCatalog = loadDynamicVoiceCatalog,
	timeoutMs: number = DYNAMIC_VOICE_TIMEOUT_MS
): Promise<CompanionVoicePlan> {
	if (!needsDynamicLookup(snapshot)) return resolveCompanionVoice(snapshot);
	const dynamic = await boundedDynamicLookup(
		loadDynamic,
		snapshot.speech.settings.activeProvider,
		snapshot.speech.config,
		timeoutMs
	);
	return resolveCompanionVoice(snapshot, dynamic);
}
