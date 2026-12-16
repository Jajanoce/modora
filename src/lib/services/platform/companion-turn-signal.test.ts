import test from 'node:test';
import assert from 'node:assert/strict';
import { COMPANION_TURN_COMMAND, createCompanionTurnSignal, parseCompanionTurnResponse, type CompanionTurnInvoke, type CompanionTurnRequest } from './companion-turn-signal.ts';
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (error?: unknown) => void; const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; }); return { promise, resolve, reject }; }
function pageTarget() {
	const map = new Map<string, Set<(event: { persisted?: boolean }) => void>>();
	return {
		addEventListener(type: string, fn: (event: { persisted?: boolean }) => void) { if (!map.has(type)) map.set(type, new Set()); map.get(type)!.add(fn); },
		removeEventListener(type: string, fn: (event: { persisted?: boolean }) => void) { map.get(type)?.delete(fn); },
		fire(type: string, event: { persisted?: boolean } = {}) { for (const fn of [...(map.get(type) ?? [])]) fn(event); }
	};
}
function harness(invoke: CompanionTurnInvoke, available: () => boolean = () => true) {
	const calls: { command: string; request: CompanionTurnRequest }[] = []; const page = pageTarget();
	const signal = createCompanionTurnSignal({ available, pageTarget: page, loadInvoke: async () => async (command, args) => { calls.push({ command, request: args.request }); return invoke(command, args); } });
	return { signal, page, calls };
}
const confirm = (credential: string) => ({ action: 'confirm', credential }); const challenge = (proof: string) => ({ action: 'challenge', sequence: '1', proof });
test('response guards accept only action-tagged minimal shapes', () => {
	assert.deepEqual(parseCompanionTurnResponse({ action: 'challenge', sequence: '1', proof: 'p' }), { action: 'challenge', sequence: '1', proof: 'p' });
	assert.deepEqual(parseCompanionTurnResponse({ action: 'confirm', credential: 'c' }), confirm('c'));
	assert.deepEqual(parseCompanionTurnResponse({ action: 'start', token: 't' }), { action: 'start', token: 't' });
	assert.deepEqual(parseCompanionTurnResponse({ action: 'end' }), { action: 'end' });
	for (const bad of [null, {}, { action: 'cancel' }, { action: 'challenge', proof: 'p' }, { action: 'challenge', proof: '', sequence: '1' }, { action: 'confirm', credential: '' }, { action: 'start', token: 1 }]) assert.equal(parseCompanionTurnResponse(bad), null);
});

test('initial handshake is single-flight and timely starts/ends use that registration', async () => {
	const pending = deferred<unknown>(); const confirms: string[] = []; const ends: unknown[] = []; let starts = 0;
	const h = harness(async (_call, { request }) => {
		if (request.action === 'challenge') return pending.promise;
		if (request.action === 'confirm') { confirms.push(request.proof); return confirm('cred-1'); }
		if (request.action === 'start') { starts++; return { action: 'start', token: `tok-${starts}` }; }
		ends.push(request); return { action: 'end' };
	});
	h.signal.attachDocumentLifecycle(() => {}); await flush();
	assert.equal(h.calls[0].command, COMPANION_TURN_COMMAND); assert.deepEqual(h.calls[0].request, { action: 'challenge' });
	const first = h.signal.startTurn(); const second = h.signal.startTurn(); await flush();
	assert.equal(h.calls.filter((c) => c.request.action === 'challenge').length, 1);
	pending.resolve(challenge('proof-1'));
	const [lease1, lease2] = await Promise.all([first, second]); assert.ok(lease1 && lease2);
	assert.deepEqual(confirms, ['proof-1']);
	assert.deepEqual(h.calls.filter((c) => c.request.action === 'start').map((c) => c.request), [{ action: 'start', credential: 'cred-1' }, { action: 'start', credential: 'cred-1' }]);
	await lease1.end(); await lease1.end(); await lease2.end();
	assert.deepEqual(ends, [{ action: 'end', credential: 'cred-1', token: 'tok-1' }, { action: 'end', credential: 'cred-1', token: 'tok-2' }]);
});

test('pagehide drops late challenge and confirm replies across persisted restore', async () => {
	const oldChallenge = deferred<unknown>(); const confirms: string[] = []; let challenges = 0;
	const h = harness(async (_call, { request }) => {
		if (request.action === 'challenge') { challenges++; return challenges === 1 ? oldChallenge.promise : challenge('p2'); }
		if (request.action === 'confirm') { confirms.push(request.proof); return confirm('cred-fresh'); }
		return { action: 'end' };
	});
	let invalidated = 0; h.signal.attachDocumentLifecycle(() => invalidated++); await flush();
	h.page.fire('pagehide'); h.page.fire('pageshow', { persisted: true }); await flush();
	assert.equal(challenges, 2); assert.deepEqual(confirms, ['p2']);
	oldChallenge.resolve(challenge('p1')); await flush();
	assert.deepEqual(confirms, ['p2'], 'late challenge never emits Confirm'); assert.ok(invalidated >= 1);
	const oldConfirm = deferred<unknown>(); const freshConfirm = deferred<unknown>(); let count = 0;
	const h2 = harness(async (_call, { request }) => {
		if (request.action === 'challenge') { count++; return challenge(`p${count}`); }
		if (request.action === 'confirm') return request.proof === 'p1' ? oldConfirm.promise : freshConfirm.promise;
		if (request.action === 'start') return { action: 'start', token: 'tok' };
		return { action: 'end' };
	});
	h2.signal.attachDocumentLifecycle(() => {}); await flush();
	h2.page.fire('pagehide'); h2.page.fire('pageshow', { persisted: true }); await flush();
	const pending = h2.signal.startTurn(); await flush();
	oldConfirm.resolve(confirm('old-cred')); await flush();
	assert.equal(h2.calls.some((c) => c.request.action === 'start'), false, 'late confirm installs nothing');
	freshConfirm.resolve(confirm('fresh-cred')); const lease = await pending; assert.ok(lease);
	assert.ok(h2.calls.some((c) => c.request.action === 'start' && c.request.credential === 'fresh-cred'));
	assert.equal(h2.calls.some((c) => c.request.action === 'start' && c.request.credential === 'old-cred'), false);
	await lease!.end();
});

test('persisted restore gets a new token and an old lease never emits End', async () => {
	let challenges = 0; let confirms = 0; let starts = 0; const ends: unknown[] = [];
	const h = harness(async (_call, { request }) => {
		if (request.action === 'challenge') return challenge(`p${++challenges}`);
		if (request.action === 'confirm') return confirm(`cred${++confirms}`);
		if (request.action === 'start') return { action: 'start', token: `tok${++starts}` };
		ends.push(request); return { action: 'end' };
	});
	h.signal.attachDocumentLifecycle(() => {}); await flush();
	const oldLease = await h.signal.startTurn(); assert.ok(oldLease);
	h.page.fire('pagehide'); h.page.fire('pageshow', { persisted: true }); await flush();
	const newLease = await h.signal.startTurn(); assert.ok(newLease); assert.equal(starts, 2);
	await oldLease!.end(); await oldLease!.end(); assert.deepEqual(ends, [], 'old BFCached turn never emits End');
	await newLease!.end(); assert.deepEqual(ends, [{ action: 'end', credential: 'cred2', token: 'tok2' }]);
});

test('one fresh handshake and one Start retry recover current-epoch E_UNAUTHORIZED only', async () => {
	let challenges = 0; let confirms = 0; let starts = 0; const startCreds: string[] = [];
	const h = harness(async (_call, { request }) => {
		if (request.action === 'challenge') return challenge(`p${++challenges}`);
		if (request.action === 'confirm') return confirm(`c${++confirms}`);
		if (request.action === 'start') { starts++; startCreds.push(request.credential); if (starts === 1) throw 'E_UNAUTHORIZED'; return { action: 'start', token: 'retry-token' }; }
		return { action: 'end' };
	});
	h.signal.attachDocumentLifecycle(() => {}); await flush();
	const lease = await h.signal.startTurn(); assert.ok(lease);
	assert.deepEqual([challenges, confirms, starts], [2, 2, 2]); assert.deepEqual(startCreds, ['c1', 'c2']);
	await lease!.end(); const again = await h.signal.startTurn(); assert.ok(again); await again!.end();
	assert.deepEqual([challenges, confirms, starts], [2, 2, 3]);
});

test('Start/Confirm/End failures are bounded without retries', async () => {
	let challenges = 0; let confirms = 0; let starts = 0; let ends = 0;
	const h = harness(async (_call, { request }) => {
		if (request.action === 'challenge') return challenge(`p${++challenges}`);
		if (request.action === 'confirm') return confirm(`c${++confirms}`);
		if (request.action === 'start') { starts++; throw 'E_UNAUTHORIZED'; }
		ends++; return { action: 'end' };
	});
	h.signal.attachDocumentLifecycle(() => {}); await flush(); assert.equal(await h.signal.startTurn(), null); assert.deepEqual([challenges, confirms, starts, ends], [2, 2, 2, 0]);
	let confirmFailures = 0; let startCalls = 0;
	const h2 = harness(async (_call, { request }) => {
		if (request.action === 'challenge') return challenge('p');
		if (request.action === 'confirm') { confirmFailures++; throw 'E_UNAUTHORIZED'; }
		if (request.action === 'start') startCalls++;
		return { action: 'end' };
	});
	h2.signal.attachDocumentLifecycle(() => {}); await flush(); assert.equal(confirmFailures, 1); assert.equal(await h2.signal.startTurn(), null); assert.equal(startCalls, 0);
	let nonAuthStarts = 0;
	const h3 = harness(async (_call, { request }) => {
		if (request.action === 'challenge') return challenge('p');
		if (request.action === 'confirm') return confirm('c');
		if (request.action === 'start') { nonAuthStarts++; throw 'E_STORAGE'; }
		return { action: 'end' };
	});
	h3.signal.attachDocumentLifecycle(() => {}); await flush(); assert.equal(await h3.signal.startTurn(), null); assert.equal(nonAuthStarts, 1);
	let endCalls = 0;
	const h4 = harness(async (_call, { request }) => {
		if (request.action === 'challenge') return challenge('p');
		if (request.action === 'confirm') return confirm('c');
		if (request.action === 'start') return { action: 'start', token: 't' };
		endCalls++; throw new Error('end failed');
	});
	h4.signal.attachDocumentLifecycle(() => {}); await flush(); const lease4 = await h4.signal.startTurn(); assert.ok(lease4);
	await lease4!.end(); await lease4!.end(); assert.equal(endCalls, 1);
});

test('a stale Start error cannot clear a newer credential', async () => {
	const oldStart = deferred<unknown>(); let challenges = 0; let confirms = 0; const startCreds: string[] = [];
	const h = harness(async (_call, { request }) => {
		if (request.action === 'challenge') return challenge(`p${++challenges}`);
		if (request.action === 'confirm') return confirm(`c${++confirms}`);
		if (request.action === 'start') {
			startCreds.push(request.credential);
			if (request.credential === 'c1') { if (startCreds.length === 1) return oldStart.promise; throw 'E_UNAUTHORIZED'; }
			return { action: 'start', token: `t${startCreds.length}` };
		}
		return { action: 'end' };
	});
	h.signal.attachDocumentLifecycle(() => {}); await flush();
	const first = h.signal.startTurn(); await flush();
	const secondLease = await h.signal.startTurn(); assert.ok(secondLease); assert.deepEqual([challenges, confirms], [2, 2]);
	oldStart.reject('E_UNAUTHORIZED'); const firstLease = await first; assert.ok(firstLease);
	assert.deepEqual(startCreds, ['c1', 'c1', 'c2', 'c2']);
	const third = await h.signal.startTurn(); assert.ok(third); assert.equal(startCreds.at(-1), 'c2'); assert.deepEqual([challenges, confirms], [2, 2]);
});

test('pagehide suspends new work until persisted pageshow reactivates with a fresh handshake', async () => {
	const firstStart = deferred<unknown>(); let challenges = 0, confirms = 0, starts = 0; const ends: unknown[] = [];
	const h = harness(async (_call, { request }) => {
		if (request.action === 'challenge') return challenge(`p${++challenges}`);
		if (request.action === 'confirm') return confirm(`c${++confirms}`);
		if (request.action === 'start') { starts++; return starts === 1 ? firstStart.promise : { action: 'start', token: `t${starts}` }; }
		ends.push(request); return { action: 'end' };
	});
	h.signal.attachDocumentLifecycle(() => {}); await flush();
	assert.deepEqual(h.calls.map((c) => c.request.action), ['challenge', 'confirm'], 'initial registration is challenge plus confirm');
	const inFlight = h.signal.startTurn(); await flush();
	assert.equal(h.calls.length, 3);
	h.page.fire('pagehide');
	firstStart.resolve({ action: 'start', token: 't-old' });
	assert.equal(await inFlight, null, 'in-flight Start does not survive pagehide');
	assert.equal(h.calls.length, 3, 'no End or follow-up after pagehide');
	assert.equal(await h.signal.startTurn(), null, 'new Start blocked after pagehide');
	assert.equal(h.calls.length, 3, 'zero IPC after pagehide');
	h.page.fire('pageshow', { persisted: false });
	assert.equal(await h.signal.startTurn(), null, 'non-persisted pageshow stays suspended');
	assert.equal(h.calls.length, 3, 'zero IPC after non-persisted pageshow');
	h.page.fire('pageshow', { persisted: true }); await flush();
	assert.deepEqual(h.calls.slice(3).map((c) => c.request.action), ['challenge', 'confirm'], 'persisted pageshow starts fresh handshake');
	const lease = await h.signal.startTurn(); assert.ok(lease);
	assert.equal(h.calls.filter((c) => c.request.action === 'start' && c.request.credential === 'c2').length, 1, 'current credential used');
	assert.equal(starts, 2);
	await lease!.end(); assert.deepEqual(ends, [{ action: 'end', credential: 'c2', token: 't2' }]);
});

test('unavailable/SSR environments make no calls or listener side effects', async () => {
	let listeners = 0; let loads = 0; let invoked = 0;
	const page = { addEventListener(_type: string, _fn: (event: { persisted?: boolean }) => void) { listeners++; }, removeEventListener() {} };
	const signal = createCompanionTurnSignal({ available: () => false, pageTarget: page, loadInvoke: async () => { loads++; return async () => { invoked++; return { action: 'end' }; }; } });
	const detach = signal.attachDocumentLifecycle(() => {}); await flush();
	assert.equal(await signal.startTurn(), null); detach(); assert.deepEqual([listeners, loads, invoked], [0, 0, 0]);
	const { companionTurnSignal } = await import('./companion-turn-signal.ts');
	const stop = companionTurnSignal.attachDocumentLifecycle(() => {}); assert.equal(await companionTurnSignal.startTurn(), null); stop();
});
