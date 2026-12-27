// Default browser-side wiring for the v5 mod UI postMessage bridge: the real
// Mod Host client wrappers, local stores/catalogs, the app color mode and
// computed SEÑAL / V3 tokens. Kept outside ui-bridge.ts so the bridge core has
// no Svelte/store imports and stays directly testable under Node.
import { defaultSystemRules } from '$lib/ai/prompt-builder';
import { TTS_PROVIDERS } from '$lib/services/providers/registry';
import { animationLibraryStore } from '$lib/stores/animation-library.svelte';
import { BUILTIN_IDLES } from '$lib/stores/animation-library-parser';
import { characterStore } from '$lib/stores/character.svelte';
import { modulesStore } from '$lib/stores/modules.svelte';
import { profileStandby } from '$lib/stores/profile-standby';
import { settingsStore } from '$lib/stores/settings.svelte';
import { vrmGalleryStore } from '$lib/stores/vrm-gallery.svelte';
import { localPath } from '$lib/config/links';
import { getColorMode, type ColorMode } from '$lib/utils/color-mode';
import { resolveCompanionAnimations, resolveCompanionThinking } from '../animation-projection.ts';
import { loadPoseManifest } from '../poses.ts';
import { loadDynamicVoiceCatalog, voiceCatalogForProvider } from '../tts/companion-voice.ts';
import { previewAnimation } from './animation-preview.ts';
import { createModHostClient } from './client.ts';
import { companionApply, companionClear } from './screens.ts';
import {
	modHasCompanionProfileCapability,
	profileTtsIsTextOnly,
	shapeAnimationCatalog,
	shapeAvatarCatalog,
	shapeCurrentSettings,
	shapeTtsProviderCatalog,
	type ModUiCurrentSettings,
	type ModUiProfileCatalogs,
	type ModUiProfileResult,
	type ModUiProfileSettings,
	type ModUiSettingsSnapshot,
} from './profile-settings.ts';
import type { ModUiStandbyState } from './profile-standby.ts';
import type { ProfileSettingsSource } from './profile-settings-service.ts';
import {
	applyProfileSettings,
	readProfileSettingsSnapshot,
	readProfileStandbyState,
	setProfileStandby,
} from './profile-settings-service.ts';
import {
	MOD_UI_THEME_TOKENS,
	type ModUiBridgeDeps,
	type ModUiCatalogEntry,
	type ModUiColorPreference,
	type ModUiTheme,
} from './ui-bridge.ts';

export interface ModUiBridgeDepsOptions {
	/** Navigate back to `/app/settings/mods`. */
	close: () => void;
	/** Reload the current iframe. */
	reload: () => void;
	/** Optional injected Mod Host client (tests); defaults to the real client. */
	client?: ReturnType<typeof createModHostClient>;
	/** Navigate to a path. Defaults to SvelteKit `goto` so unit tests need no Kit runtime. */
	goto?: (path: string) => void | Promise<void>;
	/** Play an animation URL. Defaults to `vrmStore.setCurrentAnimation`. */
	setCurrentAnimation?: (url: string) => void;
	/** Replaces the gallery-ready deadline. Production uses {@link CATALOG_GALLERY_READY_TIMEOUT_MS}. */
	galleryReadyTimeoutMs?: number;
}

/** How long settings.catalog waits for stored previews before answering from memory. */
export const CATALOG_GALLERY_READY_TIMEOUT_MS = 3_000;

function waitForGalleryReady(timeoutMs: number): Promise<void> {
	return new Promise((resolve) => {
		const timer = setTimeout(resolve, timeoutMs);
		void vrmGalleryStore.whenReady().then(
			() => {
				clearTimeout(timer);
				resolve();
			},
			() => {
				clearTimeout(timer);
				resolve();
			},
		);
	});
}

function playPreview(url: string, path: string, options: ModUiBridgeDepsOptions): void {
	if (options.setCurrentAnimation || options.goto) {
		options.setCurrentAnimation?.(url);
		void options.goto?.(path);
		return;
	}
	void (async () => {
		const [{ vrmStore }, navigation] = await Promise.all([
			import('$lib/stores/vrm.svelte'),
			import('$app/navigation'),
		]);
		vrmStore.setCurrentAnimation(url);
		void navigation.goto(path);
	})();
}

function readPreference(): ModUiColorPreference {
	const preference = getColorMode() as ColorMode;
	return preference === 'light' || preference === 'dark' || preference === 'system' ? preference : 'system';
}

function readMode(preference: ModUiColorPreference): 'light' | 'dark' {
	if (preference === 'dark') return 'dark';
	if (preference === 'light') return 'light';
	if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
		return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
	}
	if (typeof document !== 'undefined') {
		return document.documentElement.classList.contains('dark') ? 'dark' : 'light';
	}
	return 'light';
}

function readTokens(): Record<string, string> {
	const tokens: Record<string, string> = {};
	if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return tokens;
	const styles = getComputedStyle(document.documentElement);
	for (const token of MOD_UI_THEME_TOKENS) {
		tokens[token] = styles.getPropertyValue(token).trim();
	}
	return tokens;
}

function readTheme(): ModUiTheme {
	const preference = readPreference();
	return { mode: readMode(preference), preference, tokens: readTokens() };
}

function subscribeTheme(onChange: () => void): () => void {
	if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};
	let last = JSON.stringify(readTheme());
	const notify = () => {
		const next = JSON.stringify(readTheme());
		if (next === last) return;
		last = next;
		onChange();
	};

	const onStorage = (event: StorageEvent) => {
		if (event.key === null || event.key === 'colorMode') notify();
	};
	const media = typeof window.matchMedia === 'function'
		? window.matchMedia('(prefers-color-scheme: dark)')
		: null;
	const onMedia = () => notify();
	window.addEventListener('storage', onStorage);
	media?.addEventListener('change', onMedia);

	let observer: MutationObserver | null = null;
	if (typeof MutationObserver !== 'undefined') {
		observer = new MutationObserver(notify);
		observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
	}
	// Same-window color-mode changes write localStorage and update the class;
	// when preference changes without a class flip (system-light -> light), the
	// lightweight poll catches the preference change for the mod UI.
	const poll = window.setInterval(notify, 1000);

	return () => {
		window.removeEventListener('storage', onStorage);
		media?.removeEventListener('change', onMedia);
		observer?.disconnect();
		window.clearInterval(poll);
	};
}

async function voicesCatalog(): Promise<ModUiCatalogEntry[]> {
	const providerId = modulesStore.getModuleSettings('speech').activeProvider;
	if (typeof providerId !== 'string' || providerId.length === 0) return [];
	const entries: ModUiCatalogEntry[] = voiceCatalogForProvider(providerId).map((voice) => ({
		id: voice.id,
		label: voice.label,
		category: 'static',
		available: voice.available,
	}));
	try {
		const dynamic = await loadDynamicVoiceCatalog(providerId, settingsStore.getProviderConfig(providerId));
		if (dynamic.ready) {
			for (const voice of dynamic.entries) {
				entries.push({
					id: voice.id,
					label: voice.label,
					category: 'dynamic',
					available: voice.available,
				});
			}
		}
	} catch {
		// Dynamic voices are best effort; static provider voices stay available.
	}
	return entries;
}

function avatarsCatalog(): ModUiCatalogEntry[] {
	return vrmGalleryStore.models.map((model) => ({
		id: model.id,
		label: model.name,
		available: true,
	}));
}

function animationsCatalog(): ModUiCatalogEntry[] {
	const entries = animationLibraryStore.entries;
	const ids = [...new Set(entries.map((entry) => entry.id))];
	const readiness = { status: 'ready' as const, entries };
	const plan = resolveCompanionAnimations({
		roles: {
			'animations.idle': ids,
			'animations.gesture': ids,
		},
		animations: readiness,
		poses: { status: 'ready', entries: [] },
	});
	const thinkingIds = ids.filter((id) =>
		resolveCompanionThinking({ 'animations.thinking': id }, readiness).ids.includes(id),
	);
	const byId = new Map(entries.map((entry) => [entry.id, entry]));
	const catalog: ModUiCatalogEntry[] = [];
	const categories = [
		['idle', plan.idle.ids],
		['thinking', thinkingIds],
		['gesture', plan.gesture.ids],
	] as const;
	for (const [category, categoryIds] of categories) {
		for (const id of categoryIds) {
			const entry = byId.get(id);
			if (entry) catalog.push({ id: entry.id, label: entry.name, category, available: true });
		}
	}
	return catalog;
}

async function posesCatalog(): Promise<ModUiCatalogEntry[]> {
	const manifest = await loadPoseManifest();
	return manifest.map((pose) => ({ id: pose.id, label: pose.name, available: true }));
}

function currentProfileSettings(): ModUiCurrentSettings {
	const character = characterStore.state;
	const speech = modulesStore.getModuleSettings('speech');
	const entries = animationLibraryStore.entries;
	const idleCandidates = animationLibraryStore.idleCandidates;
	const idleCandidateIds = new Set(idleCandidates.map((entry) => entry.id));
	const selectedIdle = animationLibraryStore.base.idlePool.filter((id) => idleCandidateIds.has(id));
	const fallbackIdle = BUILTIN_IDLES.map((entry) => entry.id);
	const baseThinkingId = animationLibraryStore.base.thinkingId;
	const thinkingId =
		baseThinkingId !== null && entries.some((entry) => entry.id === baseThinkingId)
			? baseThinkingId
			: null;
	const enabledEmotes = entries
		.filter((entry) => (entry.kind === 'emote' || entry.kind === 'custom') && entry.llmEnabled)
		.map((entry) => entry.id);
	return shapeCurrentSettings({
		companionName: character.name,
		personality: character.systemPrompt,
		systemPrompt: character.customSystemPrompt ?? '',
		defaultSystemPrompt: defaultSystemRules(characterStore.appMode, character.name || null),
		avatarId: vrmGalleryStore.activeModelId ?? vrmGalleryStore.getActiveModel()?.id ?? '',
		tts: {
			providerId: speech.activeProvider,
			model: speech.activeModel ?? '',
			voiceId: speech.activeVoiceId ?? '',
		},
		animations: {
			idlePool: selectedIdle.length > 0 ? selectedIdle : fallbackIdle,
			thinkingId,
			enabledEmotes,
		},
	});
}

function profileCatalogs(): ModUiProfileCatalogs {
	const avatars = shapeAvatarCatalog(
		vrmGalleryStore.models.map((model) => ({
			id: model.id,
			name: model.name,
			isDefault: model.isDefault,
			previewUrl: model.previewUrl ?? null,
		}))
	);
	const ttsProviders = shapeTtsProviderCatalog(TTS_PROVIDERS, {
		isConfigured: (providerId) => {
			const provider = TTS_PROVIDERS.find((candidate) => candidate.id === providerId);
			if (!provider) return false;
			if (provider.isLocal || !provider.requiresApiKey) return true;
			return Boolean(settingsStore.getProviderConfig(providerId).apiKey?.trim());
		},
		cachedModels: (providerId) => settingsStore.getCachedModels(providerId),
	});
	const animations = shapeAnimationCatalog(animationLibraryStore.entries);
	return { avatars, ttsProviders, animations };
}

async function writeProfileSettings(settings: ModUiProfileSettings): Promise<void> {
	characterStore.updatePersona({
		name: settings.companionName,
		systemPrompt: settings.personality,
		customSystemPrompt: settings.systemPrompt,
	});
	await vrmGalleryStore.setActiveModel(settings.avatarId);
	const speech = modulesStore.getModuleSettings('speech');
	await modulesStore.setModuleSettings('speech', {
		...speech,
		activeProvider: settings.tts.providerId,
		activeModel: settings.tts.model,
		activeVoiceId: settings.tts.voiceId,
	});
	await modulesStore.setModuleEnabled('speech', !profileTtsIsTextOnly(settings.tts));
	animationLibraryStore.applyProfileSettings(settings.animations);
}

function profileSource(): ProfileSettingsSource {
	return {
		readCatalogs: profileCatalogs,
		readCurrentSettings: currentProfileSettings,
		writeProfile: writeProfileSettings,
		standby: profileStandby,
	};
}

type ProfilePermission = 'ok' | 'forbidden' | 'unavailable';

function createProfilePermission(client: ReturnType<typeof createModHostClient>) {
	const cache = new Map<string, Promise<ProfilePermission>>();
	return (modId: string): Promise<ProfilePermission> => {
		let pending = cache.get(modId);
		if (!pending) {
			pending = client
				.list()
				.then((result): ProfilePermission => {
					if (result.status === 'unavailable' || result.status === 'error') return 'unavailable';
					const mod = result.value.mods.find((item) => item.id === modId);
					return mod && modHasCompanionProfileCapability(mod.capabilities) ? 'ok' : 'forbidden';
				})
				.catch((): ProfilePermission => 'unavailable');
			cache.set(modId, pending);
		}
		return pending;
	};
}

function permissionFailure(permission: Exclude<ProfilePermission, 'ok'>): ModUiProfileResult<never> {
	return permission === 'forbidden' ? { status: 'forbidden' } : { status: 'unavailable' };
}

export function createModUiBridgeDeps(options: ModUiBridgeDepsOptions): ModUiBridgeDeps {
	const { close, reload, client: injectedClient, goto: injectedGoto, setCurrentAnimation: injectedPlay } = options;
	const client = injectedClient ?? createModHostClient();
	const checkProfilePermission = createProfilePermission(client);
	return {
		records: {
			load: (modId, screenId) => client.screenLoad(modId, screenId),
			create: (modId, screenId, expectedRevision, values) =>
				client.screenCreate(modId, screenId, expectedRevision, values),
			edit: (modId, screenId, expectedRevision, recordId, values) =>
				client.screenEdit(modId, screenId, expectedRevision, recordId, values),
			delete: (modId, screenId, expectedRevision, recordId) =>
				client.screenDelete(modId, screenId, expectedRevision, recordId),
			select: (modId, screenId, expectedRevision, recordId) =>
				client.screenSelect(modId, screenId, expectedRevision, recordId),
		},
		companion: {
			view: () => client.companionView(),
			apply: (modId, input) =>
				companionApply({
					id: modId,
					screenId: input.screenId,
					expectedRevision: input.expectedRevision,
					recordId: input.recordId,
					takeover: input.takeover,
					expectedOwner: input.expectedOwner,
					expectedAppliedRevision: input.expectedAppliedRevision,
				}),
			clear: () => companionClear(),
		},
		catalogs: {
			voices: voicesCatalog,
			avatars: avatarsCatalog,
			animations: animationsCatalog,
			poses: posesCatalog,
		},
		settings: {
			get: async (modId): Promise<ModUiProfileResult<ModUiSettingsSnapshot>> => {
				const permission = await checkProfilePermission(modId);
				if (permission !== 'ok') return permissionFailure(permission);
				return { status: 'ok', value: readProfileSettingsSnapshot(profileSource()) };
			},
			catalog: async (modId): Promise<ModUiProfileResult<ModUiProfileCatalogs>> => {
				const permission = await checkProfilePermission(modId);
				if (permission !== 'ok') return permissionFailure(permission);
				// Stored previews load after the default models. Wait for them, but a
				// stuck storage read must not hang the catalog; answer with memory and
				// let a later thumbnail emit settings.changed.
				await waitForGalleryReady(options.galleryReadyTimeoutMs ?? CATALOG_GALLERY_READY_TIMEOUT_MS);
				return { status: 'ok', value: profileCatalogs() };
			},
			apply: async (modId, input): Promise<ModUiProfileResult<ModUiSettingsSnapshot>> => {
				const permission = await checkProfilePermission(modId);
				if (permission !== 'ok') return permissionFailure(permission);
				return applyProfileSettings(input, profileSource());
			},
			standby: async (modId): Promise<ModUiProfileResult<ModUiStandbyState>> => {
				const permission = await checkProfilePermission(modId);
				if (permission !== 'ok') return permissionFailure(permission);
				return { status: 'ok', value: readProfileStandbyState(profileSource()) };
			},
			setStandby: async (modId, input): Promise<ModUiProfileResult<ModUiStandbyState>> => {
				const permission = await checkProfilePermission(modId);
				if (permission !== 'ok') return permissionFailure(permission);
				return setProfileStandby(input, profileSource());
			},
			subscribe: (modId, onChange) => {
				let disposed = false;
				const push = (standbyChanged: boolean) => {
					if (disposed) return;
					void checkProfilePermission(modId).then((permission) => {
						if (disposed || permission !== 'ok') return;
						try {
							const snapshot = readProfileSettingsSnapshot(profileSource());
							onChange(snapshot, { standbyChanged });
						} catch {
							// A transient store read failure is retried on the next change.
						}
					});
				};
				const unsubscribeStandby = profileStandby.subscribe((change) => {
					push(change.activeChanged || change.standbyChanged);
				});
				// Thumbnails can finish after init (VrmScene → setModelPreview). The
				// bridge turns this into settings.changed; it is not a manual edit.
				const unsubscribePreviews = vrmGalleryStore.subscribePreviews(() => {
					push(false);
				});
				return () => {
					if (disposed) return;
					disposed = true;
					unsubscribeStandby();
					unsubscribePreviews();
				};
			},
		},
		theme: {
			read: readTheme,
			subscribe: subscribeTheme,
		},
		animations: {
			preview: async (modId, input) => {
				const permission = await checkProfilePermission(modId);
				if (permission !== 'ok') return permissionFailure(permission);
				const appPath = localPath('app');
				let queuedUrl: string | null = null;
				return previewAnimation(input, {
					lookup: (id) => {
						const entry = animationLibraryStore.get(id);
						return entry ? { id: entry.id, url: entry.url } : null;
					},
					setCurrentAnimation: (url) => {
						if (injectedPlay) injectedPlay(url);
						else queuedUrl = url;
					},
					goto: (path) => {
						if (injectedGoto) {
							void injectedGoto(path);
							return;
						}
						if (!queuedUrl) return;
						const url = queuedUrl;
						queuedUrl = null;
						playPreview(url, path, { close, reload });
					},
					appPath,
				});
			},
		},
		ui: { close, reload },
	};
}
