import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

import {
	WAKE_BARGE_IN_COMMAND,
	WAKE_BARGE_IN_MOD_ID,
	WAKE_BARGE_IN_STORAGE_KEY,
	parseWakeBargeIn,
	persistWakeBargeIn,
	pushWakeBargeIn,
	readStoredWakeBargeIn,
	setWakeBargeIn,
	syncStoredWakeBargeIn
} from './wake-barge-in.ts';

function memoryStorage(initial: Record<string, string> = {}) {
	const values = new Map(Object.entries(initial));
	return {
		values,
		getItem(key: string) {
			return values.get(key) ?? null;
		},
		setItem(key: string, value: string) {
			values.set(key, value);
		},
		removeItem(key: string) {
			values.delete(key);
		}
	};
}

test('wake barge-in opt-in accepts only the exact stored true and defaults off', () => {
	assert.equal(WAKE_BARGE_IN_MOD_ID, 'utsuwa.wake');
	assert.equal(parseWakeBargeIn('true'), true);
	for (const raw of [undefined, null, '', 'false', 'TRUE', '1', ' true', 'true ']) {
		assert.equal(parseWakeBargeIn(raw), false, String(raw));
	}
	const storage = memoryStorage();
	assert.equal(readStoredWakeBargeIn(storage), false);
	storage.setItem(WAKE_BARGE_IN_STORAGE_KEY, 'true');
	assert.equal(readStoredWakeBargeIn(storage), true);
	storage.setItem(WAKE_BARGE_IN_STORAGE_KEY, '1');
	assert.equal(readStoredWakeBargeIn(storage), false);
	const failing = {
		getItem() {
			throw new Error('denied');
		},
		setItem() {},
		removeItem() {}
	};
	assert.equal(readStoredWakeBargeIn(failing), false);
});

test('default localStorage access is safe when window is absent or its getter throws', async () => {
	const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
	try {
		Reflect.deleteProperty(globalThis, 'window');
		assert.equal(readStoredWakeBargeIn(), false);
		assert.equal(persistWakeBargeIn(true), false);
		const fakeWindow: Record<string, unknown> = {};
		Object.defineProperty(fakeWindow, 'localStorage', {
			get() {
				throw new Error('denied');
			}
		});
		Object.defineProperty(globalThis, 'window', {
			configurable: true,
			writable: true,
			value: fakeWindow
		});
		assert.equal(readStoredWakeBargeIn(), false);
		assert.equal(persistWakeBargeIn(true), false);
		assert.equal(await setWakeBargeIn(true, false), false);
	} finally {
		if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
		else Reflect.deleteProperty(globalThis, 'window');
	}
});

test('wake barge-in persistence stores true explicitly and removes on off or invalid input', () => {
	const storage = memoryStorage();
	assert.equal(persistWakeBargeIn(true, storage), true);
	assert.equal(storage.getItem(WAKE_BARGE_IN_STORAGE_KEY), 'true');
	assert.equal(persistWakeBargeIn(false, storage), false);
	assert.equal(storage.getItem(WAKE_BARGE_IN_STORAGE_KEY), null);
	assert.equal(persistWakeBargeIn('true' as unknown as boolean, storage), false);
	assert.equal(storage.getItem(WAKE_BARGE_IN_STORAGE_KEY), null);
	const failing = {
		getItem() {
			return null;
		},
		setItem() {
			throw new Error('quota');
		},
		removeItem() {
			throw new Error('quota');
		}
	};
	assert.equal(persistWakeBargeIn(true, failing), false);
	const existing = memoryStorage({ [WAKE_BARGE_IN_STORAGE_KEY]: 'true' });
	const failingRemove = {
		getItem: existing.getItem.bind(existing),
		setItem: existing.setItem.bind(existing),
		removeItem() {
			throw new Error('quota');
		}
	};
	assert.equal(persistWakeBargeIn(false, failingRemove), true);
	assert.equal(existing.getItem(WAKE_BARGE_IN_STORAGE_KEY), 'true');
});

test('desktop host sync pushes the exact command and boolean while web is a no-op', async () => {
	const calls: Array<[string, Record<string, unknown>]> = [];
	const invoke = async (command: string, args: Record<string, unknown>) => {
		calls.push([command, args]);
	};
	assert.equal(await pushWakeBargeIn(true, true, invoke), true);
	assert.equal(await pushWakeBargeIn(false, true, invoke), true);
	assert.deepEqual(calls, [
		[WAKE_BARGE_IN_COMMAND, { enabled: true }],
		[WAKE_BARGE_IN_COMMAND, { enabled: false }]
	]);
	calls.length = 0;
	assert.equal(await pushWakeBargeIn(true, false, invoke), false);
	assert.deepEqual(calls, []);
	const consoleError = console.error;
	console.error = () => {};
	try {
		assert.equal(
			await pushWakeBargeIn(true, true, async () => {
				throw new Error('unauthorized');
			}),
			false
		);
	} finally {
		console.error = consoleError;
	}
});

test('desktop disable is confirmed only after host acceptance and rejection keeps previous state', async () => {
	const consoleError = console.error;
	console.error = () => {};
	try {
		const storage = memoryStorage({ [WAKE_BARGE_IN_STORAGE_KEY]: 'true' });
		const host = { enabled: true };
		const rejectingDisable = async (_command: string, args: Record<string, unknown>) => {
			if (args.enabled === false) throw new Error('host rejected disable');
			host.enabled = args.enabled === true;
		};
		assert.equal(await setWakeBargeIn(false, true, storage, rejectingDisable), true);
		assert.equal(storage.getItem(WAKE_BARGE_IN_STORAGE_KEY), 'true');
		assert.equal(host.enabled, true);

		let failOnce = true;
		const transientInvoke = async (_command: string, args: Record<string, unknown>) => {
			if (args.enabled === false && failOnce) {
				failOnce = false;
				throw new Error('transient');
			}
			host.enabled = args.enabled === true;
		};
		assert.equal(await setWakeBargeIn(false, true, storage, transientInvoke), true);
		assert.equal(storage.getItem(WAKE_BARGE_IN_STORAGE_KEY), 'true');
		assert.equal(host.enabled, true);
		assert.equal(await setWakeBargeIn(false, true, storage, transientInvoke), false);
		assert.equal(storage.getItem(WAKE_BARGE_IN_STORAGE_KEY), null);
		assert.equal(host.enabled, false);

		const offStorage = memoryStorage();
		const offHost = { enabled: false };
		assert.equal(
			await setWakeBargeIn(true, true, offStorage, async () => {
				throw new Error('host rejected enable');
			}),
			false
		);
		assert.equal(offStorage.getItem(WAKE_BARGE_IN_STORAGE_KEY), null);
		assert.equal(offHost.enabled, false);
	} finally {
		console.error = consoleError;
	}
});

test('startup sync is ordered before a later toggle and rejection never blocks it', async () => {
	const storage = memoryStorage({ [WAKE_BARGE_IN_STORAGE_KEY]: 'true' });
	const calls: boolean[] = [];
	let release!: () => void;
	const startupInvoke = (_command: string, args: Record<string, unknown>) => {
		calls.push(args.enabled === true);
		return new Promise<void>((resolve) => {
			release = resolve;
		});
	};
	const startup = syncStoredWakeBargeIn(true, storage, startupInvoke);
	const toggle = setWakeBargeIn(false, true, storage, async (_command, args) => {
		calls.push(args.enabled === true);
	});
	await new Promise<void>((resolve) => setImmediate(resolve));
	assert.deepEqual(calls, [true]);
	release();
	assert.equal(await startup, true);
	assert.equal(await toggle, false);
	assert.deepEqual(calls, [true, false]);
	assert.equal(storage.getItem(WAKE_BARGE_IN_STORAGE_KEY), null);

	const consoleError = console.error;
	console.error = () => {};
	try {
		const failedStorage = memoryStorage({ [WAKE_BARGE_IN_STORAGE_KEY]: 'true' });
		const failed = syncStoredWakeBargeIn(true, failedStorage, async () => {
			throw new Error('startup rejected');
		});
		const after = setWakeBargeIn(false, true, failedStorage, async () => {});
		assert.equal(await failed, false);
		assert.equal(await after, false);
		assert.equal(failedStorage.getItem(WAKE_BARGE_IN_STORAGE_KEY), null);
	} finally {
		console.error = consoleError;
	}
});

test('startup sync reads the stored value and toggle persists only after push on desktop', async () => {
	const settle = async () => {
		for (let i = 0; i < 10; i++) await new Promise<void>((resolve) => setImmediate(resolve));
	};
	const storage = memoryStorage();
	const calls: Array<[string, Record<string, unknown>]> = [];
	const invoke = async (command: string, args: Record<string, unknown>) => {
		calls.push([command, args]);
	};
	storage.setItem(WAKE_BARGE_IN_STORAGE_KEY, 'true');
	assert.equal(await syncStoredWakeBargeIn(true, storage, invoke), true);
	storage.setItem(WAKE_BARGE_IN_STORAGE_KEY, 'true');
	assert.equal(await syncStoredWakeBargeIn(false, storage, invoke), false);
	assert.deepEqual(calls, [[WAKE_BARGE_IN_COMMAND, { enabled: true }]]);

	calls.length = 0;
	storage.removeItem(WAKE_BARGE_IN_STORAGE_KEY);
	assert.equal(await setWakeBargeIn(true, true, storage, invoke), true);
	assert.equal(storage.getItem(WAKE_BARGE_IN_STORAGE_KEY), 'true');
	assert.equal(await setWakeBargeIn(false, true, storage, invoke), false);
	assert.equal(storage.getItem(WAKE_BARGE_IN_STORAGE_KEY), null);
	assert.equal(await setWakeBargeIn(true, false, storage, invoke), true);
	await settle();
	assert.deepEqual(calls, [
		[WAKE_BARGE_IN_COMMAND, { enabled: true }],
		[WAKE_BARGE_IN_COMMAND, { enabled: false }]
	]);
});

test('two-window startup vs disable share storage and host without a late overlay write', async () => {
	const overlayUrl = new URL('./wake-barge-in.ts?window=overlay', import.meta.url).href;
	const mainUrl = new URL('./wake-barge-in.ts?window=main', import.meta.url).href;
	const overlay = (await import(overlayUrl)) as typeof import('./wake-barge-in.ts');
	const main = (await import(mainUrl)) as typeof import('./wake-barge-in.ts');
	const storage = memoryStorage({ [WAKE_BARGE_IN_STORAGE_KEY]: 'true' });
	const host = { enabled: true };
	const calls: Array<{ window: string; enabled: boolean }> = [];
	let releaseOverlay!: () => void;
	const overlayGate = new Promise<void>((resolve) => {
		releaseOverlay = resolve;
	});
	const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
	const setWindowLabel = (label: string) => {
		Object.defineProperty(globalThis, 'window', {
			configurable: true,
			writable: true,
			value: { __TAURI_INTERNALS__: { metadata: { currentWindow: { label } } } }
		});
	};
	try {
		setWindowLabel('overlay');
		const overlayStartup = overlay.syncStoredWakeBargeIn(true, storage, async (_command, args) => {
			calls.push({ window: 'overlay', enabled: args.enabled === true });
			await overlayGate;
			host.enabled = args.enabled === true;
		});
		await new Promise<void>((resolve) => setImmediate(resolve));

		setWindowLabel('main');
		const toggle = await main.setWakeBargeIn(false, true, storage, async (_command, args) => {
			calls.push({ window: 'main', enabled: args.enabled === true });
			host.enabled = args.enabled === true;
		});

		releaseOverlay();
		await overlayStartup;
		assert.deepEqual(
			{ toggle, stored: storage.getItem(WAKE_BARGE_IN_STORAGE_KEY) === 'true', host: host.enabled },
			{ toggle: false, stored: false, host: false }
		);
		assert.deepEqual(calls, [{ window: 'main', enabled: false }]);
	} finally {
		releaseOverlay();
		await new Promise<void>((resolve) => setImmediate(resolve));
		if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
		else Reflect.deleteProperty(globalThis, 'window');
	}
});

test('failed enable save never opens the host gate and surfaces the enable warning', async () => {
	const failing = { ...memoryStorage(), setItem() { throw new Error('quota'); } };
	const host = { enabled: false };
	const warnings: string[] = [];
	const result = await setWakeBargeIn(true, true, failing, async (_command, args) => {
		host.enabled = args.enabled === true;
	}, (kind) => warnings.push(kind));
	assert.equal(result, false);
	assert.equal(host.enabled, false);
	assert.equal(failing.getItem(WAKE_BARGE_IN_STORAGE_KEY), null);
	assert.deepEqual(warnings, ['enable']);
});

test('failed removal keeps the host off, reports retained on, warns, and restart reactivates', async () => {
	const existing = memoryStorage({ [WAKE_BARGE_IN_STORAGE_KEY]: 'true' });
	const failingRemove = { ...existing, removeItem() { throw new Error('quota'); } };
	const host = { enabled: true };
	const calls: boolean[] = [];
	const warnings: string[] = [];
	const result = await setWakeBargeIn(false, true, failingRemove, async (_command, args) => {
		calls.push(args.enabled === true);
		host.enabled = args.enabled === true;
	}, (kind) => warnings.push(kind));
	assert.equal(result, true);
	assert.equal(host.enabled, false);
	assert.equal(failingRemove.getItem(WAKE_BARGE_IN_STORAGE_KEY), 'true');
	assert.deepEqual(warnings, ['remove']);
	await syncStoredWakeBargeIn(true, failingRemove, async (_command, args) => { host.enabled = args.enabled === true; });
	assert.equal(host.enabled, true);
	assert.deepEqual(calls, [false]);
});

test('preference operations serialize persistence and host push', async () => {
	const storage = memoryStorage({ [WAKE_BARGE_IN_STORAGE_KEY]: 'true' });
	const host = { enabled: true };
	const calls: boolean[] = [];
	let release!: () => void;
	const gate = new Promise<void>((resolve) => { release = resolve; });
	const disable = setWakeBargeIn(false, true, storage, async (_command, args) => {
		calls.push(args.enabled === true);
		await gate;
		host.enabled = args.enabled === true;
	});
	const enable = setWakeBargeIn(true, true, storage, async (_command, args) => {
		calls.push(args.enabled === true);
		host.enabled = args.enabled === true;
	});
	await new Promise<void>((resolve) => setImmediate(resolve));
	assert.deepEqual(calls, [false]);
	release();
	assert.equal(await disable, false);
	assert.equal(await enable, true);
	assert.deepEqual(calls, [false, true]);
	assert.equal(host.enabled, true);
	assert.equal(storage.getItem(WAKE_BARGE_IN_STORAGE_KEY), 'true');
});

test('queued disable rejection derives the previous state when it runs', async () => {
	const consoleError = console.error;
	console.error = () => {};
	try {
		const storage = memoryStorage();
		const host = { enabled: false };
		const calls: boolean[] = [];
		let signalEnableStarted!: () => void;
		const enableStarted = new Promise<void>((resolve) => { signalEnableStarted = resolve; });
		let releaseEnable!: () => void;
		const enableGate = new Promise<void>((resolve) => { releaseEnable = resolve; });
		const enable = setWakeBargeIn(true, true, storage, async (_command, args) => {
			calls.push(args.enabled === true);
			signalEnableStarted();
			await enableGate;
			host.enabled = true;
		});
		await enableStarted;
		const disable = setWakeBargeIn(false, true, storage, async (_command, args) => {
			calls.push(args.enabled === true);
			throw new Error('host rejected disable');
		});
		releaseEnable();
		assert.equal(await enable, true);
		assert.equal(await disable, true);
		assert.equal(host.enabled, true);
		assert.equal(storage.getItem(WAKE_BARGE_IN_STORAGE_KEY), 'true');
		assert.deepEqual(calls, [true, false]);
	} finally {
		console.error = consoleError;
	}
});

test('rejected activation rollback keeps a concurrent startup sync from pushing the temporary opt-in', async () => {
	const consoleError = console.error;
	console.error = () => {};
	try {
		const storage = memoryStorage();
		const host = { enabled: false };
		const calls: boolean[] = [];
		let signalStarted!: () => void;
		const started = new Promise<void>((resolve) => { signalStarted = resolve; });
		let release!: () => void;
		const gate = new Promise<void>((resolve) => { release = resolve; });
		const activation = setWakeBargeIn(true, true, storage, async (_command, args) => {
			calls.push(args.enabled === true);
			signalStarted();
			await gate;
			throw new Error('activation rejected');
		});
		await started;
		assert.equal(storage.getItem(WAKE_BARGE_IN_STORAGE_KEY), 'true');
		const sync = syncStoredWakeBargeIn(true, storage, async (_command, args) => {
			calls.push(args.enabled === true);
			host.enabled = args.enabled === true;
		});
		release();
		assert.equal(await activation, false);
		assert.equal(await sync, true);
		assert.equal(host.enabled, false);
		assert.equal(storage.getItem(WAKE_BARGE_IN_STORAGE_KEY), null);
		assert.deepEqual(calls, [true, false]);
	} finally {
		console.error = consoleError;
	}
});

test('both visible-text catalogs define the Wake Word card row copy without STT keys', () => {
	for (const locale of ['en', 'ja']) {
		const catalog = JSON.parse(
			readFileSync(new URL(`../../../../messages/${locale}.json`, import.meta.url), 'utf8')
		) as Record<string, string>;
		for (const key of ['wake_barge_in_label', 'wake_barge_in_desc', 'wake_barge_in_enable_unsaved', 'wake_barge_in_off_unsaved']) {
			assert.match(catalog[key] ?? '', /\S/, `${locale} ${key}`);
		}
		for (const key of ['stt_wake_barge_in_title', 'stt_wake_barge_in_label', 'stt_wake_barge_in_desc']) {
			assert.equal(catalog[key], undefined, `${locale} ${key}`);
		}
	}
});
