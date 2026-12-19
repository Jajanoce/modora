import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
	isProcessView, mergeProcessView, micLabel, processActions, processErrorMessageKey, processErrorCodes, processLabel,
} from './process.ts';
import type { ProcessView } from './types.ts';

const view = (over: Partial<ProcessView> = {}): ProcessView =>
	({ state: 'stopped', mic: 'stopped', generation: 0, sequence: 1, failures: 0, lastError: null, ...over });

const catalogs = ['en', 'ja'].map((locale) =>
	JSON.parse(readFileSync(new URL(`../../../../messages/${locale}.json`, import.meta.url), 'utf8')) as Record<string, string>);

const closedErrors = [
	'E_UNSUPPORTED', 'E_PLATFORM', 'E_ENTRY', 'E_DIGEST', 'E_TIMEOUT', 'E_WORKER_CLOSED', 'E_WORKER_BACKPRESSURE',
	'E_WORKER_CLEANUP', 'E_STORAGE', 'E_INTERNAL', 'E_PROTOCOL', 'E_CAPABILITY', 'E_SAFE_MODE', 'E_DISABLED', 'E_BUSY',
	'E_AUDIO_DEVICE', 'E_MODEL', 'E_WORKER_CRASH', 'E_WORKER_PROTOCOL', 'E_WORKER_HANDSHAKE', 'E_WORKER_CONFIG', 'E_WORKER_EXIT',
] as const;

test('every closed lastError code maps to its own translated message', () => {
	assert.deepEqual([...processErrorCodes].sort(), [...closedErrors].sort());
	const keys = closedErrors.map((code) => processErrorMessageKey(code));
	assert.equal(new Set(keys).size, closedErrors.length);
	closedErrors.forEach((code, index) => {
		const key = keys[index] as string;
		assert.notEqual(key, 'mod_host_process_error_unknown', code);
		for (const catalog of catalogs) assert.match(catalog[key] ?? '', /\S/, `${code} ${key}`);
	});
	assert.equal(processErrorMessageKey('E_WORKER_HANDSHAKE'), 'mod_host_process_error_worker_handshake');
	assert.equal(processErrorMessageKey('E_WORKER_CONFIG'), 'mod_host_process_error_worker_config');
});

test('null means no error, and an unknown or empty string gets the generic translated message', () => {
	assert.equal(processErrorMessageKey(null), null);
	const generic = processErrorMessageKey('');
	assert.equal(generic, 'mod_host_process_error_unknown');
	for (const catalog of catalogs) assert.match(catalog[generic as string] ?? '', /\S/);
	for (const unknown of ['E_UNKNOWN', 'e_timeout', 'E_TIMEOUT ', ' E_TIMEOUT', 'E_TIMEOUT\n', 'free text', '__proto__', 'constructor']) {
		assert.equal(processErrorMessageKey(unknown), generic, unknown);
	}
});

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
