import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

import {
	STORAGE_FULL_MESSAGE
} from '../services/storage/quota.ts';
import {
	STORAGE_LOAD_ERROR_MESSAGE,
	STORAGE_SAVE_ERROR_MESSAGE,
	StorageUnavailableError
} from '../db/storage-health.ts';

type StorageStatusStore = typeof import('./storage-status.svelte.ts').storageStatus;

const gate = globalThis as unknown as {
	__storageStatusRetryGate?: { reject?: Error; calls?: number };
};

async function loadStore() {
	const root = fileURLToPath(new URL('../../../', import.meta.url)).replace(/\/$/, '');
	const stub = `
		export async function ensureDatabaseOpen() {
			const gate = globalThis.__storageStatusRetryGate || {};
			gate.calls = (gate.calls || 0) + 1;
			globalThis.__storageStatusRetryGate = gate;
			if (gate.reject) throw gate.reject;
		}
	`;
	const virtualId = '\0storage-status-test:db';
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
				name: 'storage-status-test-stubs',
				enforce: 'pre',
				resolveId(id) {
					if (id === '$lib/db' || id.endsWith('/src/lib/db') || id.endsWith('/src/lib/db/index.ts')) {
						return virtualId;
					}
					return null;
				},
				load(id) {
					if (id === virtualId) return stub;
					return null;
				}
			},
			svelte({ configFile: false })
		]
	});
	try {
		const { storageStatus } = (await server.ssrLoadModule('/src/lib/stores/storage-status.svelte.ts')) as {
			storageStatus: StorageStatusStore;
		};
		let closed = false;
		return {
			store: storageStatus,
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

test('storage status exposes load, save and quota failures and clears them', async () => {
	const loaded = await loadStore();
	try {
		const { store } = loaded;
		assert.equal(store.notice, null);

		store.reportStorageFailure(new StorageUnavailableError(), 'load');
		assert.equal(store.notice, STORAGE_LOAD_ERROR_MESSAGE);

		store.reportStorageFailure(new Error('write failed'), 'save');
		assert.equal(store.notice, STORAGE_SAVE_ERROR_MESSAGE);

		store.reportStorageFailure(new DOMException('full', 'QuotaExceededError'), 'save');
		assert.equal(store.notice, STORAGE_FULL_MESSAGE);

		store.clearStorageFailure();
		assert.equal(store.notice, null);
	} finally {
		await loaded.close();
	}
});

test('storage status retry clears the notice only when opening succeeds', async () => {
	const loaded = await loadStore();
	try {
		const { store } = loaded;
		gate.__storageStatusRetryGate = { calls: 0 };
		store.reportStorageFailure(new Error('read failed'), 'load');
		await store.retryStorage();
		assert.equal(store.notice, null);
		assert.equal(gate.__storageStatusRetryGate.calls, 1);

		gate.__storageStatusRetryGate = { reject: new StorageUnavailableError(), calls: 0 };
		store.reportStorageFailure(new Error('read failed'), 'load');
		await store.retryStorage();
		assert.equal(store.notice, STORAGE_LOAD_ERROR_MESSAGE);
	} finally {
		delete gate.__storageStatusRetryGate;
		await loaded.close();
	}
});
