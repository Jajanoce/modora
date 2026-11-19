import test from 'node:test';
import assert from 'node:assert/strict';
import { quitApp, createTwoStepConfirm } from './quit-app.ts';

test('quitApp: flushes pending state first, then asks the shell to quit exactly once', async () => {
	const calls: string[] = [];
	const ok = await quitApp({
		flush: async () => {
			calls.push('flush');
		},
		invoke: async (cmd) => {
			calls.push(`invoke:${cmd}`);
		}
	});
	assert.equal(ok, true);
	assert.deepEqual(calls, ['flush', 'invoke:quit_app']);
});

test('quitApp: a failing flush does not block quitting', async () => {
	const calls: string[] = [];
	const ok = await quitApp({
		flush: async () => {
			throw new Error('idb unavailable');
		},
		invoke: async (cmd) => {
			calls.push(cmd);
		}
	});
	assert.equal(ok, true);
	assert.deepEqual(calls, ['quit_app']);
});

test('quitApp: a failing quit command is reported as false and does not throw', async () => {
	const ok = await quitApp({
		flush: async () => {},
		invoke: async () => {
			throw new Error('ipc down');
		}
	});
	assert.equal(ok, false);
});

function fakeTimers() {
	let next = 1;
	const pending = new Map<number, () => void>();
	return {
		set: (fn: () => void, _ms: number) => {
			const id = next++;
			pending.set(id, fn);
			return id as unknown as ReturnType<typeof setTimeout>;
		},
		clear: (id: ReturnType<typeof setTimeout>) => {
			pending.delete(id as unknown as number);
		},
		fireAll: () => {
			const fns = [...pending.values()];
			pending.clear();
			fns.forEach((f) => f());
		},
		count: () => pending.size
	};
}

test('two-step confirm: first request only arms, second request confirms and disarms', () => {
	const t = fakeTimers();
	const states: boolean[] = [];
	let confirmed = 0;
	const gate = createTwoStepConfirm(() => confirmed++, (a) => states.push(a), 3000, t.set, t.clear);
	gate.request();
	assert.equal(confirmed, 0);
	assert.equal(gate.armed(), true);
	gate.request();
	assert.equal(confirmed, 1);
	assert.equal(gate.armed(), false);
	assert.equal(t.count(), 0);
	assert.deepEqual(states, [true, false]);
});

test('two-step confirm: the armed state expires on its own and a late request only re-arms', () => {
	const t = fakeTimers();
	let confirmed = 0;
	const gate = createTwoStepConfirm(() => confirmed++, () => {}, 3000, t.set, t.clear);
	gate.request();
	t.fireAll();
	assert.equal(gate.armed(), false);
	gate.request();
	assert.equal(confirmed, 0);
	assert.equal(gate.armed(), true);
});

test('two-step confirm: cancel disarms without confirming and clears the timer', () => {
	const t = fakeTimers();
	let confirmed = 0;
	const gate = createTwoStepConfirm(() => confirmed++, () => {}, 3000, t.set, t.clear);
	gate.request();
	gate.cancel();
	assert.equal(gate.armed(), false);
	assert.equal(t.count(), 0);
	assert.equal(confirmed, 0);
});
