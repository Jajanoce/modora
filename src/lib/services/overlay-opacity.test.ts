import test from 'node:test';
import assert from 'node:assert/strict';
import { createOverlayOpacityClient } from './overlay-opacity.ts';

const record = (result: unknown = true, fail = false) => {
	const calls: unknown[] = [];
	return {
		calls,
		client: (isTauri: boolean) =>
			createOverlayOpacityClient({
				isTauri: () => isTauri,
				invoke: async (command) => {
					calls.push(command);
					if (fail) throw new Error('hyprctl failed');
					return result;
				}
			})
	};
};

test('outside Tauri the overlay opacity client is a no-op', async () => {
	const { calls, client } = record();
	assert.equal(await client(false)(), false);
	assert.deepEqual(calls, []);
});

test('in Tauri the overlay opacity client invokes set_overlay_opaque', async () => {
	const { calls, client } = record(true);
	assert.equal(await client(true)(), true);
	assert.deepEqual(calls, ['set_overlay_opaque']);
});

test('an unapplied or not-found overlay opacity result is distinguishable for retry', async () => {
	const { calls, client } = record(false);
	assert.equal(await client(true)(), false);
	assert.deepEqual(calls, ['set_overlay_opaque']);
});

test('a failing overlay opacity invoke is caught, logged and reports not applied', async () => {
	const originalWarn = console.warn;
	const warnings: unknown[][] = [];
	console.warn = (...args: unknown[]) => warnings.push(args);
	try {
		assert.equal(await record(undefined, true).client(true)(), false);
		assert.equal(warnings.length, 1);
	} finally {
		console.warn = originalWarn;
	}
});
