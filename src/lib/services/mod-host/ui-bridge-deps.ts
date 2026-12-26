// Default browser-side wiring for the v5 mod UI postMessage bridge: the real
// Mod Host client wrappers, local stores/catalogs, the app color mode and
// computed SEÑAL / V3 tokens. Kept outside ui-bridge.ts so the bridge core has
// no Svelte/store imports and stays directly testable under Node.
import { resolveCompanionAnimations, resolveCompanionThinking } from '../animation-projection.ts';
import { loadPoseManifest } from '../poses.ts';
import { loadDynamicVoiceCatalog, voiceCatalogForProvider } from '../tts/companion-voice.ts';
import { animationLibraryStore } from '$lib/stores/animation-library.svelte';
import { modulesStore } from '$lib/stores/modules.svelte';
import { settingsStore } from '$lib/stores/settings.svelte';
import { vrmGalleryStore } from '$lib/stores/vrm-gallery.svelte';
import { getColorMode, type ColorMode } from '$lib/utils/color-mode';
import { createModHostClient } from './client.ts';
import { companionApply, companionClear } from './screens.ts';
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

export function createModUiBridgeDeps({ close, reload }: ModUiBridgeDepsOptions): ModUiBridgeDeps {
	const client = createModHostClient();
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
		theme: {
			read: readTheme,
			subscribe: subscribeTheme,
		},
		ui: { close, reload },
	};
}
