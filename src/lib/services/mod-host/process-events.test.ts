import assert from 'node:assert/strict';
import test from 'node:test';
import { subscribeModHostProcess } from './process-events.ts';

type Listener = (event: { payload: unknown }) => void;

test('subscribes to mod-host-process and forwards only valid payloads', async () => {
	let name = '';
	let emit: Listener = () => {};
	let unlistened = 0;
	const received: unknown[] = [];
	const stop = await subscribeModHostProcess((id, process) => received.push([id, process]), async (event, listener) => {
		name = event;
		emit = listener;
		return () => { unlistened++; };
	});
	assert.equal(name, 'mod-host-process');
	const process = { state: 'running', mic: 'idle', generation: 2, sequence: 9, failures: 0, lastError: null };
	emit({ payload: { id: 'local.a', process } });
	for (const payload of [null, 'x', { id: 7, process }, { id: 'local.a' }, { id: 'local.a', process: { ...process, state: 'paused' } }]) {
		emit({ payload });
	}
	assert.deepEqual(received, [['local.a', process]]);
	stop();
	assert.equal(unlistened, 1);
});

test('outside Tauri the subscription is a no-op', async () => {
	const stop = await subscribeModHostProcess(() => assert.fail('no event expected'));
	assert.equal(typeof stop, 'function');
	stop();
});
