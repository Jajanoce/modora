import test from 'node:test';
import assert from 'node:assert/strict';
import { createOverlayBlurClient } from './overlay-blur.ts';

const record = (result: unknown = true, fail = false) => {
	const calls: unknown[] = [];
	return {
		calls,
		client: (isTauri: boolean) =>
			createOverlayBlurClient({
				isTauri: () => isTauri,
				invoke: async (command, args) => {
					calls.push([command, args]);
					if (fail) throw new Error('hyprctl failed');
					return result;
				}
			})
	};
};

test('outside Tauri the overlay blur client does not invoke and reports not applied', async () => {
	const { calls, client } = record();
	assert.equal(await client(false)(true), false);
	assert.equal(await client(false)(false), false);
	assert.deepEqual(calls, []);
});

test('in Tauri the overlay blur client invokes set_overlay_no_blur with the enabled flag', async () => {
	const { calls, client } = record(true);
	assert.equal(await client(true)(true), true);
	assert.equal(await client(true)(false), true);
	assert.deepEqual(calls, [
		['set_overlay_no_blur', { enabled: true }],
		['set_overlay_no_blur', { enabled: false }]
	]);
});

test('an unapplied or not-found overlay blur result is distinguishable for retry', async () => {
	const { calls, client } = record(false);
	assert.equal(await client(true)(true), false);
	assert.deepEqual(calls, [['set_overlay_no_blur', { enabled: true }]]);
});

test('a failing overlay blur invoke is caught, logged and reports not applied', async () => {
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
