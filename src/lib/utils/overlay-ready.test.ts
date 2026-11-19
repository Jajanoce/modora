import test from 'node:test';
import assert from 'node:assert/strict';
import { whenStableVisible, isLinuxDesktop, type ReadyEnv } from './overlay-ready.ts';

function fakeEnv(initial: { visible: boolean; w: number; h: number }) {
	const state = { ...initial };
	let rafQueue: Array<() => void> = [];
	let visListeners: Array<() => void> = [];
	const env: ReadyEnv = {
		visible: () => state.visible,
		size: () => ({ w: state.w, h: state.h }),
		raf: (cb) => {
			rafQueue.push(cb);
			return rafQueue.length;
		},
		cancelRaf: () => {
			rafQueue = [];
		},
		onVisibility: (cb) => {
			visListeners.push(cb);
			return () => {
				visListeners = visListeners.filter((l) => l !== cb);
			};
		}
	};
	return {
		env,
		state,
		frame() {
			const q = rafQueue;
			rafQueue = [];
			q.forEach((cb) => cb());
		},
		pendingFrames: () => rafQueue.length,
		setVisible(v: boolean) {
			state.visible = v;
			visListeners.slice().forEach((l) => l());
		},
		listeners: () => visListeners.length
	};
}

test('stays hidden: never ready and schedules no frames (renderer not created while hidden)', () => {
	const f = fakeEnv({ visible: false, w: 0, h: 0 });
	let ready = 0;
	whenStableVisible(f.env, () => ready++, 3);
	for (let i = 0; i < 10; i++) f.frame();
	assert.equal(ready, 0);
	assert.equal(f.pendingFrames(), 0);
});

test('becomes visible with a valid size: ready only after N identical consecutive frames, once', () => {
	const f = fakeEnv({ visible: false, w: 0, h: 0 });
	let ready = 0;
	whenStableVisible(f.env, () => ready++, 3);
	f.state.w = 280;
	f.state.h = 445;
	f.setVisible(true);
	f.frame();
	f.frame();
	assert.equal(ready, 0);
	f.frame();
	assert.equal(ready, 1);
	f.frame();
	f.frame();
	assert.equal(ready, 1);
	assert.equal(f.listeners(), 0);
});

test('a size change restarts the stability count; zero/invalid sizes never count', () => {
	const f = fakeEnv({ visible: true, w: 0, h: 0 });
	let ready = 0;
	whenStableVisible(f.env, () => ready++, 3);
	f.frame();
	f.frame();
	f.frame();
	assert.equal(ready, 0);
	f.state.w = 280;
	f.state.h = 445;
	f.frame();
	f.frame();
	f.state.w = 636;
	f.state.h = 694;
	f.frame();
	f.frame();
	assert.equal(ready, 0);
	f.frame();
	assert.equal(ready, 1);
});

test('hiding again while waiting resets and stops frame scheduling', () => {
	const f = fakeEnv({ visible: true, w: 280, h: 445 });
	let ready = 0;
	whenStableVisible(f.env, () => ready++, 3);
	f.frame();
	f.setVisible(false);
	f.frame();
	assert.equal(ready, 0);
	assert.equal(f.pendingFrames(), 0);
	f.setVisible(true);
	f.frame();
	f.frame();
	f.frame();
	assert.equal(ready, 1);
});

test('cancel stops everything and never calls ready', () => {
	const f = fakeEnv({ visible: true, w: 280, h: 445 });
	let ready = 0;
	const cancel = whenStableVisible(f.env, () => ready++, 3);
	f.frame();
	cancel();
	f.frame();
	f.frame();
	f.frame();
	assert.equal(ready, 0);
	assert.equal(f.listeners(), 0);
});

test('isLinuxDesktop: Linux desktop true; Android, Windows, macOS and missing navigator false', () => {
	const set = (ua: string | null) => {
		Object.defineProperty(globalThis, 'navigator', {
			value: ua === null ? undefined : { userAgent: ua },
			configurable: true,
			writable: true
		});
	};
	set('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15');
	assert.equal(isLinuxDesktop(), true);
	set('Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36');
	assert.equal(isLinuxDesktop(), false);
	set('Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
	assert.equal(isLinuxDesktop(), false);
	set('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)');
	assert.equal(isLinuxDesktop(), false);
	set(null);
	assert.equal(isLinuxDesktop(), false);
});
