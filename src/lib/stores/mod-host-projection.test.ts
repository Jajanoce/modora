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

function projectionValue(revision: number, mode: BubbleMode = 'observe'): BubbleProjection {
	return { revision, bubble: { owner: 'local.bubble-control', mode } };
}

function harness() {
	const reads: Pending[] = [];
	const subscription = deferred<() => void>();
	const published: (BubbleProjection | null)[] = [];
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
		publish(value) { published.push(value); }
	});
	return {
		controller,
		reads,
		published,
		get exposed() { return published.length > 0 ? published[published.length - 1] : null; },
		get readCalls() { return readCalls; },
		setReadFailure(mode: 'reject' | 'throw' | null) { readFailure = mode; },
		attach() { subscription.resolve(() => { unlistened++; }); },
		reply(index: number, revision: number, mode?: BubbleMode) {
			reads[index].resolve({ status: 'ok', value: projectionValue(revision, mode) });
		},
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
