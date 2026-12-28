import assert from 'node:assert/strict';
import test from 'node:test';
import type { ModHostResult } from '../services/mod-host/client.ts';
import type { CompanionView } from '../services/mod-host/types.ts';
import { createCompanionProjection, MOD_HOST_COMPANION_REVISION_EVENT } from './companion-projection.ts';
import { MOD_HOST_REVISION_EVENT } from './mod-host-projection.ts';

type Pending = {
	promise: Promise<ModHostResult<CompanionView>>;
	resolve: (result: ModHostResult<CompanionView>) => void;
};
function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => { resolve = done; });
	return { promise, resolve };
}
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const view = (revision: number, extra: Partial<CompanionView> = {}): CompanionView => ({ revision, roles: null, warnings: [], ...extra });

/** Lets each test decide when a read deadline elapses instead of waiting on wall time. */
function fakeClock() {
	const handlers = new Map<number, () => void>();
	const deadlines: number[] = [];
	let next = 0;
	return {
		timers: {
			set(onTimeout: () => void, ms: number) { const handle = ++next; handlers.set(handle, onTimeout); deadlines.push(ms); return handle; },
			clear(handle: unknown) { handlers.delete(handle as number); }
		},
		fire() { const armed = [...handlers.values()]; handlers.clear(); for (const onTimeout of armed) onTimeout(); },
		get pending() { return handlers.size; },
		get deadlines() { return deadlines; }
	};
}

function harness(options: { timeoutMs?: number } = {}) {
	const reads: Pending[] = [];
	const published: (CompanionView | null)[] = [];
	const clock = fakeClock();
	let onRevision: (revision: number) => void = () => {};
	let onFocus: () => void = () => {};
	let unlistened = 0, focusRemoved = 0, readCalls = 0;
	let readFailure: 'reject' | 'throw' | null = null;
	const controller = createCompanionProjection({
		client: {
			companionView() {
				readCalls++;
				if (readFailure === 'throw') throw new Error('synchronous read failure');
				if (readFailure === 'reject') return Promise.reject(new Error('read failure'));
				const read = deferred<ModHostResult<CompanionView>>();
				reads.push(read);
				return read.promise;
			}
		},
		listen(handler) { onRevision = handler; return Promise.resolve(() => { unlistened++; }); },
		onFocus(handler) { onFocus = handler; return () => { focusRemoved++; }; },
		publish(value) { published.push(value); },
		timeoutMs: options.timeoutMs ?? 30_000,
		timers: clock.timers
	});
	return {
		controller, reads, published,
		get readCalls() { return readCalls; },
		get timerCount() { return clock.pending; },
		get deadlines() { return clock.deadlines; },
		async start() { controller.start(); await flush(); },
		setReadFailure(mode: 'reject' | 'throw' | null) { readFailure = mode; },
		async reply(index: number, revision: number, extra: Partial<CompanionView> = {}) {
			reads[index].resolve({ status: 'ok', value: view(revision, extra) });
			await flush();
		},
		expireRead() { clock.fire(); },
		async fail(index: number, status: 'error' | 'unavailable' = 'error') {
			reads[index].resolve(status === 'error' ? { status: 'error', code: 'E_STORAGE' } : { status: 'unavailable' });
			await flush();
		},
		invalidate: (revision: number) => onRevision(revision),
		focus: () => onFocus(),
		cleanups: () => ({ unlistened, focusRemoved })
	};
}
const revs = (h: ReturnType<typeof harness>) => h.published.map((value) => value?.revision ?? null);

test('pins the event, adopts a no-baseline startup read and ignores equal healthy or lower revisions', async () => {
	assert.equal(MOD_HOST_COMPANION_REVISION_EVENT, 'mod-host-companion-revision'); assert.notEqual(MOD_HOST_COMPANION_REVISION_EVENT, MOD_HOST_REVISION_EVENT);
	const h = harness();
	await h.start();
	const roles = { name: 'Aki', personality: null, 'animations.idle': ['idle-1'] };
	await h.reply(0, 4, { roles });
	assert.equal(h.readCalls, 2); assert.deepEqual(h.published, [{ revision: 4, roles, warnings: [] }]);
	await h.reply(1, 4, { roles: { name: 'Late equal' } });
	h.invalidate(4); h.invalidate(3); h.invalidate(-1);
	assert.equal(h.readCalls, 2); h.focus(); assert.equal(h.readCalls, 3);
	await h.reply(2, 4, { roles: { name: 'Late equal' } });
	assert.equal(h.published.length, 1);
	h.controller.stop();
});

test('a greater event withdraws the profile at once and lower replies fail closed until recovery', async () => {
	const h = harness();
	await h.start();
	await h.reply(0, 6, { roles: { name: 'Aki' } });
	await h.reply(1, 6);
	h.invalidate(7);
	assert.deepEqual(revs(h), [6, null]); assert.equal(h.readCalls, 3);
	await h.reply(2, 6);
	assert.deepEqual(revs(h), [6, null]);
	h.focus(); await h.reply(3, 5, { roles: { name: 'Stale' } });
	assert.deepEqual(revs(h), [6, null]);
	h.focus(); await h.reply(4, 7, { roles: { name: 'New' } });
	assert.deepEqual(revs(h), [6, null, 7]);
	h.focus(); await h.reply(5, 4, { roles: { name: 'Stale' } });
	assert.deepEqual(revs(h), [6, null, 7, null]);
	h.focus(); await h.reply(6, 7, { roles: { name: 'New' } });
	assert.deepEqual(revs(h), [6, null, 7, null, 7]);
	h.controller.stop();
});

test('event versus pending read fences the older reply and coalesces the follow-up', async () => {
	const stale = harness();
	stale.controller.start();
	stale.invalidate(5);
	assert.equal(stale.readCalls, 1);
	await flush();
	await stale.reply(0, 4);
	assert.equal(stale.published.length, 0); assert.equal(stale.readCalls, 2);
	await stale.reply(1, 5, { roles: { name: 'Aki' } });
	assert.deepEqual(revs(stale), [5]);
	stale.controller.stop();
	const racing = harness();
	await racing.start();
	await racing.reply(0, 5, { roles: { name: 'Aki' } });
	await racing.reply(1, 5);
	racing.focus();
	racing.invalidate(6);
	assert.deepEqual(revs(racing), [5, null]);
	await racing.reply(2, 6, { roles: { name: 'New' } });
	assert.deepEqual(revs(racing), [5, null, 6]); assert.equal(racing.readCalls, 4);
	await racing.reply(3, 6, { roles: { name: 'Late equal' } });
	assert.equal(racing.published.length, 3);
	racing.controller.stop();
});

test('unreadable, unavailable, rejected and thrown reads fail to base and recover', async () => {
	const h = harness();
	await h.start();
	await h.reply(0, 8, { roles: { name: 'Aki' } });
	await h.reply(1, 8);
	h.focus(); await h.fail(2, 'error');
	assert.deepEqual(revs(h), [8, null]);
	h.focus(); await h.fail(3, 'unavailable');
	assert.equal(h.published.length, 2);
	h.setReadFailure('reject'); h.focus(); await flush();
	h.setReadFailure('throw'); h.focus(); await flush();
	assert.equal(h.published.length, 2);
	h.setReadFailure(null); h.focus(); await h.reply(4, 8, { roles: { name: 'Aki' } });
	assert.deepEqual(revs(h), [8, null, 8]);
	h.controller.stop();
});

test('a revision gap withdraws the profile, re-reads and discards answers below the gap', async () => {
	const h = harness();
	await h.start();
	await h.reply(0, 4, { roles: { name: 'Aki' } });
	await h.reply(1, 4);
	h.invalidate(8);
	assert.deepEqual(revs(h), [4, null]);
	await h.reply(2, 7, { roles: { name: 'Aki' } });
	assert.deepEqual(revs(h), [4, null]);
	h.focus(); await h.reply(3, 8, { roles: { name: 'New' } });
	h.invalidate(11);
	assert.deepEqual(revs(h), [4, null, 8, null]);
	await h.reply(4, 11, { roles: null, warnings: ['E_SNAPSHOT_UNREADABLE', 'E_SNAPSHOT_STALE'] });
	assert.deepEqual(revs(h), [4, null, 8, null, 11]); assert.deepEqual(h.published[4]?.warnings, ['E_SNAPSHOT_UNREADABLE', 'E_SNAPSHOT_STALE']);
	h.controller.stop();
});

test('a focus read gap withdraws, re-reads bounded, rejects below floor and confirms', async () => {
	const h = harness({ timeoutMs: 1_234 });
	await h.start();
	await h.reply(0, 2, { roles: { name: 'Aki' } });
	await h.reply(1, 2);
	h.focus();
	assert.equal(h.readCalls, 3);
	await h.reply(2, 4, { roles: { name: 'Unconfirmed' } });
	assert.deepEqual(revs(h), [2, null]);
	assert.equal(h.readCalls, 4); assert.equal(h.timerCount, 1); assert.equal(h.deadlines.at(-1), 1_234);
	h.invalidate(4); h.focus();
	assert.equal(h.readCalls, 4);
	await h.reply(3, 3, { roles: { name: 'Below floor' } });
	assert.deepEqual(revs(h), [2, null]); assert.equal(h.published.length, 2);
	h.focus();
	assert.equal(h.readCalls, 5);
	await h.reply(4, 4, { roles: { name: 'Confirmed' } });
	assert.deepEqual(revs(h), [2, null, 4]); assert.equal(h.published[2]?.roles?.name, 'Confirmed');
	h.controller.stop();
});

test('a timed-out read fails to base, discards the late reply, starts queued work and clears deadlines', async () => {
	const h = harness({ timeoutMs: 2_000 });
	await h.start();
	await h.reply(0, 3, { roles: { name: 'Aki' } });
	await h.reply(1, 3);
	assert.deepEqual(h.deadlines, [2_000, 2_000]); assert.equal(h.timerCount, 0);
	h.focus(); assert.equal(h.timerCount, 1);
	h.expireRead(); assert.deepEqual(revs(h), [3, null]);
	await h.reply(2, 9, { roles: { name: 'Late' } });
	assert.deepEqual(revs(h), [3, null]);
	h.focus(); await h.reply(3, 4, { roles: { name: 'Aki' } });
	assert.deepEqual(revs(h), [3, null, 4]);
	h.focus(); h.invalidate(5);
	assert.equal(h.readCalls, 5); h.expireRead(); assert.equal(h.readCalls, 6);
	await h.reply(4, 5, { roles: { name: 'Late' } });
	assert.deepEqual(revs(h), [3, null, 4, null]);
	await h.reply(5, 5, { roles: { name: 'Recovered' } });
	assert.deepEqual(revs(h), [3, null, 4, null, 5]);
	assert.equal(h.timerCount, 0);
	h.controller.stop();
});

test('stop is idempotent, unsubscribes, clears timers, discards late work and a fresh controller restarts', async () => {
	const h = harness();
	await h.start();
	assert.equal(h.timerCount, 1); h.controller.stop(); h.controller.stop(); assert.equal(h.timerCount, 0);
	await h.reply(0, 2, { roles: { name: 'Aki' } });
	h.invalidate(3); h.focus();
	h.controller.start();
	assert.equal(h.published.length, 0); assert.equal(h.readCalls, 1);
	assert.deepEqual(h.cleanups(), { unlistened: 1, focusRemoved: 1 });
	const restarted = harness();
	await restarted.start();
	await restarted.reply(0, 2, { roles: { name: 'Aki' } });
	assert.deepEqual(revs(restarted), [2]);
	restarted.controller.stop();
});

test('a failed event subscription still allows startup/focus reads and only companionView is called', async () => {
	const calls: string[] = [];
	const reads: Pending[] = [];
	const published: (CompanionView | null)[] = [];
	let focus: () => void = () => {};
	const forbidden = (name: string) => async () => { calls.push(name); throw new Error(`${name} is not a companion read`); };
	const client = {
		companionView() {
			calls.push('companionView');
			const read = deferred<ModHostResult<CompanionView>>();
			reads.push(read);
			return read.promise;
		},
		projection: forbidden('mod_host_projection'),
		getSnapshot: forbidden('mod_host_get_snapshot'),
		list: forbidden('mod_host_list'),
		setSettings: forbidden('mod_host_set_settings'),
		screenEdit: forbidden('mod_host_screen_edit')
	};
	const controller = createCompanionProjection({
		client,
		listen: () => Promise.reject(new Error('event IPC unavailable')),
		onFocus(handler) { focus = handler; return () => {}; },
		publish(value) { published.push(value); }
	});
	controller.start();
	await flush();
	assert.equal(reads.length, 1);
	reads[0].resolve({ status: 'ok', value: view(2) });
	await flush();
	focus();
	reads[1].resolve({ status: 'ok', value: view(4) });
	await flush();
	assert.deepEqual(published.map((value) => value?.revision ?? null), [2, null]); assert.equal(reads.length, 3);
	reads[2].resolve({ status: 'ok', value: view(4) });
	await flush();
	assert.deepEqual(published.map((value) => value?.revision ?? null), [2, null, 4]);
	controller.stop();
	assert.deepEqual(calls, ['companionView', 'companionView', 'companionView']);
});
