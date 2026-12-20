import test from 'node:test';
import assert from 'node:assert/strict';
import {
	getPlatformWorkarounds,
	createPlatformWorkaroundsClient,
	type PlatformWorkarounds
} from './platform-workarounds.ts';

const DISABLED: PlatformWorkarounds = {
	webkitCompositing: false,
	a2dpCompatEligible: false
};

test('outside Tauri the default client returns all-false flags without invoking', async () => {
	const calls: string[] = [];
	const client = createPlatformWorkaroundsClient({
		isTauri: () => false,
		invoke: async (command) => {
			calls.push(command);
			return { webkitCompositing: true, a2dpCompatEligible: true };
		}
	});
	assert.deepEqual(await client(), DISABLED);
	assert.deepEqual(calls, []);
});

test('a missing window outside Tauri still resolves all-false flags', async () => {
	assert.deepEqual(await getPlatformWorkarounds(), DISABLED);
});

test('in Tauri it invokes platform_workarounds once and caches the flags', async () => {
	let invokes = 0;
	const client = createPlatformWorkaroundsClient({
		isTauri: () => true,
		invoke: async (command) => {
			invokes++;
			assert.equal(command, 'platform_workarounds');
			return { webkitCompositing: true, a2dpCompatEligible: false };
		}
	});
	const [first, second] = await Promise.all([client(), client()]);
	assert.deepEqual(first, { webkitCompositing: true, a2dpCompatEligible: false });
	assert.deepEqual(second, first);
	assert.deepEqual(await client(), first);
	assert.equal(invokes, 1);
});

test('a failing invoke resolves all-false flags and is not retried', async () => {
	let invokes = 0;
	const client = createPlatformWorkaroundsClient({
		isTauri: () => true,
		invoke: async () => {
			invokes++;
			throw new Error('ipc down');
		}
	});
	assert.deepEqual(await client(), DISABLED);
	assert.deepEqual(await client(), DISABLED);
	assert.equal(invokes, 1);
});

test('malformed invoke payloads become all-false flags', async () => {
	const client = createPlatformWorkaroundsClient({
		isTauri: () => true,
		invoke: async () => ({ webkitCompositing: 'yes', a2dpCompatEligible: 1 })
	});
	assert.deepEqual(await client(), DISABLED);
});

test('outside Tauri a test override forces both flag branches', async () => {
	const client = createPlatformWorkaroundsClient({
		isTauri: () => false,
		invoke: async () => DISABLED,
		testOverride: () => ({ webkitCompositing: true, a2dpCompatEligible: false })
	});
	assert.deepEqual(await client(), { webkitCompositing: true, a2dpCompatEligible: false });

	const partial = createPlatformWorkaroundsClient({
		isTauri: () => false,
		invoke: async () => DISABLED,
		testOverride: () => ({ a2dpCompatEligible: true })
	});
	assert.deepEqual(await partial(), { webkitCompositing: false, a2dpCompatEligible: true });
});

test('the test override is ignored inside Tauri', async () => {
	const client = createPlatformWorkaroundsClient({
		isTauri: () => true,
		invoke: async () => DISABLED,
		testOverride: () => ({ webkitCompositing: true, a2dpCompatEligible: true })
	});
	assert.deepEqual(await client(), DISABLED);
});
