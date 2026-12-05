import assert from 'node:assert/strict';
import test from 'node:test';
import { connectModConversation, type ConversationFlags } from './mod-conversation.ts';

const idle = { speaking: false, confirmationPending: false };
const talking = { ...idle, speaking: true };
const confirming = { ...idle, confirmationPending: true };
const payload = (id: string, text = '  exact transcript  ') => ({
	id, text, modId: 'fixture.worker', lease: 7, confidence: 0.75
});
const nextTask = () => new Promise<void>((resolve) => setImmediate(resolve));

function fixture(enabled = true) {
	const sent: string[] = [];
	const reports: ConversationFlags[] = [];
	let onIntent = (_payload: unknown) => {};
	let stopped = 0;
	let allowed = true;
	const bridge = connectModConversation({
		enabled,
		listen: async (handler) => { onIntent = handler; return () => { stopped++; }; },
		report: async (flags) => { reports.push(flags); },
		canSubmit: () => allowed,
		submit: (text) => { sent.push(text); }
	});
	return { bridge, sent, reports, deliver: (value: unknown) => onIntent(value),
		allow: (value: boolean) => { allowed = value; }, stopped: () => stopped };
}

test('submits the exact transcript once, accepting distinct IDs without assuming order', async () => {
	const f = fixture();
	await nextTask();
	f.deliver(payload('2'));
	f.deliver(payload('2', 'duplicate'));
	f.deliver(payload('1', 'another turn'));
	assert.deepEqual(f.sent, ['  exact transcript  ', 'another turn']);
	f.bridge.dispose();
	assert.equal(f.stopped(), 1);
	f.deliver(payload('3'));
	assert.equal(f.sent.length, 2);
});

test('drops malformed or guarded intents, including duplicate delivery after the guard clears', async () => {
	const f = fixture();
	await nextTask();
	f.deliver({ id: 'incomplete', text: 'no provenance' });
	f.deliver({ ...payload('nan'), confidence: Number.NaN });
	f.allow(false);
	f.deliver(payload('pending'));
	f.allow(true);
	f.deliver(payload('pending'));
	assert.deepEqual(f.sent, []);
	f.bridge.dispose();
});

test('reports coalesced idempotent flag snapshots in order', async () => {
	const f = fixture();
	f.bridge.update(idle);
	f.bridge.update(idle);
	await nextTask();
	f.bridge.update(talking);
	f.bridge.update(confirming);
	await nextTask();
	f.bridge.update(confirming);
	await nextTask();
	f.bridge.update(idle);
	await nextTask();
	assert.deepEqual(f.reports, [idle, confirming, idle]);
	f.bridge.dispose();
});

test('web mode never loads desktop transport; unavailable IPC is harmless', async () => {
	const web = fixture(false);
	web.bridge.update(talking);
	await nextTask();
	assert.deepEqual(web.reports, []);
	web.deliver(payload('1'));
	assert.deepEqual(web.sent, []);
	web.bridge.dispose();
	const desktop = connectModConversation({
		enabled: true,
		listen: async () => { throw new Error('listener unavailable'); },
		report: async () => { throw new Error('command unavailable'); },
		canSubmit: () => true,
		submit: () => { assert.fail('unavailable transport submitted'); }
	});
	desktop.update(talking);
	await nextTask();
	desktop.dispose();
});

test('asynchronous listener registration is cleaned up even after disposal', async () => {
	let finish!: (stop: () => void) => void;
	let stops = 0;
	const registration = new Promise<() => void>((resolve) => { finish = resolve; });
	const bridge = connectModConversation({
		enabled: true,
		listen: () => registration,
		report: async () => {},
		canSubmit: () => true,
		submit: () => {}
	});
	bridge.dispose();
	finish(() => { stops++; });
	await nextTask();
	assert.equal(stops, 1);
});
