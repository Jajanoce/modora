import assert from 'node:assert/strict';
import test from 'node:test';
import { isProcessView, mergeProcessView, micLabel, processActions, processLabel } from './process.ts';
import type { ProcessView } from './types.ts';

const view = (over: Partial<ProcessView> = {}): ProcessView =>
	({ state: 'stopped', mic: 'stopped', generation: 0, sequence: 1, failures: 0, lastError: null, ...over });

test('isProcessView accepts only the closed contract shape', () => {
	assert.equal(isProcessView(view()), true);
	assert.equal(isProcessView(view({ state: 'running', mic: 'tts-suspended', lastError: 'E_PONG' })), true);
	for (const bad of [null, 'x', {}, view({ state: 'paused' as never }), view({ mic: 'muted' as never }),
		view({ sequence: '1' as never }), view({ failures: -1 }), view({ lastError: 7 as never }),
		{ ...view(), generation: undefined }]) {
		assert.equal(isProcessView(bad), false, JSON.stringify(bad));
	}
});

test('the label composes paused from a running process with a paused microphone', () => {
	assert.equal(processLabel(view({ state: 'running', mic: 'paused' })), 'Paused');
	assert.equal(processLabel(view({ state: 'running', mic: 'listening' })), 'Running');
	assert.equal(processLabel(view({ state: 'stopping', mic: 'paused' })), 'Stopping');
	assert.deepEqual(
		(['stopped', 'starting', 'running', 'stopping', 'crashed', 'disabled'] as const).map((state) => processLabel(view({ state }))),
		['Stopped', 'Starting', 'Running', 'Stopping', 'Crashed', 'Disabled'],
	);
});

test('actions follow the contract: pause and resume only while running', () => {
	const none = { start: false, stop: false, pause: false, resume: false };
	assert.deepEqual(processActions(view({ state: 'stopped' })), { ...none, start: true });
	assert.deepEqual(processActions(view({ state: 'disabled' })), { ...none, start: true });
	assert.deepEqual(processActions(view({ state: 'starting' })), { ...none, stop: true });
	assert.deepEqual(processActions(view({ state: 'crashed' })), { ...none, stop: true });
	assert.deepEqual(processActions(view({ state: 'stopping' })), none);
	assert.deepEqual(processActions(view({ state: 'running', mic: 'idle' })), { ...none, stop: true, pause: true });
	assert.deepEqual(processActions(view({ state: 'running', mic: 'paused' })), { ...none, stop: true, resume: true });
});

test('merge keeps the higher sequence per mod and drops stale or repeated views', () => {
	const first = view({ sequence: 5, state: 'running' });
	const known = { 'local.a': first };
	assert.equal(mergeProcessView(known, 'local.a', view({ sequence: 4, state: 'crashed' })), known);
	assert.equal(mergeProcessView(known, 'local.a', view({ sequence: 5, state: 'crashed' })), known);
	const next = view({ sequence: 6, state: 'stopping' });
	const merged = mergeProcessView(known, 'local.a', next);
	assert.deepEqual(merged, { 'local.a': next });
	assert.deepEqual(known, { 'local.a': first });
	const other = mergeProcessView(merged, 'local.b', view({ sequence: 1 }));
	assert.deepEqual(Object.keys(other).sort(), ['local.a', 'local.b']);
	assert.equal(other['local.a'], next);
});

test('microphone labels cover every broker state in plain words', () => {
	assert.deepEqual(
		(['idle', 'listening', 'capturing', 'tts-suspended', 'paused', 'stopped'] as const).map(micLabel),
		['Idle', 'Listening', 'Capturing', 'Suspended during speech', 'Paused', 'Off'],
	);
});
