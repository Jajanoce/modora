import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

import { STORAGE_LOAD_ERROR_MESSAGE, STORAGE_SAVE_ERROR_MESSAGE } from '../db/storage-health.ts';

interface RemindersGate {
	reject?: Error;
	calls: { delete: number; clear: number };
}

const globalGate = globalThis as unknown as { __remindersStorageFailureGate?: RemindersGate };

function installRemindersBrowser() {
	const listeners = new Map<string, Set<(event: unknown) => void>>();
	const fakeDocument = {
		hidden: false,
		addEventListener(type: string, listener: (event: unknown) => void) {
			if (!listeners.has(type)) listeners.set(type, new Set());
			listeners.get(type)!.add(listener);
		},
		removeEventListener(type: string, listener: (event: unknown) => void) {
			listeners.get(type)?.delete(listener);
		}
	};
	const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
	const previousBroadcast = Object.getOwnPropertyDescriptor(globalThis, 'BroadcastChannel');
	Object.defineProperty(globalThis, 'document', {
		configurable: true,
		writable: true,
		value: fakeDocument
	});
	Object.defineProperty(globalThis, 'BroadcastChannel', {
		configurable: true,
		writable: true,
		value: undefined
	});
	return {
		restore() {
			if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
			else Reflect.deleteProperty(globalThis, 'document');
			if (previousBroadcast) Object.defineProperty(globalThis, 'BroadcastChannel', previousBroadcast);
			else Reflect.deleteProperty(globalThis, 'BroadcastChannel');
		}
	};
}

async function flushTurns(): Promise<void> {
	for (let i = 0; i < 10; i += 1) {
		await new Promise<void>((resolve) => setImmediate(resolve));
	}
}

async function loadRemindersStore(gate: Partial<RemindersGate> = {}) {
	const root = fileURLToPath(new URL('../../../', import.meta.url)).replace(/\/$/, '');
	globalGate.__remindersStorageFailureGate = { calls: { delete: 0, clear: 0 }, ...gate };
	const dbStub = `
		const gate = () => globalThis.__remindersStorageFailureGate;
		function fail() {
			const g = gate();
			if (g.reject) return Promise.reject(g.reject);
			return Promise.resolve();
		}
		function chain() {
			const result = () => fail().then(() => []);
			return {
				between() { return chain(); },
				equals() { return chain(); },
				and() { return chain(); },
				toArray() { return result(); },
				first() { return result().then((rows) => rows[0]); },
				modify() { return fail().then(() => 1); }
			};
		}
		export const db = {
			reminders: {
				where() { return chain(); },
				add() { return fail().then(() => 1); },
				get() { return fail().then(() => null); },
				delete() { gate().calls.delete++; return fail(); },
				clear() { gate().calls.clear++; return fail(); }
			}
		};
		export async function ensureDatabaseOpen() {}
		export async function runStorage(operation) { return operation(); }
	`;
	const dbId = '\0reminders-store-test:db';
	const server = await createServer({
		root,
		configFile: false,
		server: { middlewareMode: true, hmr: false },
		appType: 'custom',
		logLevel: 'error',
		cacheDir: '/tmp/modora-reminders-storage-failure-test-cache',
		resolve: { alias: [{ find: '$lib', replacement: `${root}/src/lib` }] },
		optimizeDeps: { noDiscovery: true, entries: [] },
		plugins: [
			{
				name: 'reminders-store-test-stubs',
				enforce: 'pre',
				resolveId(id) {
					if (id === '$app/environment') return '\0reminders-store-test:env';
					if (id === '$lib/db' || id === '$lib/db/index.ts' || id.endsWith('/src/lib/db')) {
						return dbId;
					}
					return null;
				},
				load(id) {
					if (id === '\0reminders-store-test:env') return 'export const browser = true;';
					if (id === dbId) return dbStub;
					return null;
				}
			},
			svelte({ configFile: false })
		]
	});
	try {
		const reminders = (await server.ssrLoadModule('/src/lib/stores/reminders.svelte.ts')) as {
			addReminder: (content: string, triggerAt: Date, sessionId: number) => Promise<unknown>;
			startPolling: () => void;
			stopPolling: () => void;
		};
		const { storageStatus } = (await server.ssrLoadModule(
			'/src/lib/stores/storage-status.svelte.ts'
		)) as { storageStatus: { notice: string | null } };
		await flushTurns();
		let closed = false;
		return {
			reminders,
			storageStatus,
			gate: () => globalGate.__remindersStorageFailureGate!,
			async close() {
				if (closed) return;
				closed = true;
				reminders.stopPolling();
				await server.close();
			}
		};
	} catch (error) {
		await server.close();
		throw error;
	}
}

test('a failed reminder save surfaces the visible storage notice and clears nothing', async () => {
	const browser = installRemindersBrowser();
	try {
		const loaded = await loadRemindersStore({ reject: new Error('reminder save failed') });
		try {
			await assert.rejects(
				loaded.reminders.addReminder('Drink water', new Date(Date.now() + 60_000), 1)
			);
			assert.equal(loaded.storageStatus.notice, STORAGE_SAVE_ERROR_MESSAGE);
			assert.equal(loaded.gate().calls.delete, 0);
			assert.equal(loaded.gate().calls.clear, 0);
		} finally {
			await loaded.close();
		}
	} finally {
		browser.restore();
		delete globalGate.__remindersStorageFailureGate;
	}
});

test('a failed reminder poll surfaces the visible storage notice', async () => {
	const browser = installRemindersBrowser();
	try {
		const loaded = await loadRemindersStore({ reject: new Error('reminder poll failed') });
		try {
			loaded.reminders.startPolling();
			await flushTurns();
			assert.equal(loaded.storageStatus.notice, STORAGE_LOAD_ERROR_MESSAGE);
			assert.equal(loaded.gate().calls.delete, 0);
			assert.equal(loaded.gate().calls.clear, 0);
		} finally {
			await loaded.close();
		}
	} finally {
		browser.restore();
		delete globalGate.__remindersStorageFailureGate;
	}
});
