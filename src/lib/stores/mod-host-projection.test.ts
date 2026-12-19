import assert from 'node:assert/strict';
import test from 'node:test';
import type { ModHostResult } from '../services/mod-host/client.ts';
import type { BubbleMode, BubbleProjection } from '../services/mod-host/types.ts';
import { createModHostProjection } from './mod-host-projection.ts';

type Pending = {
	promise: Promise<ModHostResult<BubbleProjection>>;
	resolve: (result: ModHostResult<BubbleProjection>) => void;
};

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => { resolve = done; });
	return { promise, resolve };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

type FakeClock = {
	timers: {
		set: (onTimeout: () => void, ms: number) => unknown;
		clear: (handle: unknown) => void;
	};
	/** Runs the armed deadlines; a deadline armed by the callback stays armed. */
	fire: () => void;
	get pending(): number;
	get deadlines(): number[];
};

/** Lets a test decide when a read deadline elapses instead of waiting on wall time. */
function fakeClock(): FakeClock {
	const handlers = new Map<number, () => void>();
	const deadlines: number[] = [];
	let next = 0;
	return {
		timers: {
			set(onTimeout, ms) {
				const handle = ++next;
				handlers.set(handle, onTimeout);
				deadlines.push(ms);
				return handle;
			},
			clear(handle) {
				handlers.delete(handle as number);
			}
		},
		fire() {
			const armed = [...handlers.values()];
			handlers.clear();
			for (const onTimeout of armed) onTimeout();
		},
		get pending() {
			return handlers.size;
		},
		get deadlines() {
			return deadlines;
		}
	};
}

function projectionValue(revision: number, mode: BubbleMode = 'observe'): BubbleProjection {
	return { revision, bubble: { owner: 'local.bubble-control', mode } };
}

function harness(options: { timeoutMs?: number } = {}) {
	const reads: Pending[] = [];
	const subscription = deferred<() => void>();
	const published: (BubbleProjection | null)[] = [];
	const clock = fakeClock();
	let onRevision: (revision: number) => void = () => {};
	let onFocus: () => void = () => {};
	let unlistened = 0;
	let focusRemoved = 0;
	let readFailure: 'reject' | 'throw' | null = null;
	let readCalls = 0;
	const controller = createModHostProjection({
		client: {
			projection() {
				readCalls++;
				if (readFailure === 'throw') throw new Error('synchronous read failure');
				if (readFailure === 'reject') return Promise.reject(new Error('read failure'));
				const read = deferred<ModHostResult<BubbleProjection>>();
				reads.push(read);
				return read.promise;
			}
		},
		listen(handler) { onRevision = handler; return subscription.promise; },
		onFocus(handler) { onFocus = handler; return () => { focusRemoved++; }; },
		publish(value) { published.push(value); },
		// The fake clock keeps every deadline under the test's control and off wall time.
		timeoutMs: options.timeoutMs ?? 30_000,
		timers: clock.timers
	});
	return {
		controller,
		reads,
		published,
		get exposed() { return published.length > 0 ? published[published.length - 1] : null; },
		get readCalls() { return readCalls; },
		get timerCount() { return clock.pending; },
		get deadlines() { return clock.deadlines; },
		setReadFailure(mode: 'reject' | 'throw' | null) { readFailure = mode; },
		attach() { subscription.resolve(() => { unlistened++; }); },
		reply(index: number, revision: number, mode?: BubbleMode) {
			reads[index].resolve({ status: 'ok', value: projectionValue(revision, mode) });
		},
		replyValue(index: number, value: BubbleProjection) {
			reads[index].resolve({ status: 'ok', value });
		},
		expireRead() { clock.fire(); },
		fail(index: number, status: 'error' | 'unavailable' = 'error') {
			reads[index].resolve(status === 'error' ? { status: 'error', code: 'E_STORAGE' } : { status: 'unavailable' });
		},
		invalidate: (revision: number) => onRevision(revision),
		focus: () => onFocus(),
		cleanups: () => ({ unlistened, focusRemoved })
	};
}

test('loads at startup, refreshes on a greater event or on focus and ignores the rest', async () => {
	const h = harness();
	h.controller.start();
	assert.equal(h.readCalls, 1);
	h.attach();
	await flush();
	h.reply(0, 4);
	await flush();
	h.reply(1, 4);
	await flush();
	assert.deepEqual(h.published.map((value) => value?.revision), [4]);
	h.invalidate(4);
	h.invalidate(3);
	assert.equal(h.readCalls, 2);
	h.focus();
	assert.equal(h.readCalls, 3);
	h.reply(2, 4);
	await flush();
	h.invalidate(5);
	assert.equal(h.readCalls, 4);
	h.reply(3, 5, 'hide-when-present');
	await flush();
	assert.deepEqual(h.published.map((value) => value?.revision), [4, 5]);
	h.controller.stop();
});

test('stale replies never win, clear a superseded policy and coalesce the follow-up', async () => {
	const h = harness();
	h.controller.start();
	h.attach();
	await flush();
	h.reply(0, 6, 'hide-when-present');
	await flush();
	h.reply(1, 6);
	await flush();
	h.focus();
	h.reply(2, 3);
	await flush();
	assert.deepEqual(h.published.map((value) => value?.revision), [6]);
	h.focus();
	h.invalidate(9);
	h.reply(3, 6, 'hide-when-present');
	await flush();
	assert.deepEqual(h.published.map((value) => value?.revision ?? null), [6, null]);
	h.reply(4, 9, 'hide-when-present');
	await flush();
	assert.deepEqual(h.published.map((value) => value?.revision ?? null), [6, null, 9]);
	assert.equal(h.readCalls, 5);
	h.controller.stop();
});

test('reads fail open without throwing, keep a covering projection and recover', async () => {
	const h = harness();
	h.controller.start();
	h.attach();
	await flush();
	h.fail(0, 'error');
	await flush();
	h.fail(1, 'unavailable');
	await flush();
	assert.equal(h.exposed, null);
	h.setReadFailure('reject');
	h.focus();
	await flush();
	h.setReadFailure('throw');
	h.focus();
	await flush();
	assert.equal(h.exposed, null);
	h.setReadFailure(null);
	h.focus();
	h.reply(2, 8, 'hide-when-present');
	await flush();
	assert.deepEqual(h.published.map((value) => value?.revision), [8]);
	// A failed focus read cannot disprove a projection that covers every known revision.
	h.setReadFailure('throw');
	h.focus();
	await flush();
	assert.deepEqual(h.published.map((value) => value?.revision), [8]);
	// A failed refresh for a newer announced revision must expose null instead.
	h.setReadFailure(null);
	h.invalidate(9);
	h.fail(3);
	await flush();
	assert.deepEqual(h.published.map((value) => value?.revision ?? null), [8, null]);
	h.focus();
	h.reply(4, 9, 'hide-when-present');
	await flush();
	assert.deepEqual(h.published.map((value) => value?.revision ?? null), [8, null, 9]);
	h.controller.stop();
});

test('stop is idempotent, unsubscribes everything and discards late work', async () => {
	const h = harness();
	h.controller.start();
	h.controller.stop();
	h.controller.stop();
	h.attach();
	h.reply(0, 1);
	await flush();
	assert.deepEqual(h.published, []);
	assert.deepEqual(h.cleanups(), { unlistened: 1, focusRemoved: 1 });
	h.invalidate(2);
	h.focus();
	h.controller.start();
	assert.equal(h.readCalls, 1);
	assert.deepEqual(h.published, []);
});

test('a failed event subscription still reads at startup and on focus', async () => {
	const reads: Pending[] = [];
	const published: (BubbleProjection | null)[] = [];
	let focus: () => void = () => {};
	const controller = createModHostProjection({
		client: {
			projection() {
				const read = deferred<ModHostResult<BubbleProjection>>();
				reads.push(read);
				return read.promise;
			}
		},
		listen: () => Promise.reject(new Error('event IPC unavailable')),
		onFocus(handler) { focus = handler; return () => {}; },
		publish(value) { published.push(value); }
	});
	controller.start();
	await flush();
	assert.equal(reads.length, 1);
	reads[0].resolve({ status: 'ok', value: projectionValue(2) });
	await flush();
	focus();
	reads[1].resolve({ status: 'ok', value: projectionValue(4) });
	await flush();
	assert.deepEqual(published.map((value) => value?.revision), [2, 4]);
	controller.stop();
});

test('the controller only ever calls projection() on the client', async () => {
	const calls: string[] = [];
	const reads: Pending[] = [];
	const forbidden = (name: string) => () => { calls.push(name); throw new Error(`${name} is not a projection read`); };
	const client = {
		projection() {
			calls.push('projection');
			const read = deferred<ModHostResult<BubbleProjection>>();
			reads.push(read);
			return read.promise;
		},
		getSnapshot: forbidden('mod_host_get_snapshot'),
		list: forbidden('mod_host_list'),
		activate: forbidden('mod_host_activate')
	};
	let focus: () => void = () => {};
	const controller = createModHostProjection({
		client,
		listen: () => new Promise<() => void>(() => {}),
		onFocus(handler) { focus = handler; return () => {}; },
		publish() {}
	});
	controller.start();
	focus();
	await flush();
	reads[0].resolve({ status: 'ok', value: projectionValue(1) });
	await flush();
	reads[1].resolve({ status: 'unavailable' });
	await flush();
	controller.stop();
	assert.deepEqual(calls, ['projection', 'projection']);
});

test('a greater announcement withdraws a held hide policy before the refresh answers', async () => {
	const h = harness();
	h.controller.start();
	h.attach();
	await flush();
	h.reply(0, 6, 'hide-when-present');
	await flush();
	// Nothing is withdrawn before the announcement: revision 6 is current.
	assert.equal(h.exposed?.revision, 6);
	h.invalidate(7);
	// The obsolete policy could still hide the bubble, so it is withdrawn at once.
	assert.equal(h.exposed, null);
	h.reply(1, 7, 'hide-when-present');
	await flush();
	// The covering read republishes the new policy normally.
	assert.deepEqual(h.published.map((value) => value?.revision ?? null), [6, null, 7]);
	h.controller.stop();
});

test('a held policy that cannot suppress is not withdrawn while the refresh is pending', async () => {
	const policies: BubbleProjection[] = [
		projectionValue(3, 'observe'),
		projectionValue(3, 'show-normal'),
		{ revision: 3, bubble: { owner: null, mode: 'hide-when-present' } }
	];
	for (const policy of policies) {
		const h = harness();
		h.controller.start();
		h.attach();
		await flush();
		h.replyValue(0, policy);
		await flush();
		assert.deepEqual(h.published.map((value) => value?.revision ?? null), [3]);
		h.invalidate(4);
		// It cannot hide anything, so there is nothing to withdraw and no churn.
		assert.deepEqual(h.published.map((value) => value?.revision ?? null), [3]);
		h.reply(1, 4);
		await flush();
		assert.deepEqual(h.published.map((value) => value?.revision ?? null), [3, 4]);
		h.controller.stop();
	}
});

test('the withdrawal also happens when the greater revision arrives during a read', async () => {
	const h = harness();
	h.controller.start();
	h.attach();
	await flush();
	h.reply(0, 5, 'hide-when-present');
	await flush();
	// The subscription re-read is still pending when the next revision lands.
	assert.equal(h.readCalls, 2);
	h.focus();
	h.invalidate(6);
	assert.equal(h.exposed, null);
	h.reply(1, 5, 'hide-when-present');
	await flush();
	// The in-flight read is stale and cannot republish; its follow-up read can.
	assert.equal(h.exposed, null);
	assert.equal(h.readCalls, 3);
	h.reply(2, 6, 'hide-when-present');
	await flush();
	assert.deepEqual(h.published.map((value) => value?.revision ?? null), [5, null, 6]);
	h.controller.stop();
});

test('a stalled read is abandoned at its deadline and its late reply is discarded', async () => {
	const h = harness({ timeoutMs: 2_000 });
	h.controller.start();
	h.attach();
	await flush();
	h.reply(0, 3, 'hide-when-present');
	await flush();
	h.focus();
	assert.equal(h.readCalls, 2);
	assert.deepEqual(h.deadlines, [2_000, 2_000]);
	h.expireRead();
	// Nothing newer was announced, so the held policy still covers every revision.
	assert.equal(h.exposed?.revision, 3);
	h.reply(1, 9, 'hide-when-present');
	await flush();
	// The expired reply is dropped, so it also never moves the accepted revision.
	assert.equal(h.exposed?.revision, 3);
	h.focus();
	assert.equal(h.readCalls, 3);
	h.reply(2, 4, 'hide-when-present');
	await flush();
	assert.deepEqual(h.published.map((value) => value?.revision ?? null), [3, 4]);
	h.controller.stop();
});

test('a timed-out read fails open when the held policy no longer covers the announcement', async () => {
	const h = harness({ timeoutMs: 2_000 });
	h.controller.start();
	h.attach();
	await flush();
	h.reply(0, 3, 'observe');
	await flush();
	h.invalidate(4);
	// It cannot suppress, so the announcement leaves it published.
	assert.deepEqual(h.published.map((value) => value?.revision ?? null), [3]);
	h.expireRead();
	// The deadline fails open: the held revision cannot confirm the announced one.
	assert.deepEqual(h.published.map((value) => value?.revision ?? null), [3, null]);
	// Releasing the read slot started the read queued by the announcement.
	assert.equal(h.readCalls, 3);
	h.reply(1, 9, 'observe');
	await flush();
	assert.deepEqual(h.published.map((value) => value?.revision ?? null), [3, null]);
	h.focus();
	h.reply(2, 4, 'hide-when-present');
	await flush();
	assert.deepEqual(h.published.map((value) => value?.revision ?? null), [3, null, 4]);
	h.controller.stop();
});

test('the read deadline is cleared on settle and on stop, and nothing publishes after stop', async () => {
	const h = harness();
	h.controller.start();
	assert.equal(h.timerCount, 1);
	h.reply(0, 1);
	await flush();
	assert.equal(h.timerCount, 0);
	assert.deepEqual(h.published.map((value) => value?.revision ?? null), [1]);
	h.focus();
	assert.equal(h.timerCount, 1);
	h.controller.stop();
	assert.equal(h.timerCount, 0);
	h.expireRead();
	h.reply(1, 9);
	await flush();
	assert.deepEqual(h.published.map((value) => value?.revision ?? null), [1]);
});
