import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureAudioContextRunning } from './audio-context.ts';

test('resumes a suspended context (WebKitGTK creates it suspended after an await)', async () => {
	let resumed = 0;
	const ctx = { state: 'suspended', resume: async () => { resumed++; } };
	await ensureAudioContextRunning(ctx);
	assert.equal(resumed, 1);
});

test('does not touch a running or closed context', async () => {
	for (const state of ['running', 'closed']) {
		let resumed = 0;
		await ensureAudioContextRunning({ state, resume: async () => { resumed++; } });
		assert.equal(resumed, 0, state);
	}
});

test('a rejected resume never throws (best effort, the meter just stays flat)', async () => {
	const ctx = { state: 'suspended', resume: async () => { throw new Error('policy'); } };
	await assert.doesNotReject(() => ensureAudioContextRunning(ctx));
});

test('a context without resume() is tolerated', async () => {
	await assert.doesNotReject(() => ensureAudioContextRunning({ state: 'suspended' } as never));
});
