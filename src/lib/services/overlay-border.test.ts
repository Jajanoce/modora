import test from 'node:test';
import assert from 'node:assert/strict';
import {
	createOverlayBorderApplier,
	createOverlayBorderClient,
	type OverlayBorderApplierDeps
} from './overlay-border.ts';

const record = (result: unknown = true, fail = false) => {
	const calls: unknown[] = [];
	return {
		calls,
		client: (isTauri: boolean) =>
			createOverlayBorderClient({
				isTauri: () => isTauri,
				invoke: async (command, args) => {
					calls.push([command, args]);
					if (fail) throw new Error('hyprctl failed');
					return result;
				}
			})
	};
};

test('outside Tauri the overlay border client does not invoke and reports not applied', async () => {
	const { calls, client } = record();
	assert.equal(await client(false)(true), false);
	assert.equal(await client(false)(false), false);
	assert.deepEqual(calls, []);
});

test('in Tauri the overlay border client invokes set_overlay_no_border with the enabled flag', async () => {
	const { calls, client } = record(true);
	assert.equal(await client(true)(true), true);
	assert.equal(await client(true)(false), true);
	assert.deepEqual(calls, [
		['set_overlay_no_border', { enabled: true }],
		['set_overlay_no_border', { enabled: false }]
	]);
});

test('an unapplied overlay border result is distinguishable for retry', async () => {
	const { calls, client } = record(false);
	assert.equal(await client(true)(true), false);
	assert.deepEqual(calls, [['set_overlay_no_border', { enabled: true }]]);
});

test('a failing overlay border invoke is caught, logged and reports not applied', async () => {
	const originalWarn = console.warn;
	const warnings: unknown[][] = [];
	console.warn = (...args: unknown[]) => warnings.push(args);
	try {
		assert.equal(await record(undefined, true).client(true)(true), false);
		assert.equal(warnings.length, 1);
	} finally {
		console.warn = originalWarn;
	}
});

function createHarness(options: {
	isTauri?: boolean;
	disabled?: boolean;
	results?: Array<boolean | Promise<boolean>>;
} = {}) {
	let disabled = options.disabled ?? false;
	const calls: boolean[] = [];
	const pendingTimers = new Map<number, { callback: () => void; delayMs: number }>();
	const clearedTimers: number[] = [];
	let nextTimer = 1;
	const results = [...(options.results ?? [true])];
	const deps: OverlayBorderApplierDeps = {
		isTauri: () => options.isTauri ?? true,
		readDisabled: () => disabled,
		apply: async (value) => {
			calls.push(value);
			const next = results.length > 1 ? results.shift()! : results[0] ?? true;
			return await next;
		},
		retryMs: 400,
		setTimer: (callback, delayMs) => {
			const id = nextTimer++;
			pendingTimers.set(id, { callback, delayMs });
			return id;
		},
		clearTimer: (handle) => {
			const id = handle as number;
			clearedTimers.push(id);
			pendingTimers.delete(id);
		}
	};
	return {
		deps,
		calls,
		pendingTimers,
		clearedTimers,
		setDisabled(value: boolean) {
			disabled = value;
		},
		fireTimer(id: number) {
			const timer = pendingTimers.get(id);
			assert.ok(timer, 'timer must be pending');
			pendingTimers.delete(id);
			timer.callback();
		}
	};
}

const flush = async () => {
	await Promise.resolve();
	await Promise.resolve();
	await new Promise((resolve) => setTimeout(resolve, 0));
};

test('mount retry reads the current setting instead of the stale mount value', async () => {
	const harness = createHarness({ disabled: false, results: [false, true] });
	const applier = createOverlayBorderApplier(harness.deps);
	applier.start();
	await flush();
	assert.deepEqual(harness.calls, [false]);
	assert.equal(harness.pendingTimers.size, 1);
	const [timerId] = [...harness.pendingTimers.keys()];
	harness.setDisabled(true);
	harness.fireTimer(timerId);
	await flush();
	assert.deepEqual(harness.calls, [false, true]);
	assert.equal(harness.pendingTimers.size, 0);

	harness.setDisabled(false);
	applier.reapply();
	await flush();
	assert.deepEqual(harness.calls, [false, true, false]);
	applier.dispose();
});

test('mount retry is skipped outside Tauri and after a successful apply', async () => {
	const outside = createHarness({ isTauri: false, results: [false] });
	const outsideApplier = createOverlayBorderApplier(outside.deps);
	outsideApplier.start();
	await flush();
	assert.deepEqual(outside.calls, [false]);
	assert.equal(outside.pendingTimers.size, 0);
	outsideApplier.dispose();

	const success = createHarness({ results: [true] });
	const successApplier = createOverlayBorderApplier(success.deps);
	successApplier.start();
	await flush();
	assert.deepEqual(success.calls, [false]);
	assert.equal(success.pendingTimers.size, 0);
	successApplier.dispose();
});

test('dispose cancels the pending retry timeout and ignores in-flight results', async () => {
	const harness = createHarness({ disabled: false, results: [false] });
	const applier = createOverlayBorderApplier(harness.deps);
	applier.start();
	await flush();
	const [timerId] = [...harness.pendingTimers.keys()];
	applier.dispose();
	assert.deepEqual(harness.clearedTimers, [timerId]);
	assert.equal(harness.pendingTimers.size, 0);

	let resolveApply!: (value: boolean) => void;
	const delayed = createHarness({
		results: [new Promise<boolean>((resolve) => { resolveApply = resolve; })]
	});
	const delayedApplier = createOverlayBorderApplier(delayed.deps);
	delayedApplier.start();
	await flush();
	delayedApplier.dispose();
	resolveApply(false);
	await flush();
	assert.deepEqual(delayed.calls, [false]);
	assert.equal(delayed.pendingTimers.size, 0);
});

test('reapply and dispose clear a scheduled retry and supersede older in-flight work', async () => {
	const harness = createHarness({ disabled: false, results: [false, true, true] });
	const applier = createOverlayBorderApplier(harness.deps);
	applier.start();
	await flush();
	assert.equal(harness.pendingTimers.size, 1);
	const [timerId] = [...harness.pendingTimers.keys()];
	applier.reapply();
	await flush();
	assert.ok(harness.clearedTimers.includes(timerId));
	assert.equal(harness.pendingTimers.size, 0);
	assert.deepEqual(harness.calls, [false, false]);

	let resolveFirst!: (value: boolean) => void;
	const overlapping = createHarness({
		results: [
			new Promise<boolean>((resolve) => { resolveFirst = resolve; }),
			true
		]
	});
	const overlappingApplier = createOverlayBorderApplier(overlapping.deps);
	overlappingApplier.start();
	await flush();
	overlappingApplier.reapply();
	await flush();
	resolveFirst(false);
	await flush();
	assert.deepEqual(overlapping.calls, [false, false]);
	assert.equal(overlapping.pendingTimers.size, 0);
	overlappingApplier.dispose();
	applier.dispose();
});
