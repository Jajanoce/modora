import assert from 'node:assert/strict';
import test from 'node:test';
import {
	connectDesktopModConversation,
	connectModConversation,
	connectModIntentListener,
	type ConversationFlags
} from './mod-conversation.ts';

const idle = { speaking: false, confirmationPending: false };
const talking = { ...idle, speaking: true };
const confirming = { ...idle, confirmationPending: true };
const payload = (id: string, text = '  exact transcript  ') => ({
	id, text, modId: 'fixture.worker', lease: 7, confidence: 0.75
});
const nextTask = () => new Promise<void>((resolve) => setImmediate(resolve));
const settle = async () => { for (let i = 0; i < 6; i++) await nextTask(); };
function deferred() {
	let resolve!: () => void;
	let reject!: (error?: unknown) => void;
	const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
	return { promise, resolve, reject };
}

function withTauriStub(label: string) {
	const calls: Array<{ cmd: string; args: Record<string, unknown> }> = [];
	const callbacks = new Map<number, (event: unknown) => void>();
	let nextCallback = 1;
	let nextEventId = 100;
	const internals = {
		metadata: { currentWindow: { label } },
		invoke: async (cmd: string, args: Record<string, unknown>) => {
			calls.push({ cmd, args });
			return cmd === 'plugin:event|listen' ? nextEventId++ : null;
		},
		transformCallback: (callback: (event: unknown) => void) => {
			const id = nextCallback++;
			callbacks.set(id, callback);
			return id;
		},
		unregisterCallback: (id: number) => { callbacks.delete(id); }
	};
	const g = globalThis as unknown as { window?: unknown };
	const previous = g.window;
	g.window = {
		__TAURI_INTERNALS__: internals,
		__TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} }
	};
	return {
		calls,
		internals,
		deliver: (handler: unknown, payload: unknown) => {
			const callback = callbacks.get(Number(handler));
			assert.ok(callback, 'registered listener callback');
			callback({ event: 'mod-host-intent', id: 1, payload });
		},
		restore: () => { g.window = previous; }
	};
}

const playbackIdentity = { playbackGeneration: 2, playbackInstance: 'mount-a' };
const speakingWithIdentity = { speaking: true, confirmationPending: false, ...playbackIdentity };
const idleWithIdentity = { speaking: false, confirmationPending: false, ...playbackIdentity };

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

function intentFixture(enabled = true) {
	const sent: string[] = [];
	let onIntent = (_payload: unknown) => {};
	let stopped = 0;
	let allowed = true;
	const listener = connectModIntentListener({
		enabled,
		listen: async (handler) => { onIntent = handler; return () => { stopped++; }; },
		canSubmit: () => allowed,
		submit: (text) => { sent.push(text); }
	});
	return { listener, sent, deliver: (value: unknown) => onIntent(value),
		allow: (value: boolean) => { allowed = value; }, stopped: () => stopped };
}

type ReportOutcome = 'resolve' | 'reject' | 'defer';

function transport(outcome: (index: number) => ReportOutcome = () => 'resolve') {
	const reports: ConversationFlags[] = [];
	const deferred: Array<{ resolve: () => void; reject: (error?: unknown) => void }> = [];
	const bridge = connectModConversation({
		enabled: true,
		listen: async () => () => {},
		report: (flags) => {
			const snapshot = { ...flags };
			const index = reports.length;
			reports.push(snapshot);
			const result = outcome(index);
			if (result === 'defer') {
				return new Promise<void>((resolve, reject) => {
					deferred.push({ resolve, reject });
				});
			}
			return result === 'reject'
				? Promise.reject(new Error(`report ${index} rejected`))
				: Promise.resolve();
		},
		canSubmit: () => true,
		submit: () => {}
	});
	return { bridge, reports, deferred };
}

const advance = async (timers: { tick: (milliseconds: number) => void }, milliseconds: number) => {
	timers.tick(milliseconds);
	await nextTask();
};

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

test('reports identity changes on true-to-true playback and preserves matching idle identity', async () => {
	const f = fixture();
	const first = { ...talking, ...playbackIdentity };
	const replacement = { ...talking, ...playbackIdentity, playbackGeneration: 3 };
	const confirming = { ...replacement, confirmationPending: true };
	const idle = { ...idleWithIdentity, playbackGeneration: 3 };
	f.bridge.update(first);
	await nextTask();
	f.bridge.update({ ...first });
	await nextTask();
	f.bridge.update(replacement);
	await nextTask();
	f.bridge.update(confirming);
	await nextTask();
	f.bridge.update(replacement);
	await nextTask();
	f.bridge.update(idle);
	await nextTask();
	assert.deepEqual(f.reports, [first, replacement, confirming, replacement, idle]);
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

test('retries a rejected snapshot with bounded exponential backoff and rearms on a later update', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const f = transport((index) => index === 0 ? 'resolve' : 'reject');

	f.bridge.update(idle);
	await nextTask();
	assert.deepEqual(f.reports, [idle], 'the default snapshot is not acknowledged before its first report');

	f.bridge.update(talking);
	await nextTask();
	assert.deepEqual(f.reports, [idle, talking], 'the first failed report is attempted immediately');

	await advance(t.mock.timers, 49);
	f.bridge.update(talking);
	await nextTask();
	assert.equal(f.reports.length, 2, 'an identical update does not bypass the active backoff');
	await advance(t.mock.timers, 1);
	assert.deepEqual(f.reports, [idle, talking, talking], 'first retry at 50 ms');

	await advance(t.mock.timers, 99);
	assert.equal(f.reports.length, 3);
	await advance(t.mock.timers, 1);
	assert.deepEqual(f.reports, [idle, talking, talking, talking], 'second retry at 150 ms');

	await advance(t.mock.timers, 199);
	assert.equal(f.reports.length, 4);
	await advance(t.mock.timers, 1);
	assert.equal(f.reports.length, 5, 'third retry at 350 ms');

	await advance(t.mock.timers, 399);
	assert.equal(f.reports.length, 5);
	await advance(t.mock.timers, 1);
	assert.equal(f.reports.length, 6, 'fourth retry at 750 ms');

	await advance(t.mock.timers, 799);
	assert.equal(f.reports.length, 6);
	await advance(t.mock.timers, 1);
	assert.equal(f.reports.length, 7, 'fifth retry at 1550 ms');

	await advance(t.mock.timers, 5000);
	assert.equal(f.reports.length, 7, 'retries stop after the fifth retry');

	f.bridge.update(talking);
	await nextTask();
	assert.equal(f.reports.length, 8, 'a later explicit update rearms after exhaustion');
	await advance(t.mock.timers, 50);
	assert.equal(f.reports.length, 9, 'the rearmed state starts a fresh retry cycle');
	f.bridge.dispose();
});

test('a materially different snapshot supersedes a blocked retry and obsolete snapshots are never retried', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const f = transport((index) => index === 0 ? 'resolve' : index === 1 ? 'reject' : 'defer');

	f.bridge.update(idle);
	await nextTask();
	f.bridge.update(talking);
	await nextTask();
	assert.deepEqual(f.reports, [idle, talking]);

	await advance(t.mock.timers, 10);
	f.bridge.update(confirming);
	await nextTask();
	assert.deepEqual(f.reports, [idle, talking, confirming], 'the newer snapshot is reported without waiting for the old backoff');

	f.deferred[0].resolve();
	await nextTask();
	await advance(t.mock.timers, 5000);
	assert.deepEqual(f.reports, [idle, talking, confirming], 'the obsolete talking snapshot is never retried');

	f.bridge.update(confirming);
	await nextTask();
	assert.equal(f.reports.length, 3, 'an acknowledged snapshot is deduplicated');
	f.bridge.dispose();
});

test('re-syncs a previously acknowledged snapshot after a rejected in-between report', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const f = transport((index) => index === 0 ? 'resolve' : index === 1 ? 'reject' : 'defer');

	f.bridge.update(idle);
	await nextTask();
	f.bridge.update(talking);
	await nextTask();
	assert.deepEqual(f.reports, [idle, talking]);

	await advance(t.mock.timers, 10);
	f.bridge.update(idle);
	await nextTask();
	assert.deepEqual(f.reports, [idle, talking, idle], 'the rejected in-between report cannot make the re-sync a no-op');

	f.deferred[0].resolve();
	await nextTask();
	await advance(t.mock.timers, 5000);
	assert.deepEqual(f.reports, [idle, talking, idle]);

	f.bridge.update(idle);
	await nextTask();
	assert.equal(f.reports.length, 3, 'the successful re-sync is acknowledged and deduplicated');
	f.bridge.dispose();
});

test('keeps one in-flight report and coalesces updates within a microtask to the latest snapshot', async () => {
	const f = transport(() => 'defer');

	f.bridge.update(idle);
	f.bridge.update(talking);
	f.bridge.update(confirming);
	await nextTask();
	assert.deepEqual(f.reports, [confirming], 'only the latest same-microtask snapshot is reported');
	assert.equal(f.deferred.length, 1);

	f.bridge.update(idle);
	f.bridge.update(talking);
	await nextTask();
	assert.deepEqual(f.reports, [confirming], 'updates do not report while one report is in flight');

	f.deferred[0].resolve();
	await nextTask();
	assert.deepEqual(f.reports, [confirming, talking], 'the latest queued snapshot is reported after the in-flight report resolves');
	assert.equal(f.deferred.length, 2);

	f.deferred[1].resolve();
	await nextTask();
	assert.deepEqual(f.reports, [confirming, talking], 'no extra report is made with no queued snapshot');
	f.bridge.dispose();
});

test('reports the latest queued snapshot after an in-flight report rejects', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const f = transport(() => 'defer');

	f.bridge.update(idle);
	await nextTask();
	assert.deepEqual(f.reports, [idle]);

	f.bridge.update(talking);
	f.bridge.update(confirming);
	await nextTask();
	assert.deepEqual(f.reports, [idle], 'no second report starts while the first is in flight');

	f.deferred[0].reject(new Error('in-flight rejection'));
	await nextTask();
	assert.deepEqual(f.reports, [idle, confirming], 'the latest queued snapshot replaces the rejected one');

	f.deferred[1].resolve();
	await nextTask();
	await advance(t.mock.timers, 5000);
	assert.deepEqual(f.reports, [idle, confirming], 'the rejected snapshot is not retried after a newer one is reported');
	f.bridge.dispose();
});

test('dispose clears busy state once and stops queued retries even when a report rejects later', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const failed = transport((index) => index === 0 ? 'resolve' : 'reject');
	failed.bridge.update(idle);
	await nextTask();
	failed.bridge.update(talking);
	await nextTask();
	assert.deepEqual(failed.reports, [idle, talking]);
	failed.bridge.dispose();
	await nextTask();
	assert.deepEqual(failed.reports, [idle, talking, idle], 'disposal clears a busy window with an idle report');
	await advance(t.mock.timers, 5000);
	assert.deepEqual(failed.reports, [idle, talking, idle], 'a disposed bridge does not retry a queued snapshot or cleanup');

	const late = transport((index) => index === 0 ? 'defer' : 'resolve');
	late.bridge.update(talking);
	await nextTask();
	assert.deepEqual(late.reports, [talking]);
	late.bridge.dispose();
	late.deferred[0].reject(new Error('late rejection'));
	await nextTask();
	await nextTask();
	assert.deepEqual(late.reports, [talking, idle], 'disposal still cleans up after an in-flight report rejects');
	await advance(t.mock.timers, 5000);
	assert.deepEqual(late.reports, [talking, idle], 'a rejection after disposal does not schedule a retry');
});

test('dispose waits for an in-flight busy report before clearing idle', async () => {
	const f = transport((index) => index === 0 ? 'defer' : 'resolve');
	f.bridge.update(talking);
	await nextTask();
	assert.deepEqual(f.reports, [talking]);
	f.bridge.update(confirming);
	f.bridge.dispose();
	assert.deepEqual(f.reports, [talking], 'cleanup does not overtake the in-flight report');
	f.deferred[0].resolve();
	await nextTask();
	await nextTask();
	assert.deepEqual(f.reports, [talking, idle], 'cleanup is ordered after the in-flight report');
});

test('overlay intent listener submits each accepted id once and never replays a guarded id', async () => {
	const f = intentFixture();
	await nextTask();
	f.deliver(payload('overlay-1'));
	f.deliver(payload('overlay-1', 'duplicate'));
	f.deliver(payload('overlay-2', 'second turn'));
	assert.deepEqual(f.sent, ['  exact transcript  ', 'second turn']);
	f.allow(false);
	f.deliver(payload('guarded'));
	f.allow(true);
	f.deliver(payload('guarded'));
	assert.deepEqual(f.sent, ['  exact transcript  ', 'second turn']);
	f.listener.dispose();
	assert.equal(f.stopped(), 1);
	f.deliver(payload('overlay-3'));
	assert.equal(f.sent.length, 2);
});

test('overlay intent listener drops malformed payloads and unavailable registration is harmless', async () => {
	const f = intentFixture();
	await nextTask();
	f.deliver({ id: 'incomplete', text: 'no provenance' });
	f.deliver({ ...payload('nan'), confidence: Number.NaN });
	assert.deepEqual(f.sent, []);
	f.listener.dispose();
	const unavailable = connectModIntentListener({
		enabled: true,
		listen: async () => { throw new Error('listener unavailable'); },
		canSubmit: () => true,
		submit: () => { assert.fail('unavailable transport submitted'); }
	});
	await nextTask();
	unavailable.dispose();
});

test('overlay intent listener in web mode never listens or submits', () => {
	let listens = 0;
	const disabled = connectModIntentListener({
		enabled: false,
		listen: async () => { listens++; return () => {}; },
		canSubmit: () => true,
		submit: () => { assert.fail('web listener submitted'); }
	});
	disabled.dispose();
	assert.equal(listens, 0);
	const desktop = connectDesktopModConversation(false, () => true, () => {
		assert.fail('web desktop listener submitted');
	});
	desktop.dispose();
});

test('desktop adapter scopes listeners to the current window and reports both windows', async () => {
	const stub = withTauriStub('main');
	try {
		const mainSent: string[] = [];
		const main = connectDesktopModConversation(true, () => true, (text) => { mainSent.push(text); });
		main.update(talking);
		await settle();
		const mainListen = stub.calls.find((call) => call.cmd === 'plugin:event|listen');
		assert.equal(mainListen?.args.event, 'mod-host-intent');
		assert.deepEqual(mainListen?.args.target, { kind: 'WebviewWindow', label: 'main' });
		const mainReport = stub.calls.find((call) => call.cmd === 'mod_host_conversation_state');
		assert.deepEqual(mainReport?.args, talking);
		stub.deliver(mainListen?.args.handler, payload('main-intent'));
		await nextTask();
		assert.deepEqual(mainSent, ['  exact transcript  ']);
		main.update(idle);
		await settle();
		main.dispose();

		stub.internals.metadata.currentWindow.label = 'overlay';
		stub.calls.length = 0;
		const overlaySent: string[] = [];
		const overlay = connectDesktopModConversation(true, () => true, (text) => { overlaySent.push(text); });
		overlay.update(confirming);
		await settle();
		const overlayListen = stub.calls.find((call) => call.cmd === 'plugin:event|listen');
		assert.equal(overlayListen?.args.event, 'mod-host-intent');
		assert.deepEqual(overlayListen?.args.target, { kind: 'WebviewWindow', label: 'overlay' });
		const overlayReport = stub.calls.find((call) => call.cmd === 'mod_host_conversation_state');
		assert.deepEqual(overlayReport?.args, confirming);
		stub.deliver(overlayListen?.args.handler, payload('overlay-intent'));
		await nextTask();
		assert.deepEqual(overlaySent, ['  exact transcript  ']);
		overlay.update(idle);
		await settle();
		overlay.dispose();
	} finally {
		stub.restore();
	}
});

test('dispose sends one idle cleanup for busy state and never retries a rejected cleanup', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const f = transport((index) => index === 0 ? 'resolve' : 'reject');
	f.bridge.update(talking);
	await nextTask();
	assert.deepEqual(f.reports, [talking]);
	f.bridge.dispose();
	await nextTask();
	assert.deepEqual(f.reports, [talking, idle]);
	await advance(t.mock.timers, 5000);
	assert.deepEqual(f.reports, [talking, idle], 'rejected cleanup is best-effort with no retry');
});

const wakeNotice = (token = 'wake-stop-1', extra: Record<string, unknown> = {}) => ({
	token,
	...playbackIdentity,
	...extra
});

function wakeTransport(options: {
	ack?: (token: string) => Promise<void>;
	stop?: () => void;
	stopIdle?: boolean;
	currentFlags?: () => ConversationFlags;
	report?: (flags: ConversationFlags, index: number) => Promise<void> | void;
} = {}) {
	const events: string[] = [];
	const reports: ConversationFlags[] = [];
	let onWake = (_payload: unknown) => {};
	let onIntent = (_payload: unknown) => {};
	let stopped = 0;
	let wakeStopped = 0;
	const bridge = connectModConversation({
		enabled: true,
		listen: async (handler) => {
			onIntent = handler;
			return () => {
				stopped++;
			};
		},
		listenWakeStop: async (handler) => {
			onWake = handler;
			return () => {
				wakeStopped++;
			};
		},
		report: async (flags) => {
			reports.push({ ...flags });
			events.push(
				!flags.speaking && !flags.confirmationPending
					? 'report:idle'
					: flags.confirmationPending
						? 'report:confirming'
						: 'report:speaking'
			);
			await options.report?.({ ...flags }, reports.length - 1);
		},
		acknowledgeWakeStop: async (token) => {
			events.push(`ack:${token}`);
			await options.ack?.(token);
		},
		stopPlayback: () => {
			events.push('stop');
			if (options.stop) options.stop();
			else if (options.stopIdle) bridge.update(idleWithIdentity);
		},
		currentFlags: options.currentFlags,
		canSubmit: () => true,
		submit: () => {}
	});
	return {
		bridge,
		events,
		reports,
		deliverWake: (payload: unknown) => onWake(payload),
		deliverIntent: (payload: unknown) => onIntent(payload),
		stopped: () => stopped,
		wakeStopped: () => wakeStopped
	};
}

async function speakingWake(options: Parameters<typeof wakeTransport>[0] = {}) {
	const f = wakeTransport(options);
	f.bridge.update(speakingWithIdentity);
	await nextTask();
	return f;
}

test('wake stop holds idle until the one acknowledgment and stops playback first', async () => {
	const ack = deferred();
	const f = await speakingWake({ ack: () => ack.promise, stopIdle: true });
	assert.deepEqual(f.reports, [speakingWithIdentity]);

	f.deliverWake(wakeNotice());
	f.deliverWake(wakeNotice());
	f.deliverWake(wakeNotice('wake-stop-2'));
	await nextTask();
	assert.deepEqual(
		f.events,
		['report:speaking', 'stop', 'ack:wake-stop-1'],
		'stop and one ack precede any idle report'
	);
	assert.deepEqual(f.reports, [speakingWithIdentity], 'idle report is held while ack is pending');

	ack.resolve();
	await settle();
	assert.deepEqual(f.events, ['report:speaking', 'stop', 'ack:wake-stop-1', 'report:idle']);
	assert.deepEqual(f.reports, [speakingWithIdentity, idleWithIdentity]);

	f.deliverWake(wakeNotice());
	await settle();
	assert.deepEqual(
		f.events,
		['report:speaking', 'stop', 'ack:wake-stop-1', 'report:idle'],
		'duplicate token never acks again'
	);
	f.bridge.dispose();
});

test('drops malformed, stale, unrelated and confirmation-pending wake notices', async () => {
	let stops = 0;
	const f = await speakingWake({
		ack: async () => {},
		stop: () => {
			stops++;
		}
	});
	for (const payload of [
		null,
		undefined,
		'wake-stop-1',
		{},
		{ ...wakeNotice(), token: '' },
		{ ...wakeNotice(), token: 4 },
		{ ...wakeNotice(), playbackGeneration: 0 },
		{ ...wakeNotice(), playbackGeneration: -1 },
		{ ...wakeNotice(), playbackGeneration: 2.5 },
		{ ...wakeNotice(), playbackGeneration: '2' },
		{ ...wakeNotice(), playbackInstance: '' },
		{ ...wakeNotice(), playbackInstance: 'has space' },
		{ ...wakeNotice(), playbackInstance: 'x'.repeat(129) },
		{ ...wakeNotice(), playbackInstance: 'non-\u00e9' }
	]) {
		f.deliverWake(payload);
	}
	f.deliverWake(wakeNotice('old', { playbackGeneration: 1 }));
	f.deliverWake(wakeNotice('other', { playbackInstance: 'mount-b' }));
	await settle();
	assert.equal(stops, 0);
	assert.equal(f.events.filter((event) => event.startsWith('ack:')).length, 0);

	for (const [update, token] of [
		[{ ...speakingWithIdentity, confirmationPending: true }, 'confirming'],
		[idleWithIdentity, 'expired']
	] as const) {
		f.bridge.update(update);
		await nextTask();
		f.deliverWake(wakeNotice(token));
		await settle();
		assert.equal(stops, 0);
		assert.equal(f.events.filter((event) => event.startsWith('ack:')).length, 0);
	}
	f.bridge.dispose();
});

test('wake stop matches the live playback identity, not only the last desired snapshot', async () => {
	const f = await speakingWake({
		ack: async () => {},
		currentFlags: () => ({ ...idleWithIdentity })
	});
	f.deliverWake(wakeNotice());
	await settle();
	assert.equal(f.events.some((event) => event === 'stop' || event.startsWith('ack:')), false);
	f.bridge.dispose();
});

test('ack rejection releases the held idle report with real flags and no retry', async () => {
	const f = await speakingWake({
		ack: async () => {
			throw new Error('E_WAKE_STOP');
		},
		stopIdle: true
	});
	f.deliverWake(wakeNotice());
	await settle();
	assert.deepEqual(f.events, ['report:speaking', 'stop', 'ack:wake-stop-1', 'report:idle']);
	assert.deepEqual(f.reports, [speakingWithIdentity, idleWithIdentity]);
	f.bridge.update({ ...speakingWithIdentity, playbackGeneration: 4 });
	await nextTask();
	assert.equal(f.reports.at(-1)?.playbackGeneration, 4);
	f.bridge.dispose();
});

test('a hung acknowledgment times out, releases real flags and ignores late settlement', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const ack = deferred();
	const f = await speakingWake({ ack: () => ack.promise, stopIdle: true });
	f.deliverWake(wakeNotice());
	await nextTask();
	assert.deepEqual(f.reports, [speakingWithIdentity], 'held before timeout');
	await advance(t.mock.timers, 5000);
	await settle();
	assert.deepEqual(f.reports, [speakingWithIdentity, idleWithIdentity], 'timeout releases real idle flags');
	ack.resolve();
	await settle();
	assert.deepEqual(f.reports, [speakingWithIdentity, idleWithIdentity], 'late acknowledgment is ignored');
	f.bridge.dispose();
});

test('teardown releases the hold, reports real flags and ignores a late acknowledgment', async () => {
	const ack = deferred();
	const f = await speakingWake({ ack: () => ack.promise, stopIdle: true });
	f.deliverWake(wakeNotice());
	await nextTask();
	assert.deepEqual(f.reports, [speakingWithIdentity]);
	f.bridge.dispose();
	await settle();
	assert.deepEqual(f.reports, [speakingWithIdentity, idleWithIdentity]);
	assert.equal(f.stopped(), 1);
	assert.equal(f.wakeStopped(), 1);
	ack.resolve();
	await settle();
	assert.deepEqual(f.reports, [speakingWithIdentity, idleWithIdentity], 'late acknowledgment after teardown is ignored');
});

test('a newer playback or confirmation supersedes a pending stop and ignores stale ack', async () => {
	const newerStates = [
		{ ...speakingWithIdentity, playbackGeneration: 3 },
		{ ...idleWithIdentity, confirmationPending: true }
	];
	for (const next of newerStates) {
		const ack = deferred();
		const f = await speakingWake({ ack: () => ack.promise, stopIdle: true });
		f.deliverWake(wakeNotice());
		await nextTask();
		assert.deepEqual(f.reports, [speakingWithIdentity], 'idle held');
		f.bridge.update(next);
		await nextTask();
		assert.deepEqual(f.reports, [speakingWithIdentity, next], 'newer state is not dropped');
		ack.resolve();
		await settle();
		assert.deepEqual(f.reports, [speakingWithIdentity, next], 'stale ack does not publish old idle');
		f.bridge.dispose();
	}
});

test('a failing stop callback does not acknowledge and leaves the bridge usable', async () => {
	let acks = 0;
	const f = await speakingWake({
		ack: async () => {
			acks++;
		},
		stop: () => {
			throw new Error('stop failed');
		}
	});
	f.deliverWake(wakeNotice());
	await settle();
	assert.equal(acks, 0);
	assert.equal(f.reports.length, 1);
	f.bridge.update(idleWithIdentity);
	await nextTask();
	assert.deepEqual(f.reports.at(-1), idleWithIdentity);
	f.bridge.dispose();
});

test('a transient confirmation during a delayed report invalidates the acknowledged wake before idle', async () => {
	const reportGate = deferred();
	const ackGate = deferred();
	const f = await speakingWake({
		ack: () => ackGate.promise,
		stopIdle: true,
		report: (_flags, index) => (index === 0 ? reportGate.promise : undefined)
	});
	f.deliverWake(wakeNotice());
	await nextTask();
	assert.deepEqual(f.events, ['report:speaking', 'stop', 'ack:wake-stop-1']);

	// Confirmation opens and closes while the report and ack responses are delayed.
	const confirming = { ...idleWithIdentity, confirmationPending: true };
	f.bridge.update(confirming);
	f.bridge.update(idleWithIdentity);
	reportGate.resolve();
	ackGate.resolve();
	await settle();

	assert.deepEqual(f.events, [
		'report:speaking',
		'stop',
		'ack:wake-stop-1',
		'report:confirming',
		'report:idle'
	]);
	assert.deepEqual(f.reports, [speakingWithIdentity, confirming, idleWithIdentity]);
	f.bridge.dispose();
});

test('a true-to-true replacement ending during a delayed report cancels the wake via its new identity', async () => {
	const reportGate = deferred();
	const ackGate = deferred();
	const f = await speakingWake({
		ack: () => ackGate.promise,
		report: (_flags, index) => (index === 0 ? reportGate.promise : undefined)
	});
	f.deliverWake(wakeNotice());
	await nextTask();
	assert.deepEqual(f.events, ['report:speaking', 'stop', 'ack:wake-stop-1']);

	// The stop callback has not published idle yet, so generation 3 replaces
	// generation 2 while speaking and ends before the delayed report completes.
	const replacement = { ...speakingWithIdentity, playbackGeneration: 3 };
	const replacementIdle = { ...idleWithIdentity, playbackGeneration: 3 };
	f.bridge.update(replacement);
	f.bridge.update(replacementIdle);
	reportGate.resolve();
	ackGate.resolve();
	await settle();

	assert.deepEqual(f.events, ['report:speaking', 'stop', 'ack:wake-stop-1', 'report:idle']);
	assert.deepEqual(f.reports, [speakingWithIdentity, replacementIdle]);
	f.bridge.dispose();
});

test('web mode never listens, reports or schedules retry work', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	let listens = 0;
	let reports = 0;
	let wakeListens = 0;
	let stops = 0;
	let acks = 0;
	const bridge = connectModConversation({
		enabled: false,
		listen: async () => { listens++; return () => {}; },
		listenWakeStop: async () => { wakeListens++; return () => {}; },
		acknowledgeWakeStop: async () => { acks++; },
		stopPlayback: () => { stops++; },
		report: async () => { reports++; },
		canSubmit: () => true,
		submit: () => {}
	});
	bridge.update(idle);
	bridge.update(talking);
	await nextTask();
	await advance(t.mock.timers, 5000);
	assert.deepEqual({ listens, reports, wakeListens, stops, acks }, { listens: 0, reports: 0, wakeListens: 0, stops: 0, acks: 0 });
	bridge.dispose();
});

test('desktop adapter scopes wake-stop notices, reports identity and acknowledges via IPC', async () => {
	const stub = withTauriStub('main');
	try {
		const identity = { playbackGeneration: 2, playbackInstance: 'mount-main' };
		const speaking = { speaking: true, confirmationPending: false, ...identity };
		const idle = { speaking: false, confirmationPending: false, ...identity };
		let stopped = 0;
		const current = { ...speaking };
		let bridge!: ReturnType<typeof connectDesktopModConversation>;
		bridge = connectDesktopModConversation(true, () => true, () => {}, {
			stopPlayback: () => {
				stopped++;
				bridge.update(idle);
			},
			currentFlags: () => current
		});
		bridge.update(speaking);
		await settle();
		const listens = stub.calls.filter((call) => call.cmd === 'plugin:event|listen');
		const intentListen = listens.find((call) => call.args.event === 'mod-host-intent');
		const wakeListen = listens.find((call) => call.args.event === 'mod-host-wake-stop');
		assert.ok(intentListen, 'intent listener registered');
		assert.ok(wakeListen, 'wake-stop listener registered');
		assert.deepEqual(intentListen?.args.target, { kind: 'WebviewWindow', label: 'main' });
		assert.deepEqual(wakeListen?.args.target, { kind: 'WebviewWindow', label: 'main' });
		const before = stub.calls.filter((call) => call.cmd === 'mod_host_conversation_state');
		assert.deepEqual(before.map((call) => call.args), [speaking]);

		stub.deliver(wakeListen?.args.handler, { token: 'wake-stop-7', ...identity });
		await settle();
		assert.equal(stopped, 1);
		const ack = stub.calls.find((call) => call.cmd === 'mod_host_wake_stop_ack');
		assert.deepEqual(ack?.args, { token: 'wake-stop-7' });
		const reports = stub.calls.filter((call) => call.cmd === 'mod_host_conversation_state');
		assert.deepEqual(reports.map((call) => call.args), [speaking, idle]);
		bridge.dispose();
	} finally {
		stub.restore();
	}
});

test('exhausted forced confirmation invalidation and disposal never emit old matching idle', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const applied: ConversationFlags[] = [];
	const rejected: ConversationFlags[] = [];
	const f = wakeTransport({
		ack: async () => {},
		stopIdle: true,
		report: async (flags) => {
			if (flags.confirmationPending) {
				rejected.push({ ...flags });
				throw new Error('forced invalidation rejected');
			}
			applied.push({ ...flags });
		}
	});
	f.bridge.update(speakingWithIdentity);
	await nextTask();
	f.deliverWake(wakeNotice());
	const confirming = { ...idleWithIdentity, confirmationPending: true };
	f.bridge.update(confirming);
	f.bridge.update(idleWithIdentity);
	await nextTask();
	assert.equal(rejected.length, 1, 'first forced invalidation attempt rejected');
	assert.deepEqual(applied, [speakingWithIdentity], 'rejected invalidation is not applied');

	for (const delay of [50, 100, 200, 400, 800]) {
		await advance(t.mock.timers, delay);
	}
	assert.equal(rejected.length, 6, 'immediate attempt plus five bounded retries');
	assert.deepEqual(
		f.reports,
		[speakingWithIdentity, ...Array.from({ length: 6 }, () => confirming)]
	);
	assert.deepEqual(f.events, [
		'report:speaking',
		'stop',
		'ack:wake-stop-1',
		...Array.from({ length: 6 }, () => 'report:confirming')
	]);
	assert.deepEqual(applied, [speakingWithIdentity], 'no invalidation or idle reached the host');

	f.bridge.dispose();
	await settle();
	await advance(t.mock.timers, 5000);
	assert.equal(f.reports.length, 7, 'disposal emits no old matching idle after failed forced invalidation');
	assert.equal(f.reports.some((flags) => !flags.speaking && !flags.confirmationPending), false);
	assert.deepEqual(applied, [speakingWithIdentity], 'old identity idle never reaches the host');
});

test('dispose during in-flight acknowledgment and forced invalidation rejection keeps old matching idle from escaping', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const applied: ConversationFlags[] = [];
	const ackGate = deferred();
	const reportGate = deferred();
	const f = wakeTransport({
		ack: () => ackGate.promise,
		stopIdle: true,
		report: async (flags) => {
			if (flags.confirmationPending) {
				await reportGate.promise;
				throw new Error('forced invalidation rejected');
			}
			applied.push({ ...flags });
		}
	});
	f.bridge.update(speakingWithIdentity);
	await nextTask();
	f.deliverWake(wakeNotice());
	const confirming = { ...idleWithIdentity, confirmationPending: true };
	f.bridge.update(confirming);
	f.bridge.update(idleWithIdentity);
	await nextTask();
	assert.deepEqual(f.events, [
		'report:speaking',
		'stop',
		'ack:wake-stop-1',
		'report:confirming'
	]);
	assert.deepEqual(applied, [speakingWithIdentity]);

	f.bridge.dispose();
	reportGate.reject(new Error('forced invalidation rejected'));
	await settle();
	assert.deepEqual(applied, [speakingWithIdentity], 'failed in-flight invalidation blocks cleanup idle');
	assert.equal(f.reports.length, 2, 'disposal emits no matching idle after failed in-flight invalidation');

	ackGate.resolve();
	await settle();
	await advance(t.mock.timers, 5000);
	assert.equal(f.reports.length, 2, 'late acknowledgment or timers never produce idle cleanup');
	assert.equal(f.reports.some((flags) => !flags.speaking && !flags.confirmationPending), false);
});

test('dispose waits for in-flight forced invalidation success before matching idle cleanup', async () => {
	const applied: ConversationFlags[] = [];
	const reportGate = deferred();
	const f = wakeTransport({
		ack: async () => {},
		stopIdle: true,
		report: async (flags) => {
			if (flags.confirmationPending) await reportGate.promise;
			applied.push({ ...flags });
		}
	});
	f.bridge.update(speakingWithIdentity);
	await nextTask();
	f.deliverWake(wakeNotice());
	const confirming = { ...idleWithIdentity, confirmationPending: true };
	f.bridge.update(confirming);
	f.bridge.update(idleWithIdentity);
	await nextTask();
	assert.deepEqual(f.events, [
		'report:speaking',
		'stop',
		'ack:wake-stop-1',
		'report:confirming'
	]);
	assert.deepEqual(applied, [speakingWithIdentity]);

	f.bridge.dispose();
	await nextTask();
	assert.deepEqual(applied, [speakingWithIdentity], 'cleanup does not overtake the in-flight invalidation');
	reportGate.resolve();
	await settle();
	assert.deepEqual(applied, [speakingWithIdentity, confirming, idleWithIdentity]);
	assert.deepEqual(f.events, [
		'report:speaking',
		'stop',
		'ack:wake-stop-1',
		'report:confirming',
		'report:idle'
	]);
});

test('a forced confirmation invalidation retry precedes matching idle after one failure', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const applied: ConversationFlags[] = [];
	let forcedAttempts = 0;
	const f = wakeTransport({
		ack: async () => {},
		stopIdle: true,
		report: async (flags) => {
			if (flags.confirmationPending) {
				forcedAttempts++;
				if (forcedAttempts === 1) throw new Error('first invalidation rejected');
				applied.push({ ...flags });
				return;
			}
			applied.push({ ...flags });
		}
	});
	f.bridge.update(speakingWithIdentity);
	await nextTask();
	f.deliverWake(wakeNotice());
	const confirming = { ...idleWithIdentity, confirmationPending: true };
	f.bridge.update(confirming);
	f.bridge.update(idleWithIdentity);
	await nextTask();
	assert.equal(forcedAttempts, 1);
	assert.deepEqual(applied, [speakingWithIdentity]);
	assert.equal(f.reports.some((flags) => !flags.speaking && !flags.confirmationPending), false);

	await advance(t.mock.timers, 50);
	assert.equal(forcedAttempts, 2);
	assert.deepEqual(applied, [speakingWithIdentity, confirming, idleWithIdentity]);
	assert.deepEqual(f.events, [
		'report:speaking',
		'stop',
		'ack:wake-stop-1',
		'report:confirming',
		'report:confirming',
		'report:idle'
	]);
	f.bridge.dispose();
});

test('desktop startup pushes the stored wake barge-in value and web mode is a no-op', async () => {
	const values = new Map<string, string>([['modora-wake-barge-in', 'true']]);
	const storage = {
		getItem: (key: string) => values.get(key) ?? null,
		setItem: (key: string, value: string) => { values.set(key, value); },
		removeItem: (key: string) => { values.delete(key); }
	};
	for (const label of ['main', 'overlay']) {
		const desktop = withTauriStub(label);
		try {
			(globalThis as unknown as { window: { localStorage?: unknown } }).window.localStorage = storage;
			const bridge = connectDesktopModConversation(true, () => true, () => {});
			await settle();
			const pushes = desktop.calls.filter((call) => call.cmd === 'mod_host_set_wake_barge_in');
			assert.deepEqual(pushes.map((call) => call.args), label === 'main' ? [{ enabled: true }] : []);
			bridge.dispose();
		} finally {
			desktop.restore();
		}
	}

	const web = withTauriStub('main');
	try {
		(globalThis as unknown as { window: { localStorage?: unknown } }).window.localStorage = storage;
		const bridge = connectDesktopModConversation(false, () => true, () => {});
		await settle();
		assert.deepEqual(web.calls, []);
		bridge.dispose();
	} finally {
		web.restore();
	}
});

test('pending startup wake barge-in sync never blocks existing desktop reporting', async () => {
	const stub = withTauriStub('main');
	const values = new Map<string, string>([['modora-wake-barge-in', 'true']]);
	let release!: () => void;
	const pending = new Promise<void>((resolve) => { release = resolve; });
	try {
		(globalThis as unknown as { window: { localStorage?: unknown } }).window.localStorage = {
			getItem: (key: string) => values.get(key) ?? null,
			setItem: (key: string, value: string) => { values.set(key, value); },
			removeItem: (key: string) => { values.delete(key); }
		};
		const baseInvoke = stub.internals.invoke;
		stub.internals.invoke = async (cmd: string, args: Record<string, unknown>) => {
			if (cmd === 'mod_host_set_wake_barge_in') {
				stub.calls.push({ cmd, args });
				await pending;
				return null;
			}
			return baseInvoke(cmd, args);
		};
		const bridge = connectDesktopModConversation(true, () => true, () => {});
		await settle();
		bridge.update(talking);
		await settle();
		const pushes = stub.calls.filter((call) => call.cmd === 'mod_host_set_wake_barge_in');
		assert.deepEqual(pushes.map((call) => call.args), [{ enabled: true }]);
		const reports = stub.calls.filter((call) => call.cmd === 'mod_host_conversation_state');
		assert.deepEqual(reports.map((call) => call.args), [talking]);
		release();
		await settle();
		bridge.dispose();
		await settle();
	} finally {
		release();
		stub.restore();
	}
});

test('startup wake barge-in sync failure never blocks existing desktop reporting', async () => {
	const stub = withTauriStub('main');
	const previousError = console.error;
	console.error = () => {};
	try {
		const values = new Map<string, string>([['modora-wake-barge-in', 'true']]);
		(globalThis as unknown as { window: { localStorage?: unknown } }).window.localStorage = {
			getItem: (key: string) => values.get(key) ?? null,
			setItem: (key: string, value: string) => { values.set(key, value); },
			removeItem: (key: string) => { values.delete(key); }
		};
		const baseInvoke = stub.internals.invoke;
		stub.internals.invoke = async (cmd: string, args: Record<string, unknown>) => {
			if (cmd === 'mod_host_set_wake_barge_in') {
				stub.calls.push({ cmd, args });
				throw new Error('unavailable');
			}
			return baseInvoke(cmd, args);
		};
		const bridge = connectDesktopModConversation(true, () => true, () => {});
		await settle();
		assert.deepEqual(
			stub.calls
				.filter((call) => call.cmd === 'mod_host_set_wake_barge_in')
				.map((call) => call.args),
			[{ enabled: true }]
		);
		bridge.update(talking);
		await settle();
		const reports = stub.calls.filter((call) => call.cmd === 'mod_host_conversation_state');
		assert.deepEqual(reports.map((call) => call.args), [talking]);
		bridge.dispose();
		await settle();
	} finally {
		console.error = previousError;
		stub.restore();
	}
});
