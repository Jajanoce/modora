import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

type ProfileStandby = import('../services/mod-host/profile-standby.ts').ProfileStandbyController;
type ModulesStore = typeof import('./modules.svelte.ts').modulesStore;
type CharacterStore = typeof import('./character.svelte.ts').characterStore;
type AnimationStore = typeof import('./animation-library.svelte.ts').animationLibraryStore;
type VrmGalleryStore = typeof import('./vrm-gallery.svelte.ts').vrmGalleryStore;
type SettingsStore = typeof import('./settings.svelte.ts').settingsStore;
type BridgeDeps = import('../services/mod-host/ui-bridge.ts').ModUiBridgeDeps;

function installBrowser() {
	const values = new Map<string, string>();
	const listeners = new Set<{ type: string; listener: (event: unknown) => void }>();
	const storage = {
		getItem(key: string) {
			return values.get(key) ?? null;
		},
		setItem(key: string, value: string) {
			values.set(key, String(value));
		},
		removeItem(key: string) {
			values.delete(key);
		},
		clear() {
			values.clear();
		},
		key(index: number) {
			return [...values.keys()][index] ?? null;
		},
		get length() {
			return values.size;
		},
	};
	const fakeWindow = {
		addEventListener(type: string, listener: (event: unknown) => void) {
			listeners.add({ type, listener });
		},
		removeEventListener(type: string, listener: (event: unknown) => void) {
			for (const entry of [...listeners]) {
				if (entry.type === type && entry.listener === listener) listeners.delete(entry);
			}
		},
		matchMedia() {
			return { matches: false, addEventListener() {}, removeEventListener() {} };
		},
	};
	const previous = {
		window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
		localStorage: Object.getOwnPropertyDescriptor(globalThis, 'localStorage'),
		broadcast: Object.getOwnPropertyDescriptor(globalThis, 'BroadcastChannel'),
	};
	Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: fakeWindow });
	Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: storage });
	Object.defineProperty(globalThis, 'BroadcastChannel', { configurable: true, writable: true, value: undefined });
	return {
		values,
		restore() {
			const names: Record<string, string> = {
				window: 'window',
				localStorage: 'localStorage',
				broadcast: 'BroadcastChannel',
			};
			for (const [key, descriptor] of Object.entries(previous)) {
				const name = names[key] ?? key;
				if (descriptor) Object.defineProperty(globalThis, name, descriptor);
				else Reflect.deleteProperty(globalThis, name);
			}
		},
	};
}

type VrmStorageGate = {
	wait?: Promise<unknown>;
	items?: Record<string, unknown>;
	reject?: Error;
	hang?: boolean;
};

async function flushTurns(): Promise<void> {
	for (let i = 0; i < 5; i += 1) {
		await new Promise<void>((resolve) => setImmediate(resolve));
	}
}

async function loadStores(options: {
	goto?: (path: string) => void;
	setCurrentAnimation?: (url: string) => void;
	awaitGallery?: boolean;
	vrmStorageGate?: boolean;
	galleryReadyTimeoutMs?: number;
} = {}) {
	const root = fileURLToPath(new URL('../../../', import.meta.url)).replace(/\/$/, '');
	const localforageStub = options.vrmStorageGate
		? `export default {
			createInstance() {
				return {
					async getItem(key) {
						const gate = globalThis.__vrmGalleryStorageTest;
						if (gate && gate.hang) return new Promise(() => {});
						if (gate && gate.reject) throw gate.reject;
						if (gate && gate.wait) await gate.wait;
						if (gate && gate.items && Object.prototype.hasOwnProperty.call(gate.items, key)) return gate.items[key];
						return null;
					},
					async setItem(key, value) {
						const gate = globalThis.__vrmGalleryStorageTest;
						if (!gate) return;
						gate.items = gate.items || {};
						gate.items[key] = value;
					},
					async removeItem(key) {
						const gate = globalThis.__vrmGalleryStorageTest;
						if (gate && gate.items) delete gate.items[key];
					},
				};
			},
		};`
		: `export default {
			createInstance() {
				return {
					async getItem() { return null; },
					async setItem() {},
					async removeItem() {},
				};
			},
		};`;
	const stubs: Record<string, string> = {
		'$app/environment': 'export const browser = true;',
		'$app/navigation': 'export function goto() { return Promise.resolve(); }',
		localforage: localforageStub,
		'character-storage': `import { createDefaultCharacterState } from '/src/lib/engine/character-defaults.ts';
			export async function getCharacterState() { return createDefaultCharacterState(); }
			export async function saveCharacterState() { return 1; }
			export async function deleteCharacterState() {}`,
	};
	const virtualId = (name: string) => `\0profile-store-test:${name}`;
	const server = await createServer({
		root,
		configFile: false,
		server: { middlewareMode: true, hmr: false },
		appType: 'custom',
		logLevel: 'error',
		// localforage is a dependency, so Vite SSR externalizes it and skips the stub.
		ssr: { noExternal: ['localforage'] },
		resolve: { alias: [{ find: '$lib', replacement: `${root}/src/lib` }] },
		optimizeDeps: { noDiscovery: true, entries: [] },
		plugins: [
			{
				name: 'profile-store-test-stubs',
				enforce: 'pre',
				resolveId(id: string) {
					if (id === '$app/environment') return virtualId('$app/environment');
					if (id === '$app/navigation') return virtualId('$app/navigation');
					if (id === 'localforage') return virtualId('localforage');
					if (
						id === '$lib/services/storage/character'
						|| id.endsWith('/src/lib/services/storage/character')
						|| id.endsWith('/src/lib/services/storage/character.ts')
					) {
						return virtualId('character-storage');
					}
					return null;
				},
				load(id: string) {
					if (id.startsWith(virtualId(''))) return stubs[id.slice(virtualId('').length)];
					return null;
				},
			},
			svelte({ configFile: false }),
		],
	});
	try {
		const standby = (
			(await server.ssrLoadModule('/src/lib/stores/profile-standby.ts')) as {
				profileStandby: ProfileStandby;
			}
		).profileStandby;
		const modules = (
			(await server.ssrLoadModule('/src/lib/stores/modules.svelte.ts')) as {
				modulesStore: ModulesStore;
			}
		).modulesStore;
		const { speechModule } = (await server.ssrLoadModule(
			'/src/lib/services/modules/essential/speech.ts'
		)) as { speechModule: Parameters<ModulesStore['registerModule']>[0] };
		modules.registerModule(speechModule);
		const character = (
			(await server.ssrLoadModule('/src/lib/stores/character.svelte.ts')) as {
				characterStore: CharacterStore;
			}
		).characterStore;
		await new Promise<void>((resolve) => setImmediate(resolve));
		const animation = (
			(await server.ssrLoadModule('/src/lib/stores/animation-library.svelte.ts')) as {
				animationLibraryStore: AnimationStore;
			}
		).animationLibraryStore;
		await animation.ready;
		const vrmGallery = (
			(await server.ssrLoadModule('/src/lib/stores/vrm-gallery.svelte.ts')) as {
				vrmGalleryStore: VrmGalleryStore;
			}
		).vrmGalleryStore;
		if (options.awaitGallery !== false) await vrmGallery.whenReady();
		const settings = (
			(await server.ssrLoadModule('/src/lib/stores/settings.svelte.ts')) as {
				settingsStore: SettingsStore;
			}
		).settingsStore;
		const { createModHostClient } = (await server.ssrLoadModule(
			'/src/lib/services/mod-host/client.ts'
		)) as typeof import('../services/mod-host/client.ts');
		const testClient = createModHostClient(async (command) => {
			if (command === 'mod_host_list') {
				return {
					revision: 1,
					bubble: { owner: null, mode: 'show-normal' },
					mods: [
						{
							id: 'local.profile-manager',
							version: '1.0.0',
							active: true,
							kind: 'screens',
							uiEntry: 'ui/index.html',
							capabilities: ['ui.screens', 'companion.profile'],
							settings: {},
							disabled: null,
							provenance: { source: 'local-import', digest: 'a'.repeat(64), importedAt: 1, approval: 'local' },
						},
						{
							id: 'local.no-profile',
							version: '1.0.0',
							active: true,
							kind: 'screens',
							uiEntry: 'ui/index.html',
							capabilities: ['ui.screens'],
							settings: {},
							disabled: null,
							provenance: { source: 'local-import', digest: 'b'.repeat(64), importedAt: 1, approval: 'local' },
						},
					],
				};
			}
			throw new Error('Unexpected command: ' + command);
		});
		const deps = (
			(await server.ssrLoadModule('/src/lib/services/mod-host/ui-bridge-deps.ts')) as {
				createModUiBridgeDeps: (options: {
					close: () => void;
					reload: () => void;
					client?: typeof testClient;
					goto?: (path: string) => void;
					setCurrentAnimation?: (url: string) => void;
					galleryReadyTimeoutMs?: number;
				}) => BridgeDeps;
			}
		).createModUiBridgeDeps({
			close() {},
			reload() {},
			client: testClient,
			goto: options.goto,
			setCurrentAnimation: options.setCurrentAnimation,
			galleryReadyTimeoutMs: options.galleryReadyTimeoutMs,
		});
		let closed = false;
		return {
			standby,
			modules,
			character,
			animation,
			vrmGallery,
			settings,
			deps,
			async close() {
				if (closed) return;
				closed = true;
				await server.close();
			},
		};
	} catch (error) {
		await server.close();
		throw error;
	}
}

test('native settings stores and the bridge deps share apply guard, standby and real catalogs', async () => {
	const browser = installBrowser();
	try {
		// 1. Manual edits in every native store flip an active profile to standby.
		{
			const loaded = await loadStores();
			const { standby, modules, character, animation, vrmGallery } = loaded;
			try {
				assert.deepEqual(standby.snapshot(), {
					active: false,
					standby: false,
					manualOverride: false,
					revision: 0,
					updatedAt: 0,
				});

				for (const [label, update] of [
					['name', () => character.updatePersona({ name: 'Manual Name' })],
					['personality', () => character.updatePersona({ systemPrompt: 'Manual personality' })],
					['system prompt', () => character.updatePersona({ customSystemPrompt: 'Manual framing' })],
				] as const) {
					standby.markApplied('active-before');
					update();
					assert.equal(standby.snapshot().active, false, label);
					assert.equal(standby.snapshot().standby, true, label);
					assert.equal(standby.snapshot().manualOverride, true, label);
				}
				standby.markApplied('active-before');
				const revision = standby.snapshot().revision;
				character.updatePersona({ extensions: { note: 'not controlled' } });
				assert.equal(standby.snapshot().revision, revision);
				assert.equal(standby.snapshot().active, true);
				assert.equal(standby.snapshot().standby, false);

				standby.markApplied('active-before');
				await vrmGallery.setActiveModel('default-vita');
				assert.equal(standby.snapshot().active, false);
				assert.equal(standby.snapshot().standby, true);
				standby.markApplied('active-before');
				await vrmGallery.setActiveModel('default-vita');
				assert.equal(standby.snapshot().active, true);
				assert.equal(standby.snapshot().standby, false);

				for (const [label, field, value] of [
					['provider', 'activeProvider', 'local-tts'],
					['model', 'activeModel', 'kokoro'],
					['voice', 'activeVoiceId', 'manual-voice'],
				] as const) {
					standby.markApplied('active-before');
					modules.setModuleSetting('speech', field, value);
					assert.equal(standby.snapshot().active, false, label);
					assert.equal(standby.snapshot().standby, true, label);
				}
				standby.markApplied('active-before');
				await modules.setModuleEnabled('speech', true);
				assert.equal(standby.snapshot().standby, true);
				standby.markApplied('active-before');
				modules.setModuleSetting('speech', 'speed', 1.2);
				assert.equal(standby.snapshot().active, true);
				assert.equal(standby.snapshot().standby, false);

				standby.markApplied('active-before');
				animation.setIdlePool(['idle_2']);
				assert.equal(standby.snapshot().standby, true);
				standby.markApplied('active-before');
				animation.setThinkingId('vrma_01');
				assert.equal(standby.snapshot().standby, true);
				standby.markApplied('active-before');
				animation.update('vrma_01', { llmEnabled: false });
				assert.equal(standby.snapshot().standby, true);
				standby.markApplied('active-before');
				animation.update('vrma_01', { description: 'Not a controlled field' });
				assert.equal(standby.snapshot().active, true);
				assert.equal(standby.snapshot().standby, false);

				await standby.apply(
					() => {
						assert.equal(standby.applying(), true);
						character.updatePersona({ name: 'Applied Name', systemPrompt: 'Applied personality' });
						modules.setModuleSetting('speech', 'activeVoiceId', 'applied-voice');
						animation.applyProfileSettings({
							idlePool: ['idle_1', 'idle_2'],
							thinkingId: 'vrma_02',
							enabledEmotes: ['vrma_02'],
						});
						assert.equal(standby.snapshot().standby, false);
					},
					() => 'applied-fingerprint'
				);
				assert.equal(standby.applying(), false);
				assert.equal(standby.snapshot().active, true);
				assert.equal(standby.snapshot().standby, false);
				assert.equal(standby.fingerprint(), 'applied-fingerprint');
				assert.deepEqual(animation.base.idlePool, ['idle_1', 'idle_2']);
				assert.equal(animation.base.thinkingId, 'vrma_02');
				assert.equal(animation.get('vrma_01')?.llmEnabled, false);
				assert.equal(animation.get('vrma_02')?.llmEnabled, true);
				assert.equal(character.name, 'Applied Name');
				assert.equal(modules.getModuleSettings('speech').activeVoiceId, 'applied-voice');
				const raw = browser.values.get('modora-settings:mod-host-profile-standby');
				assert.ok(raw);
				assert.equal(raw.includes('applied-fingerprint'), true);
			} finally {
				await loaded.close();
			}
		}

		// 2. The real bridge deps gate permission, expose catalogs and apply directly.
		browser.values.clear();
		{
			const loaded = await loadStores();
			const { deps, settings, modules, character, animation, vrmGallery, standby } = loaded;
			try {
				const modId = 'local.profile-manager';
				const forbiddenMod = 'local.no-profile';
				assert.deepEqual(await deps.settings.get(forbiddenMod), { status: 'forbidden' });
				assert.deepEqual(await deps.settings.catalog(forbiddenMod), { status: 'forbidden' });
				assert.deepEqual(
					await deps.settings.apply(forbiddenMod, {
						companionName: 'X',
						personality: '',
						systemPrompt: '',
						avatarId: 'default-vita',
						tts: { providerId: '', model: '', voiceId: '' },
						animations: { idlePool: [], thinkingId: null, enabledEmotes: [] },
					}),
					{ status: 'forbidden' },
				);
				assert.deepEqual(await deps.settings.standby(forbiddenMod), { status: 'forbidden' });

				settings.setProviderConfig('elevenlabs', {
					apiKey: 'sk-test-secret',
					baseUrl: 'https://user:pass@example.invalid/v1',
				});
				modules.setModuleSetting('speech', 'speed', 1.7);

				const catalogResult = await deps.settings.catalog(modId);
				assert.equal(catalogResult.status, 'ok');
				if (catalogResult.status !== 'ok') return;
				const catalog = catalogResult.value;
				assert.equal(catalog.avatars.length, 3);
				assert.deepEqual(catalog.avatars[0], {
					id: 'default-sample-b',
					name: 'Tsuki',
					isCustom: false,
					previewUrl: null,
				});
				const elevenlabs = catalog.ttsProviders.find((provider) => provider.id === 'elevenlabs');
				assert.ok(elevenlabs);
				assert.equal(elevenlabs.configured, true);
				const localTts = catalog.ttsProviders.find((provider) => provider.id === 'local-tts');
				assert.equal(localTts?.configured, true);
				const openaiTts = catalog.ttsProviders.find((provider) => provider.id === 'openai-tts');
				assert.equal(openaiTts?.configured, false);
				assert.equal(catalog.animations.idleCandidates.length, 5);
				assert.equal(catalog.animations.emotes.length, 7);
				assert.equal(catalog.animations.thinkingOptions.length, 12);
				const catalogSerialized = JSON.stringify(catalog);
				for (const secret of ['sk-test-secret', 'user:pass', 'example.invalid', 'apiKey', 'baseUrl']) {
					assert.ok(!catalogSerialized.includes(secret), `catalog leaked ${secret}`);
				}

				const initial = await deps.settings.get(modId);
				assert.equal(initial.status, 'ok');
				if (initial.status !== 'ok') return;
				assert.equal(initial.value.currentSettings.companionName, 'Modora');
				assert.equal(initial.value.currentSettings.avatarId, 'default-sample-b');
				assert.equal(initial.value.currentSettings.tts.providerId, '');
				assert.deepEqual(initial.value.currentSettings.animations.idlePool, [
					'idle_1',
					'idle_2',
					'idle_3',
					'idle_4',
					'idle_5',
				]);
				assert.equal(initial.value.currentSettings.animations.enabledEmotes.length, 7);
				assert.ok(initial.value.currentSettings.defaultSystemPrompt.includes('Modora'));
				assert.equal(initial.value.standby.active, false);

				const appModeBefore = character.appMode;
				const profile = {
					companionName: 'Aki',
					personality: 'Calm and thoughtful.',
					systemPrompt: 'Speak in short sentences.',
					avatarId: 'default-vita',
					tts: { providerId: 'elevenlabs', model: 'tts-1', voiceId: 'alloy' },
					animations: {
						idlePool: ['idle_1', 'idle_2'],
						thinkingId: 'vrma_01',
						enabledEmotes: ['vrma_01'],
					},
				};
				const applied = await deps.settings.apply(modId, profile);
				assert.equal(applied.status, 'ok');
				if (applied.status !== 'ok') return;
				assert.equal(applied.value.standby.active, true);
				assert.equal(applied.value.standby.standby, false);
				assert.deepEqual(applied.value.currentSettings, {
					...profile,
					defaultSystemPrompt: applied.value.currentSettings.defaultSystemPrompt,
				});
				assert.equal(character.name, 'Aki');
				assert.equal(character.systemPrompt, 'Calm and thoughtful.');
				assert.equal(character.state.customSystemPrompt, 'Speak in short sentences.');
				assert.equal(vrmGallery.activeModelId, 'default-vita');
				assert.equal(modules.getModuleSettings('speech').activeProvider, 'elevenlabs');
				assert.equal(modules.getModuleSettings('speech').activeModel, 'tts-1');
				assert.equal(modules.getModuleSettings('speech').activeVoiceId, 'alloy');
				assert.equal(modules.getModuleSettings('speech').speed, 1.7);
				assert.equal(modules.isModuleEnabled('speech'), true);
				assert.deepEqual(animation.base.idlePool, ['idle_1', 'idle_2']);
				assert.equal(animation.base.thinkingId, 'vrma_01');
				assert.equal(animation.get('vrma_01')?.llmEnabled, true);
				assert.equal(animation.get('vrma_02')?.llmEnabled, false);
				assert.equal(settings.getProviderConfig('elevenlabs').apiKey, 'sk-test-secret');
				assert.equal(
					settings.getProviderConfig('elevenlabs').baseUrl,
					'https://user:pass@example.invalid/v1',
				);
				assert.equal(character.appMode, appModeBefore);

				const textOnly = await deps.settings.apply(modId, {
					...profile,
					tts: { providerId: 'none', model: 'tts-1', voiceId: 'alloy' },
				});
				assert.equal(textOnly.status, 'ok');
				assert.equal(modules.isModuleEnabled('speech'), false);
				assert.equal(modules.getModuleSettings('speech').activeProvider, '');
				assert.equal(settings.getProviderConfig('elevenlabs').apiKey, 'sk-test-secret');
				const blankVoice = await deps.settings.apply(modId, {
					...profile,
					tts: { providerId: 'elevenlabs', model: 'tts-1', voiceId: '' },
				});
				assert.equal(blankVoice.status, 'ok');
				assert.equal(modules.isModuleEnabled('speech'), false);
				assert.equal(modules.getModuleSettings('speech').activeProvider, 'elevenlabs');
				assert.equal(modules.getModuleSettings('speech').activeVoiceId, '');
				assert.equal(settings.getProviderConfig('elevenlabs').apiKey, 'sk-test-secret');

				assert.equal((await deps.settings.apply(modId, profile)).status, 'ok');
				const events: Array<{ standby: boolean; standbyChanged: boolean; name: string }> = [];
				const unsubscribe = deps.settings.subscribe(modId, (snapshot, change) => {
					events.push({
						standby: snapshot.standby.standby,
						standbyChanged: change.standbyChanged,
						name: snapshot.currentSettings.companionName,
					});
				});
				character.updatePersona({ name: 'Manual Name' });
				await new Promise<void>((resolve) => setImmediate(resolve));
				const afterManual = await deps.settings.get(modId);
				assert.equal(afterManual.status, 'ok');
				if (afterManual.status !== 'ok') return;
				assert.equal(afterManual.value.standby.active, false);
				assert.equal(afterManual.value.standby.standby, true);
				assert.equal(afterManual.value.standby.manualOverride, true);
				assert.equal(afterManual.value.currentSettings.companionName, 'Manual Name');
				assert.equal(afterManual.value.currentSettings.personality, 'Calm and thoughtful.');
				assert.equal(character.name, 'Manual Name');
				assert.equal(character.systemPrompt, 'Calm and thoughtful.');
				const standbyResult = await deps.settings.standby(modId);
				assert.equal(standbyResult.status, 'ok');
				if (standbyResult.status === 'ok') assert.equal(standbyResult.value.standby, true);
				assert.ok(events.some((event) => event.standby && event.standbyChanged && event.name === 'Manual Name'));
				unsubscribe();

				const invalid = await deps.settings.apply(modId, { ...profile, avatarId: 'ghost-avatar' });
				assert.deepEqual(invalid, { status: 'invalid', message: 'Unknown avatar id: ghost-avatar' });
				assert.equal(character.name, 'Manual Name');
				const raw = browser.values.get('modora-settings:mod-host-profile-standby');
				assert.ok(raw);
				assert.equal(JSON.parse(raw).standby, true);
				assert.equal(standby.snapshot().standby, true);
			} finally {
				await loaded.close();
			}
		}
	} finally {
		browser.restore();
	}
});

test('settings.setStandby persists across a recreated controller and animations.preview uses the library url', async () => {
	const browser = installBrowser();
	try {
		const played: string[] = [];
		const navigated: string[] = [];
		const loaded = await loadStores({
			goto: (path) => {
				navigated.push(path);
			},
			setCurrentAnimation: (url) => {
				played.push(url);
			},
		});
		const { deps, character, modules, animation, standby } = loaded;
		try {
			const modId = 'local.profile-manager';
			const forbiddenMod = 'local.no-profile';
			assert.deepEqual(await deps.settings.setStandby(forbiddenMod, { standby: true }), { status: 'forbidden' });
			assert.deepEqual(await deps.animations.preview(forbiddenMod, { id: 'vrma_01' }), { status: 'forbidden' });

			const nameBefore = character.name;
			const voiceBefore = modules.getModuleSettings('speech').activeVoiceId;
			const idleBefore = [...animation.base.idlePool];
			const thinkingBefore = animation.base.thinkingId;
			const emoteBefore = animation.get('vrma_01')?.llmEnabled;
			const events: Array<{ standby: boolean; standbyChanged: boolean }> = [];
			const unsubscribe = deps.settings.subscribe(modId, (snapshot, change) => {
				events.push({ standby: snapshot.standby.standby, standbyChanged: change.standbyChanged });
			});
			const entered = await deps.settings.setStandby(modId, { standby: true });
			assert.equal(entered.status, 'ok');
			if (entered.status === 'ok') {
				assert.equal(entered.value.standby, true);
				assert.equal(entered.value.manualOverride, true);
				assert.equal(entered.value.active, false);
			}
			assert.equal(character.name, nameBefore);
			assert.equal(modules.getModuleSettings('speech').activeVoiceId, voiceBefore);
			assert.deepEqual([...animation.base.idlePool], idleBefore);
			assert.equal(animation.base.thinkingId, thinkingBefore);
			assert.equal(animation.get('vrma_01')?.llmEnabled, emoteBefore);
			await new Promise<void>((resolve) => setImmediate(resolve));
			assert.ok(events.some((event) => event.standby && event.standbyChanged));

			const { createProfileStandbyController } = (await import('../services/mod-host/profile-standby.ts')) as typeof import('../services/mod-host/profile-standby.ts');
			const storageKey = 'modora-settings:mod-host-profile-standby';
			assert.ok(browser.values.get(storageKey));
			const reloaded = createProfileStandbyController({
				storage: {
					getItem: (key) => browser.values.get(key) ?? null,
					setItem: (key, value) => {
						browser.values.set(key, value);
					},
				},
				storageKey,
			});
			assert.equal(reloaded.snapshot().standby, true);
			assert.equal(reloaded.snapshot().manualOverride, true);

			const unknown = await deps.animations.preview(modId, { id: 'ghost-animation' });
			assert.deepEqual(unknown, { status: 'invalid', message: 'Unknown animation id: ghost-animation' });
			assert.deepEqual(played, []);
			assert.deepEqual(navigated, []);
			const preview = await deps.animations.preview(modId, { id: 'vrma_01' });
			assert.equal(preview.status, 'ok');
			if (preview.status === 'ok') assert.deepEqual(preview.value, { id: 'vrma_01' });
			assert.deepEqual(played, [animation.get('vrma_01')?.url]);
			assert.deepEqual(navigated, ['/app']);
			unsubscribe();
			assert.equal(standby.snapshot().standby, true);
		} finally {
			await loaded.close();
		}
	} finally {
		browser.restore();
	}
});

const PREVIEW_KEY_PREFIX = 'model-preview-v2-';
const BUNDLED_THUMBNAIL_DATA_URL_CHARS = 2_988_558;

function canvasThumbnailDataUrl(mark: string): string {
	const prefix = 'data:image/png;base64,';
	const marker = `+/${mark}`;
	const padding = '=';
	const fillLength = BUNDLED_THUMBNAIL_DATA_URL_CHARS - prefix.length - marker.length - padding.length;
	return `${prefix}${marker}${'A'.repeat(fillLength)}${padding}`;
}

function installStorageGate(items: Record<string, string>): { release: () => void } {
	let release!: () => void;
	const wait = new Promise<void>((resolve) => {
		release = resolve;
	});
	(globalThis as { __vrmGalleryStorageTest?: VrmStorageGate }).__vrmGalleryStorageTest = { wait, items };
	return { release };
}

function clearStorageGate(): void {
	delete (globalThis as { __vrmGalleryStorageTest?: VrmStorageGate }).__vrmGalleryStorageTest;
}

test('settings.catalog waits for gallery previews and returns the built-in avatar thumbnails', async () => {
	const browser = installBrowser();
	const tsuki = canvasThumbnailDataUrl('A');
	const yuki = canvasThumbnailDataUrl('B');
	const momo = canvasThumbnailDataUrl('C');
	const gate = installStorageGate({
		[`${PREVIEW_KEY_PREFIX}default-sample-b`]: tsuki,
		[`${PREVIEW_KEY_PREFIX}default-vita`]: yuki,
		[`${PREVIEW_KEY_PREFIX}default-victoria`]: momo,
	});
	try {
		const loaded = await loadStores({ awaitGallery: false, vrmStorageGate: true });
		const { deps, vrmGallery } = loaded;
		try {
			const modId = 'local.profile-manager';
			let settled = false;
			const pending = Promise.resolve(deps.settings.catalog(modId)).then((value) => {
				settled = true;
				return value;
			});
			assert.deepEqual(await deps.settings.catalog('local.no-profile'), { status: 'forbidden' });
			await flushTurns();
			assert.equal(settled, false, 'settings.catalog resolved before gallery previews finished loading');
			gate.release();
			const catalogResult = await pending;
			await vrmGallery.whenReady();
			assert.equal(catalogResult.status, 'ok');
			if (catalogResult.status !== 'ok') return;
			const byName = new Map(catalogResult.value.avatars.map((avatar) => [avatar.name, avatar]));
			assert.equal(byName.get('Tsuki')?.previewUrl === tsuki, true, 'Tsuki previewUrl missing');
			assert.equal(byName.get('Yuki')?.previewUrl === yuki, true, 'Yuki previewUrl missing');
			assert.equal(byName.get('Momo')?.previewUrl === momo, true, 'Momo previewUrl missing');
			assert.equal(byName.get('Tsuki')?.id, 'default-sample-b');
			assert.equal(byName.get('Yuki')?.id, 'default-vita');
			assert.equal(byName.get('Momo')?.id, 'default-victoria');
			assert.equal(byName.get('Tsuki')?.isCustom, false);
			assert.equal(vrmGallery.lookupModel('default-sample-b')?.previewUrl === tsuki, true);
			assert.equal(vrmGallery.lookupModel('default-vita')?.previewUrl === yuki, true);
			assert.equal(vrmGallery.lookupModel('default-victoria')?.previewUrl === momo, true);
			const serialized = JSON.stringify(catalogResult.value);
			assert.equal(serialized.includes('/models/'), false);
			assert.equal(serialized.includes('blob:'), false);
			assert.equal(serialized.includes('AvatarSample_B.vrm'), false);
		} finally {
			gate.release();
			await loaded.close();
		}
	} finally {
		clearStorageGate();
		browser.restore();
	}
});

test('a thumbnail that finishes after gallery init notifies settings without a manual edit', async () => {
	const browser = installBrowser();
	try {
		const loaded = await loadStores();
		const { deps, vrmGallery, standby } = loaded;
		try {
			const modId = 'local.profile-manager';
			const yuki = canvasThumbnailDataUrl('B');
			const before = standby.snapshot();
			const events: Array<{ standbyChanged: boolean }> = [];
			const unsubscribe = deps.settings.subscribe(modId, (_snapshot, change) => {
				events.push({ standbyChanged: change.standbyChanged });
			});
			await vrmGallery.setModelPreview('default-vita', yuki);
			await flushTurns();
			assert.ok(events.length > 0, 'thumbnail completion must notify settings subscribers');
			assert.equal(events.every((event) => event.standbyChanged === false), true);
			assert.deepEqual(standby.snapshot(), before);
			const catalogResult = await deps.settings.catalog(modId);
			assert.equal(catalogResult.status, 'ok');
			if (catalogResult.status !== 'ok') return;
			const yukiAvatar = catalogResult.value.avatars.find((avatar) => avatar.name === 'Yuki');
			assert.equal(yukiAvatar?.previewUrl === yuki, true, 'Yuki previewUrl missing after thumbnail finished');
			assert.equal(vrmGallery.lookupModel('default-vita')?.previewUrl === yuki, true);
			unsubscribe();
		} finally {
			await loaded.close();
		}
	} finally {
		browser.restore();
	}
});

test('setModelPreview still does not mark a manual profile edit', async () => {
	const browser = installBrowser();
	try {
		const loaded = await loadStores();
		const { vrmGallery, standby } = loaded;
		try {
			const before = standby.snapshot();
			await vrmGallery.setModelPreview('default-sample-b', 'data:image/png;base64,AAAA');
			assert.equal(vrmGallery.lookupModel('default-sample-b')?.previewUrl, 'data:image/png;base64,AAAA');
			assert.deepEqual(standby.snapshot(), before);
		} finally {
			await loaded.close();
		}
	} finally {
		browser.restore();
	}
});

function assertBuiltinAvatarsWithoutPreviews(avatars: readonly { id: string; name: string; isCustom: boolean; previewUrl: string | null }[]): void {
	assert.deepEqual(
		avatars.map((avatar) => ({ id: avatar.id, name: avatar.name, isCustom: avatar.isCustom, previewUrl: avatar.previewUrl })),
		[
			{ id: 'default-sample-b', name: 'Tsuki', isCustom: false, previewUrl: null },
			{ id: 'default-vita', name: 'Yuki', isCustom: false, previewUrl: null },
			{ id: 'default-victoria', name: 'Momo', isCustom: false, previewUrl: null },
		],
	);
}

test('settings.catalog still returns built-in avatars when gallery storage rejects', async () => {
	const browser = installBrowser();
	(globalThis as { __vrmGalleryStorageTest?: VrmStorageGate }).__vrmGalleryStorageTest = {
		reject: new Error('vrm storage unavailable'),
	};
	try {
		const loaded = await loadStores({ awaitGallery: false, vrmStorageGate: true });
		try {
			const catalogResult = await loaded.deps.settings.catalog('local.profile-manager');
			assert.equal(catalogResult.status, 'ok');
			if (catalogResult.status !== 'ok') return;
			assertBuiltinAvatarsWithoutPreviews(catalogResult.value.avatars);
			assert.equal(JSON.stringify(catalogResult.value).includes('/models/'), false);
			assert.equal(JSON.stringify(catalogResult.value).includes('blob:'), false);
			assert.equal(loaded.vrmGallery.isReady, true);
		} finally {
			await loaded.close();
		}
	} finally {
		clearStorageGate();
		browser.restore();
	}
});

test('settings.catalog does not hang when gallery storage never settles', async () => {
	const browser = installBrowser();
	(globalThis as { __vrmGalleryStorageTest?: VrmStorageGate }).__vrmGalleryStorageTest = { hang: true };
	try {
		const loaded = await loadStores({
			awaitGallery: false,
			vrmStorageGate: true,
			galleryReadyTimeoutMs: 0,
		});
		const { deps, vrmGallery, standby } = loaded;
		try {
			const modId = 'local.profile-manager';
			const catalogPromise = Promise.resolve(deps.settings.catalog(modId));
			const winner = await Promise.race([
				catalogPromise.then((value) => ({ settled: true as const, value })),
				new Promise<{ settled: false }>((resolve) => setTimeout(() => resolve({ settled: false }), 1_000)),
			]);
			assert.equal(winner.settled, true, 'settings.catalog hung while gallery storage never settled');
			if (!winner.settled) return;
			const catalogResult = winner.value;
			assert.equal(catalogResult.status, 'ok');
			if (catalogResult.status !== 'ok') return;
			assertBuiltinAvatarsWithoutPreviews(catalogResult.value.avatars);
			assert.equal(vrmGallery.isReady, false);
			const before = standby.snapshot();
			const events: Array<{ standbyChanged: boolean }> = [];
			const unsubscribe = deps.settings.subscribe(modId, (_snapshot, change) => {
				events.push({ standbyChanged: change.standbyChanged });
			});
			await vrmGallery.setModelPreview('default-vita', 'data:image/png;base64,AAAA');
			await flushTurns();
			assert.ok(events.length > 0, 'a thumbnail that arrives after the catalog deadline must still notify');
			assert.equal(events.every((event) => event.standbyChanged === false), true);
			assert.deepEqual(standby.snapshot(), before);
			const again = await deps.settings.catalog(modId);
			assert.equal(again.status, 'ok');
			if (again.status !== 'ok') return;
			const yuki = again.value.avatars.find((avatar) => avatar.id === 'default-vita');
			assert.equal(yuki?.previewUrl, 'data:image/png;base64,AAAA');
			unsubscribe();
		} finally {
			await loaded.close();
		}
	} finally {
		clearStorageGate();
		browser.restore();
	}
});
