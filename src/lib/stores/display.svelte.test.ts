import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { STORAGE_INVENTORY } from '../db/storage-inventory.ts';

type DisplayStore = typeof import('./display.svelte.ts').displayStore;
const STORAGE_KEY = STORAGE_INVENTORY.localStorage.display;

function installBrowser(initial: object) {
	const values = new Map<string, string>([[STORAGE_KEY, JSON.stringify(initial)]]);
	let writes = 0;
	const listeners = new Set<(event: unknown) => void>();
	const storage = {
		getItem(key: string) {
			return values.get(key) ?? null;
		},
		setItem(key: string, value: string) {
			assert.equal(key, STORAGE_KEY);
			values.set(key, value);
			writes++;
		}
	};
	const fakeWindow = {
		addEventListener(type: string, listener: (event: unknown) => void) {
			if (type === 'storage') listeners.add(listener);
		},
		removeEventListener(type: string, listener: (event: unknown) => void) {
			if (type === 'storage') listeners.delete(listener);
		}
	};
	const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
	const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
	Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: fakeWindow });
	Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: storage });
	return {
		values,
		get writes() {
			return writes;
		},
		dispatchStorage(key: string | null, newValue: string | null) {
			if (key === null) values.clear();
			else if (newValue === null) values.delete(key);
			else values.set(key, newValue);
			const event = { key, newValue, storageArea: storage };
			for (const listener of [...listeners]) listener(event);
		},
		restore() {
			if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
			else Reflect.deleteProperty(globalThis, 'window');
			if (previousStorage) Object.defineProperty(globalThis, 'localStorage', previousStorage);
			else Reflect.deleteProperty(globalThis, 'localStorage');
		}
	};
}

// The store uses runes, so it is compiled through the Svelte plugin.
async function loadDisplayStore() {
	const root = fileURLToPath(new URL('../../../', import.meta.url)).replace(/\/$/, '');
	const stubs: Record<string, string> = {
		'$app/environment': 'export const browser = true;',
		'scene-background-images':
			'export const findStoredBackgroundImageId = async () => null; export const loadBackgroundImage = async () => null; export const removeBackgroundImage = async () => {}; export const saveBackgroundImage = async () => {};'
	};
	const server = await createServer({
		root,
		configFile: false,
		server: { middlewareMode: true, hmr: false },
		appType: 'custom',
		logLevel: 'error',
		resolve: { alias: [{ find: '$lib', replacement: `${root}/src/lib` }] },
		optimizeDeps: { noDiscovery: true, entries: [] },
		plugins: [
			{
				name: 'display-test-stubs',
				enforce: 'pre',
				resolveId(id: string) {
					if (id in stubs && id === '$app/environment') return `\0display-test:${id}`;
					if (id.endsWith('/services/storage/scene-background-images.ts')) {
						return '\0display-test:scene-background-images';
					}
				},
				load(id: string) {
					if (id.startsWith('\0display-test:')) {
						return stubs[id.slice('\0display-test:'.length)];
					}
				}
			},
			svelte({ configFile: false })
		]
	});
	try {
		const { displayStore } = (await server.ssrLoadModule('/src/lib/stores/display.svelte.ts')) as {
			displayStore: DisplayStore;
		};
		let closed = false;
		return {
			store: displayStore,
			async close() {
				if (closed) return;
				closed = true;
				await server.close();
			}
		};
	} catch (error) {
		await server.close();
		throw error;
	}
}

const unrelated = {
	camera: { fov: 42, zoom: 1.25, height: 0.15, panX: 0.3 },
	overlayCamera: { fov: 30, zoom: 0.8, height: -0.2, panX: -0.5 },
	physicsIntensity: 0.75,
	lipSyncIntensity: 0.8,
	sceneBackground: { type: 'default' },
	typingIndicatorDelayMs: 875,
	waitToneEnabled: true,
	chatBarAlignment: 'left',
	autoHideControls: false,
	disableBackgroundBlur: false,
	disableWindowBorder: false,
	keepScreenAwake: true,
	moodExpressions: false,
	generatedMoments: false,
	sceneBackgroundImage: null,
	activeBackgroundImage: null
} as const;

const chatDefaults = {
	chatDisplayMode: 'sidebar', sidebarPosition: 'right', textRevealSpeed: 'normal', chatWindowSplit: '70-30'
} as const;

const assertStore = (store: DisplayStore, expected: object) => {
	for (const [key, value] of Object.entries(expected)) {
		assert.deepEqual(store[key as keyof DisplayStore], value, key);
	}
};

const savedShape = (expected: object) =>
	Object.fromEntries(
		Object.entries(expected).filter(
			([key]) => key !== 'sceneBackgroundImage' && key !== 'activeBackgroundImage'
		)
	);

test('Chat Display reset changes only its four fields and saves once', async () => {
	const custom = { chatDisplayMode: 'bubble', sidebarPosition: 'left', textRevealSpeed: 'off', chatWindowSplit: 'full' };
	const browser = installBrowser({ ...unrelated, ...custom });
	let close = async () => {};
	try {
		let loaded = await loadDisplayStore();
		close = loaded.close;
		assertStore(loaded.store, unrelated);
		assert.equal(browser.writes, 0);
		loaded.store.resetChatDisplayDefaults();
		assert.equal(browser.writes, 1);
		assertStore(loaded.store, { ...unrelated, ...chatDefaults });
		assert.deepEqual(JSON.parse(browser.values.get(STORAGE_KEY)!), savedShape({ ...unrelated, ...chatDefaults }));
		await close();
		loaded = await loadDisplayStore();
		close = loaded.close;
		assertStore(loaded.store, { ...unrelated, ...chatDefaults });
		assert.equal(browser.writes, 1);
	} finally {
		await close();
		browser.restore();
	}
});

test('public Chat Display setters round trip over a legacy record without rewriting it on read', async () => {
	const browser = installBrowser({ ...unrelated, chatDisplayMode: 'both' });
	let close = async () => {};
	try {
		let loaded = await loadDisplayStore();
		close = loaded.close;
		assert.equal(loaded.store.chatDisplayMode, 'sidebar');
		assert.equal(browser.writes, 0);
		loaded.store.setChatDisplayMode('bubble');
		loaded.store.setSidebarPosition('left');
		loaded.store.setTextRevealSpeed('fast');
		for (const split of ['full', '50-50', '70-30'] as const) {
			loaded.store.setChatWindowSplit(split);
			const expected = { ...unrelated, chatDisplayMode: 'bubble', sidebarPosition: 'left',
				textRevealSpeed: 'fast', chatWindowSplit: split };
			assertStore(loaded.store, expected);
			assert.deepEqual(JSON.parse(browser.values.get(STORAGE_KEY)!), savedShape(expected));
			await close();
			loaded = await loadDisplayStore();
			close = loaded.close;
			assertStore(loaded.store, expected);
		}
		assert.equal(browser.writes, 6);
	} finally {
		await close();
		browser.restore();
	}
});

test('legacy Settings reset still resets its original fields only', async () => {
	const browser = installBrowser({ ...unrelated, ...chatDefaults, chatWindowSplit: 'full', textRevealSpeed: 'fast' });
	let close = async () => {};
	try {
		let loaded = await loadDisplayStore();
		close = loaded.close;
		loaded.store.resetChatDisplay();
		const expected = { ...unrelated, ...chatDefaults, chatDisplayMode: 'bubble',
			chatWindowSplit: 'full', typingIndicatorDelayMs: 0, waitToneEnabled: false, chatBarAlignment: 'center' };
		assertStore(loaded.store, expected);
		assert.deepEqual(JSON.parse(browser.values.get(STORAGE_KEY)!), savedShape(expected));
		await close();
		loaded = await loadDisplayStore();
		close = loaded.close;
		assertStore(loaded.store, expected);
		assert.equal(browser.writes, 1);
	} finally {
		await close();
		browser.restore();
	}
});

test('setChatWindowSplit ignores invalid values without persisting them', async () => {
	const browser = installBrowser({ ...unrelated, ...chatDefaults, chatWindowSplit: '50-50' });
	let close = async () => {};
	try {
		const loaded = await loadDisplayStore();
		close = loaded.close;
		assert.equal(loaded.store.chatWindowSplit, '50-50');
		assert.equal(browser.writes, 0);
		for (const invalid of ['75-25', 'balanced', '', undefined, null, '70/30']) {
			loaded.store.setChatWindowSplit(invalid as never);
			assert.equal(loaded.store.chatWindowSplit, '50-50');
			assert.equal(browser.writes, 0);
			assert.equal(JSON.parse(browser.values.get(STORAGE_KEY)!).chatWindowSplit, '50-50');
		}
		loaded.store.setChatWindowSplit('70-30');
		assert.equal(loaded.store.chatWindowSplit, '70-30');
		assert.equal(browser.writes, 1);
		assert.equal(JSON.parse(browser.values.get(STORAGE_KEY)!).chatWindowSplit, '70-30');
	} finally {
		await close();
		browser.restore();
	}
});

test('storage events update linked windows without writing stored data', async () => {
	const browser = installBrowser({ ...unrelated, ...chatDefaults });
	let close = async () => {};
	try {
		const loaded = await loadDisplayStore();
		close = loaded.close;
		assert.equal(browser.writes, 0);
		const legacyPayload = {
			chatDisplayMode: 'bubble',
			sidebarPosition: 'left',
			textRevealSpeed: 'fast',
			camera: { panX: 0.4 }
		};
		browser.dispatchStorage(STORAGE_KEY, JSON.stringify(legacyPayload));
		assert.equal(loaded.store.chatDisplayMode, 'bubble');
		assert.equal(loaded.store.sidebarPosition, 'left');
		assert.equal(loaded.store.textRevealSpeed, 'fast');
		assert.equal(loaded.store.camera.panX, 0.4);
		assert.equal(loaded.store.chatWindowSplit, '70-30');
		assert.equal(browser.writes, 0);

		browser.dispatchStorage(
			STORAGE_KEY,
			JSON.stringify({ ...legacyPayload, chatDisplayMode: 'sidebar', chatWindowSplit: 'full' })
		);
		assert.equal(loaded.store.chatDisplayMode, 'sidebar');
		assert.equal(loaded.store.chatWindowSplit, 'full');
		assert.equal(browser.writes, 0);
	} finally {
		await close();
		browser.restore();
	}
});

test('overlay settings default off, persist, and sync live from storage events', async () => {
	const browser = installBrowser({ ...unrelated, ...chatDefaults });
	let close = async () => {};
	try {
		let loaded = await loadDisplayStore();
		close = loaded.close;
		assert.equal(loaded.store.autoHideControls, false);
		assert.equal(loaded.store.disableBackgroundBlur, false);
		assert.equal(loaded.store.disableWindowBorder, false);
		loaded.store.setAutoHideControls(true);
		loaded.store.setDisableBackgroundBlur(true);
		loaded.store.setDisableWindowBorder(true);
		assert.equal(browser.writes, 3);
		const expected = {
			...unrelated,
			...chatDefaults,
			autoHideControls: true,
			disableBackgroundBlur: true,
			disableWindowBorder: true
		};
		assert.deepEqual(JSON.parse(browser.values.get(STORAGE_KEY)!), savedShape(expected));
		await close();
		loaded = await loadDisplayStore();
		close = loaded.close;
		assertStore(loaded.store, expected);
		browser.dispatchStorage(STORAGE_KEY, JSON.stringify({ ...unrelated, ...chatDefaults }));
		assert.equal(loaded.store.autoHideControls, false);
		assert.equal(loaded.store.disableBackgroundBlur, false);
		assert.equal(loaded.store.disableWindowBorder, false);
		assert.equal(browser.writes, 3);
	} finally {
		await close();
		browser.restore();
	}
});
