import test from 'node:test';
import assert from 'node:assert/strict';
import { createOverlayBlurClient } from './overlay-blur.ts';

const record = () => {
	const calls: unknown[] = [];
	return {
		calls,
		client: (isTauri: boolean, fail = false) =>
			createOverlayBlurClient({
				isTauri: () => isTauri,
				invoke: async (command, args) => {
					calls.push([command, args]);
					if (fail) throw new Error('hyprctl failed');
				}
			})
	};
};

test('outside Tauri the overlay blur client does not invoke', async () => {
	const { calls, client } = record();
	await client(false)(true);
	await client(false)(false);
	assert.deepEqual(calls, []);
});

test('in Tauri the overlay blur client invokes set_overlay_no_blur with the enabled flag', async () => {
	const { calls, client } = record();
	await client(true)(true);
	await client(true)(false);
	assert.deepEqual(calls, [
		['set_overlay_no_blur', { enabled: true }],
		['set_overlay_no_blur', { enabled: false }]
	]);
});

test('a failing overlay blur invoke is caught and logged', async () => {
	const originalWarn = console.warn;
	const warnings: unknown[][] = [];
	console.warn = (...args: unknown[]) => warnings.push(args);
	try {
		await assert.doesNotReject(() => record().client(true, true)(true));
		assert.equal(warnings.length, 1);
	} finally {
		console.warn = originalWarn;
	}
});
