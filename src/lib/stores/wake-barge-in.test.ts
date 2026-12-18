import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

const STORAGE_KEY = 'utsuwa-wake-barge-in';
const COMMAND = 'mod_host_set_wake_barge_in';

type InvokeHandler = (cmd: string, args: Record<string, unknown>) => Promise<unknown> | unknown;

function installBrowser(options: {
	tauri?: boolean;
	stored?: string;
	localStorageThrows?: boolean;
	setItemThrows?: boolean;
	removeThrows?: boolean;
	invoke?: InvokeHandler;
} = {}) {
	const values = new Map<string, string>();
	if (options.stored !== undefined) values.set(STORAGE_KEY, options.stored);
	const storageListeners = new Set<(event: { key: string | null; newValue: string | null }) => void>();
	const invokes: Array<[string, Record<string, unknown>]> = [];
	const host = { enabled: options.stored === 'true' };
	let invokeHandler = options.invoke;
	const fakeWindow: Record<string, unknown> = {
		addEventListener(type: string, handler: (event: unknown) => void) {
			if (type === 'storage') storageListeners.add(handler as never);
		},
		removeEventListener(type: string, handler: (event: unknown) => void) {
			if (type === 'storage') storageListeners.delete(handler as never);
		}
	};
	if (options.tauri) {
		fakeWindow.__TAURI_INTERNALS__ = {
			invoke: async (cmd: string, args: Record<string, unknown>) => {
				invokes.push([cmd, args]);
				if (invokeHandler) return invokeHandler(cmd, args);
				if (cmd === COMMAND) host.enabled = args.enabled === true;
			}
		};
	}
	const storage = {
		getItem(key: string) {
			return values.get(key) ?? null;
		},
		setItem(key: string, value: string) {
			if (options.setItemThrows) throw new Error('denied');
			values.set(key, value);
		},
		removeItem(key: string) {
			if (options.removeThrows) throw new Error('denied');
			values.delete(key);
		}
	};
	if (options.localStorageThrows) {
		Object.defineProperty(fakeWindow, 'localStorage', {
			get() {
				throw new Error('denied');
			}
		});
	} else {
		fakeWindow.localStorage = storage;
	}
	const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
	const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
	Object.defineProperty(globalThis, 'window', {
		configurable: true,
		writable: true,
		value: fakeWindow
	});
	if (options.localStorageThrows) {
		Object.defineProperty(globalThis, 'localStorage', {
			configurable: true,
			get() {
				throw new Error('denied');
			}
		});
	} else {
		Object.defineProperty(globalThis, 'localStorage', {
			configurable: true,
			writable: true,
			value: storage
		});
	}
	const settle = async () => {
		for (let i = 0; i < 10; i++) await new Promise<void>((resolve) => setImmediate(resolve));
	};
	return {
		values,
		storageListeners,
		invokes,
		host,
		setInvoke(handler: InvokeHandler | undefined) {
			invokeHandler = handler;
		},
		settle,
		dispatchStorage(key: string | null, newValue: string | null) {
			if (key === null) values.clear();
			else if (newValue === null) values.delete(key);
			else values.set(key, newValue);
			for (const listener of [...storageListeners]) listener({ key, newValue });
		},
		restore() {
			if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
			else delete (globalThis as Record<string, unknown>).window;
			if (previousStorage) Object.defineProperty(globalThis, 'localStorage', previousStorage);
			else delete (globalThis as Record<string, unknown>).localStorage;
		}
	};
}

async function loadStore() {
	const root = fileURLToPath(new URL('../../../', import.meta.url)).replace(/\/$/, '');
	const stubs: Record<string, string> = {
		'$app/environment': 'export const browser = true;'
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
				name: 'wake-barge-in-test-stubs',
				enforce: 'pre',
				resolveId(id: string) {
					if (id in stubs) return '\0wake-test:' + id;
				},
				load(id: string) {
					if (id.startsWith('\0wake-test:')) return stubs[id.slice('\0wake-test:'.length)];
				}
			},
			svelte({ configFile: false })
		]
	});
	try {
		const { wakeBargeIn } = (await server.ssrLoadModule('/src/lib/stores/wake-barge-in.svelte.ts')) as {
			wakeBargeIn: {
				enabled: boolean;
				listen(): () => void;
				setEnabled(next: boolean): Promise<boolean>;
				warning: 'enable' | 'remove' | null;
			};
		};
		return { wakeBargeIn, close: () => server.close() };
	} catch (error) {
		await server.close();
		throw error;
	}
}

test('wake barge-in store defaults off, syncs storage across windows, and pushes on desktop toggle', async () => {
	const { wakeBargeIn, close } = await loadStore();
	try {
		const browser = installBrowser({ tauri: true });
		try {
			assert.equal(wakeBargeIn.enabled, false);
			const stop = wakeBargeIn.listen();
			assert.equal(wakeBargeIn.enabled, false);
			assert.equal(browser.storageListeners.size, 1);
			browser.dispatchStorage(STORAGE_KEY, 'true');
			assert.equal(wakeBargeIn.enabled, true);
			browser.dispatchStorage(STORAGE_KEY, null);
			assert.equal(wakeBargeIn.enabled, false);
			stop();
			assert.equal(browser.storageListeners.size, 0);

			assert.equal(await wakeBargeIn.setEnabled(true), true);
			assert.equal(wakeBargeIn.enabled, true);
			assert.equal(browser.values.get(STORAGE_KEY), 'true');
			assert.equal(browser.host.enabled, true);
			assert.equal(await wakeBargeIn.setEnabled(false), false);
			assert.equal(wakeBargeIn.enabled, false);
			assert.equal(browser.values.get(STORAGE_KEY), undefined);
			assert.equal(browser.host.enabled, false);
			await browser.settle();
			assert.deepEqual(browser.invokes, [
				[COMMAND, { enabled: true }],
				[COMMAND, { enabled: false }]
			]);
		} finally {
			await browser.settle();
			browser.restore();
		}

		const web = installBrowser({ tauri: false });
		try {
			assert.equal(await wakeBargeIn.setEnabled(true), true);
			assert.equal(wakeBargeIn.enabled, true);
			assert.equal(web.values.get(STORAGE_KEY), 'true');
			assert.equal(await wakeBargeIn.setEnabled(false), false);
			assert.equal(wakeBargeIn.enabled, false);
			await web.settle();
			assert.deepEqual(web.invokes, []);
		} finally {
			web.restore();
		}
	} finally {
		await close();
	}
});

test('rejected desktop disable never shows off and transient failures recover', async () => {
	const { wakeBargeIn, close } = await loadStore();
	const browser = installBrowser({ tauri: true, stored: 'true' });
	const originalError = console.error;
	console.error = () => {};
	try {
		const stop = wakeBargeIn.listen();
		assert.equal(wakeBargeIn.enabled, true);
		assert.equal(browser.host.enabled, true);
		browser.setInvoke(async (_cmd, args) => {
			if (args.enabled === false) throw new Error('host rejected disable');
			browser.host.enabled = args.enabled === true;
		});
		assert.equal(await wakeBargeIn.setEnabled(false), true);
		assert.equal(wakeBargeIn.enabled, true);
		assert.equal(browser.values.get(STORAGE_KEY), 'true');
		assert.equal(browser.host.enabled, true);

		let failOnce = true;
		browser.setInvoke(async (_cmd, args) => {
			if (args.enabled === false && failOnce) {
				failOnce = false;
				throw new Error('transient');
			}
			browser.host.enabled = args.enabled === true;
		});
		assert.equal(await wakeBargeIn.setEnabled(false), true);
		assert.equal(wakeBargeIn.enabled, true);
		assert.equal(browser.values.get(STORAGE_KEY), 'true');
		assert.equal(browser.host.enabled, true);
		assert.equal(await wakeBargeIn.setEnabled(false), false);
		assert.equal(wakeBargeIn.enabled, false);
		assert.equal(browser.values.get(STORAGE_KEY), undefined);
		assert.equal(browser.host.enabled, false);
		stop();
	} finally {
		await browser.settle();
		console.error = originalError;
		browser.restore();
		await close();
	}
});

test('rapid enable then rejected disable keeps store, host and storage consistent on', async () => {
	const { wakeBargeIn, close } = await loadStore();
	const browser = installBrowser({ tauri: true });
	const originalError = console.error;
	console.error = () => {};
	try {
		const calls: boolean[] = [];
		let signalEnableStarted!: () => void;
		const enableStarted = new Promise<void>((resolve) => { signalEnableStarted = resolve; });
		let releaseEnable!: () => void;
		const enableGate = new Promise<void>((resolve) => { releaseEnable = resolve; });
		browser.setInvoke(async (_cmd, args) => {
			const enabled = args.enabled === true;
			calls.push(enabled);
			if (!enabled) throw new Error('host rejected disable');
			signalEnableStarted();
			await enableGate;
			browser.host.enabled = true;
		});
		assert.equal(wakeBargeIn.enabled, false);
		const enabling = wakeBargeIn.setEnabled(true);
		await enableStarted;
		assert.equal(wakeBargeIn.enabled, false);
		assert.equal(browser.values.get(STORAGE_KEY), 'true');
		const disabling = wakeBargeIn.setEnabled(false);
		await new Promise<void>((resolve) => setImmediate(resolve));
		assert.deepEqual(calls, [true]);
		releaseEnable();
		const [enableResult, disableResult] = await Promise.all([enabling, disabling]);
		assert.equal(enableResult, false);
		assert.equal(disableResult, true);
		assert.equal(wakeBargeIn.enabled, true);
		assert.equal(wakeBargeIn.warning, null);
		assert.equal(browser.host.enabled, true);
		assert.equal(browser.values.get(STORAGE_KEY), 'true');
		assert.deepEqual(calls, [true, false]);
	} finally {
		await browser.settle();
		console.error = originalError;
		browser.restore();
		await close();
	}
});

test('localStorage getter failures and permanent host rejection keep the switch off', async () => {
	const { wakeBargeIn, close } = await loadStore();
	try {
		const throwing = installBrowser({ tauri: false, localStorageThrows: true });
		try {
			const stop = wakeBargeIn.listen();
			assert.equal(wakeBargeIn.enabled, false);
			assert.equal(await wakeBargeIn.setEnabled(true), false);
			assert.equal(wakeBargeIn.enabled, false);
			stop();
		} finally {
			throwing.restore();
		}
		const desktop = installBrowser({ tauri: true });
		const originalError = console.error;
		console.error = () => {};
		try {
			desktop.setInvoke(async () => {
				throw new Error('permanent');
			});
			assert.equal(await wakeBargeIn.setEnabled(true), false);
			assert.equal(wakeBargeIn.enabled, false);
			assert.equal(desktop.values.get(STORAGE_KEY), undefined);
			assert.equal(desktop.host.enabled, false);
		} finally {
			console.error = originalError;
			desktop.restore();
		}
	} finally {
		await close();
	}
});

test('failed enable save keeps the host disabled and switch off with the enable warning', async () => {
	const { wakeBargeIn, close } = await loadStore();
	const browser = installBrowser({ tauri: true, setItemThrows: true });
	try {
		wakeBargeIn.listen();
		assert.equal(await wakeBargeIn.setEnabled(true), false);
		assert.equal(wakeBargeIn.enabled, false);
		assert.equal(wakeBargeIn.warning, 'enable');
		assert.equal(browser.host.enabled, false);
		assert.deepEqual(browser.invokes, []);
		assert.equal(browser.values.get(STORAGE_KEY), undefined);
	} finally {
		browser.restore();
		await close();
	}
});

test('failed removal keeps the host off, keeps saved on, warns, and retains reactivation risk', async () => {
	const { wakeBargeIn, close } = await loadStore();
	const browser = installBrowser({ tauri: true, stored: 'true', removeThrows: true });
	try {
		wakeBargeIn.listen();
		assert.equal(await wakeBargeIn.setEnabled(false), true);
		assert.equal(wakeBargeIn.enabled, true);
		assert.equal(wakeBargeIn.warning, 'remove');
		assert.equal(browser.host.enabled, false);
		assert.equal(browser.values.get(STORAGE_KEY), 'true');
		await browser.settle();
		assert.deepEqual(browser.invokes, [[COMMAND, { enabled: false }]]);
	} finally {
		await browser.settle();
		browser.restore();
		await close();
	}
});
