import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

import { STORAGE_LOAD_ERROR_MESSAGE, STORAGE_SAVE_ERROR_MESSAGE } from '../db/storage-health.ts';

interface CharacterGate {
	loadReject?: Error;
	saveReject?: Error;
	calls: { delete: number; clear: number };
}

const globalGate = globalThis as unknown as { __characterStorageFailureGate?: CharacterGate };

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
		}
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
		}
	};
	const previous = {
		window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
		localStorage: Object.getOwnPropertyDescriptor(globalThis, 'localStorage'),
		broadcast: Object.getOwnPropertyDescriptor(globalThis, 'BroadcastChannel')
	};
	Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: fakeWindow });
	Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: storage });
	Object.defineProperty(globalThis, 'BroadcastChannel', {
		configurable: true,
		writable: true,
		value: undefined
	});
	return {
		restore() {
			if (previous.window) Object.defineProperty(globalThis, 'window', previous.window);
			else Reflect.deleteProperty(globalThis, 'window');
			if (previous.localStorage) Object.defineProperty(globalThis, 'localStorage', previous.localStorage);
			else Reflect.deleteProperty(globalThis, 'localStorage');
			if (previous.broadcast) Object.defineProperty(globalThis, 'BroadcastChannel', previous.broadcast);
			else Reflect.deleteProperty(globalThis, 'BroadcastChannel');
		}
	};
}

async function flushTurns(): Promise<void> {
	for (let i = 0; i < 10; i += 1) {
		await new Promise<void>((resolve) => setImmediate(resolve));
	}
}

async function loadCharacterStore(gate: Partial<CharacterGate> = {}) {
	const root = fileURLToPath(new URL('../../../', import.meta.url)).replace(/\/$/, '');
	globalGate.__characterStorageFailureGate = { calls: { delete: 0, clear: 0 }, ...gate };
	const characterStorageStub = `
		import { createDefaultCharacterState } from '/src/lib/engine/character-defaults.ts';
		const gate = () => globalThis.__characterStorageFailureGate;
		export async function getCharacterState() {
			const g = gate();
			if (g.loadReject) throw g.loadReject;
			return createDefaultCharacterState();
		}
		export async function saveCharacterState() {
			const g = gate();
			if (g.saveReject) throw g.saveReject;
			return 1;
		}
		export async function deleteCharacterState() {
			gate().calls.delete++;
		}
	`;
	const dbStub = `export async function ensureDatabaseOpen() {}`;
	const characterStorageId = '\0character-store-test:storage';
	const dbId = '\0character-store-test:db';
	const envId = '\0character-store-test:env';
	const server = await createServer({
		root,
		configFile: false,
		server: { middlewareMode: true, hmr: false },
		appType: 'custom',
		logLevel: 'error',
		cacheDir: '/tmp/modora-character-storage-failure-test-cache',
		resolve: { alias: [{ find: '$lib', replacement: `${root}/src/lib` }] },
		optimizeDeps: { noDiscovery: true, entries: [] },
		plugins: [
			{
				name: 'character-store-test-stubs',
				enforce: 'pre',
				resolveId(id) {
					if (id === '$app/environment') return envId;
					if (
						id === '$lib/services/storage/character' ||
						id === '$lib/services/storage/character.ts' ||
						id.endsWith('/src/lib/services/storage/character')
					) {
						return characterStorageId;
					}
					if (id === '$lib/db' || id === '$lib/db/index.ts' || id.endsWith('/src/lib/db')) {
						return dbId;
					}
					return null;
				},
				load(id) {
					if (id === envId) return 'export const browser = true;';
					if (id === characterStorageId) return characterStorageStub;
					if (id === dbId) return dbStub;
					return null;
				}
			},
			svelte({ configFile: false })
		]
	});
	try {
		const { characterStore } = (await server.ssrLoadModule('/src/lib/stores/character.svelte.ts')) as {
			characterStore: {
				loadState: () => Promise<void>;
				save: (immediate?: boolean) => Promise<void>;
				error: string | null;
			};
		};
		const { storageStatus } = (await server.ssrLoadModule(
			'/src/lib/stores/storage-status.svelte.ts'
		)) as { storageStatus: { notice: string | null } };
		await flushTurns();
		let closed = false;
		return {
			characterStore,
			storageStatus,
			gate: () => globalGate.__characterStorageFailureGate!,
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

test('a failed character save surfaces the visible storage notice and deletes nothing', async () => {
	const browser = installBrowser();
	try {
		const loaded = await loadCharacterStore();
		try {
			loaded.gate().saveReject = new Error('character save failed');
			await loaded.characterStore.save(true);
			assert.equal(loaded.storageStatus.notice, STORAGE_SAVE_ERROR_MESSAGE);
			assert.equal(loaded.gate().calls.delete, 0);
			assert.equal(loaded.gate().calls.clear, 0);
		} finally {
			await loaded.close();
		}
	} finally {
		browser.restore();
	}
});

test('a failed character load surfaces the visible storage notice', async () => {
	const browser = installBrowser();
	try {
		const loaded = await loadCharacterStore({ loadReject: new Error('character load failed') });
		try {
			assert.equal(loaded.storageStatus.notice, STORAGE_LOAD_ERROR_MESSAGE);
			assert.ok(loaded.characterStore.error);
			assert.equal(loaded.gate().calls.delete, 0);
			assert.equal(loaded.gate().calls.clear, 0);
		} finally {
			await loaded.close();
		}
	} finally {
		browser.restore();
		delete globalGate.__characterStorageFailureGate;
	}
});
