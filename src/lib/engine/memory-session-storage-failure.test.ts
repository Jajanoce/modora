import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

import { STORAGE_LOAD_ERROR_MESSAGE, STORAGE_SAVE_ERROR_MESSAGE } from '../db/storage-health.ts';

interface MemoryGate {
	saveSession?: () => Promise<number>;
	saveConversationTurn?: () => Promise<number>;
	updateSession?: () => Promise<void>;
	getConversationTurns?: () => Promise<unknown[]>;
	getSessions?: () => Promise<unknown[]>;
	calls: { delete: number; clear: number };
}

const globalGate = globalThis as unknown as { __memorySessionStorageGate?: MemoryGate };

async function loadMemorySession(gate: Partial<MemoryGate> = {}) {
	const root = fileURLToPath(new URL('../../../', import.meta.url)).replace(/\/$/, '');
	globalGate.__memorySessionStorageGate = {
		calls: { delete: 0, clear: 0 },
		...gate
	};
	const storageStub = `
		const gate = () => globalThis.__memorySessionStorageGate;
		export async function saveSession(...args) {
			const g = gate();
			if (g.saveSession) return g.saveSession(...args);
			return 1;
		}
		export async function saveConversationTurn(...args) {
			const g = gate();
			if (g.saveConversationTurn) return g.saveConversationTurn(...args);
			return 1;
		}
		export async function updateSession(...args) {
			const g = gate();
			if (g.updateSession) return g.updateSession(...args);
		}
		export async function getConversationTurns(...args) {
			const g = gate();
			if (g.getConversationTurns) return g.getConversationTurns(...args);
			return [];
		}
		export async function getSessions(...args) {
			const g = gate();
			if (g.getSessions) return g.getSessions(...args);
			return [];
		}
	`;
	const dbStub = `export async function ensureDatabaseOpen() {}`;
	const storageId = '\0memory-session-test:storage';
	const dbId = '\0memory-session-test:db';
	const server = await createServer({
		root,
		configFile: false,
		server: { middlewareMode: true, hmr: false },
		appType: 'custom',
		logLevel: 'error',
		cacheDir: '/tmp/modora-memory-session-storage-failure-test-cache',
		resolve: { alias: [{ find: '$lib', replacement: `${root}/src/lib` }] },
		optimizeDeps: { noDiscovery: true, entries: [] },
		plugins: [
			{
				name: 'memory-session-storage-failure-stubs',
				enforce: 'pre',
				resolveId(id) {
					if (
						id === '$lib/services/storage/memory' ||
						id === '$lib/services/storage/memory.ts' ||
						id.endsWith('/src/lib/services/storage/memory')
					) {
						return storageId;
					}
					if (id === '$lib/db' || id === '$lib/db/index.ts' || id.endsWith('/src/lib/db')) {
						return dbId;
					}
					return null;
				},
				load(id) {
					if (id === storageId) return storageStub;
					if (id === dbId) return dbStub;
					return null;
				}
			},
			svelte({ configFile: false })
		]
	});
	try {
		const memorySession = (await server.ssrLoadModule('/src/lib/engine/memory-session.ts')) as {
			ensureSession: () => Promise<number | undefined>;
			recordTurn: (turn: { role: 'user' | 'assistant'; content: string }) => Promise<void>;
			hydrateWorkingMemory: () => Promise<void>;
			getRecentTurns: (limit?: number) => Array<{ role: string; content: string }>;
			closeMemoryChannel: () => void;
		};
		const { storageStatus } = (await server.ssrLoadModule(
			'/src/lib/stores/storage-status.svelte.ts'
		)) as { storageStatus: { notice: string | null } };
		let closed = false;
		return {
			memorySession,
			storageStatus,
			gate: () => globalGate.__memorySessionStorageGate!,
			async close() {
				if (closed) return;
				closed = true;
				memorySession.closeMemoryChannel();
				await server.close();
			}
		};
	} catch (error) {
		await server.close();
		throw error;
	}
}

test('a failed session save surfaces the visible storage notice and clears no data', async () => {
	const loaded = await loadMemorySession({
		saveSession: async () => {
			throw new Error('save session failed');
		}
	});
	try {
		const id = await loaded.memorySession.ensureSession();
		assert.equal(id, undefined);
		assert.equal(loaded.storageStatus.notice, STORAGE_SAVE_ERROR_MESSAGE);
		assert.deepEqual(loaded.gate().calls, { delete: 0, clear: 0 });
	} finally {
		await loaded.close();
	}
});

test('a failed turn persist surfaces the visible notice but keeps the in-RAM turn', async () => {
	const loaded = await loadMemorySession({
		saveConversationTurn: async () => {
			throw new Error('turn save failed');
		}
	});
	try {
		await loaded.memorySession.recordTurn({ role: 'user', content: 'still in memory' });
		assert.equal(loaded.storageStatus.notice, STORAGE_SAVE_ERROR_MESSAGE);
		assert.equal(loaded.memorySession.getRecentTurns(1)[0]?.content, 'still in memory');
		assert.deepEqual(loaded.gate().calls, { delete: 0, clear: 0 });
	} finally {
		await loaded.close();
	}
});

test('a failed stale-session finalize surfaces the visible load notice', async () => {
	const loaded = await loadMemorySession({
		getSessions: async () => {
			throw new Error('sessions read failed');
		}
	});
	try {
		await loaded.memorySession.hydrateWorkingMemory();
		assert.equal(loaded.storageStatus.notice, STORAGE_LOAD_ERROR_MESSAGE);
		assert.deepEqual(loaded.gate().calls, { delete: 0, clear: 0 });
	} finally {
		await loaded.close();
	}
});

test('a failed working-memory load surfaces the visible load notice', async () => {
	const loaded = await loadMemorySession({
		getConversationTurns: async () => {
			throw new Error('turns read failed');
		}
	});
	try {
		await loaded.memorySession.hydrateWorkingMemory();
		assert.equal(loaded.storageStatus.notice, STORAGE_LOAD_ERROR_MESSAGE);
		assert.deepEqual(loaded.gate().calls, { delete: 0, clear: 0 });
	} finally {
		await loaded.close();
	}
});
