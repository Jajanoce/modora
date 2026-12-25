import test from 'node:test';
import assert from 'node:assert/strict';
import { OVERLAY_AUTOHIDE_STAGE_1_MS, OVERLAY_AUTOHIDE_STAGE_2_MS, createOverlayAutoHide, type AutoHideState } from './overlay-autohide.ts';
function setup(options: { enabled?: boolean; focused?: boolean; reducedMotion?: () => boolean } = {}) {
	const pending = new Map<number, { fn: () => void; at: number }>();
	let now = 0, next = 0;
	const clock = {
		setTimeout(fn: () => void, ms: number) { pending.set(++next, { fn, at: now + ms }); return next; },
		clearTimeout(id: unknown) { pending.delete(id as number); },
		advance(ms: number) {
			now += ms;
			for (;;) {
				const due = [...pending].filter(([, t]) => t.at <= now).sort((a, b) => a[1].at - b[1].at)[0];
				if (!due) break;
				pending.delete(due[0]);
				due[1].fn();
			}
		},
		get size() { return pending.size; }
	};
	const states: AutoHideState[] = [];
	const controller = createOverlayAutoHide({
		enabled: options.enabled ?? true, focused: options.focused ?? true, reducedMotion: options.reducedMotion,
		setTimeout: (fn, ms) => clock.setTimeout(fn, ms), clearTimeout: (id) => clock.clearTimeout(id),
		onChange: (state) => states.push(state)
	});
	const at = (phase: AutoHideState['phase'], stage: number, focused = true, enabled = true) => ({ enabled, focused, phase, stage });
	return { clock, states, controller, at };
}
test('blur runs leaving stages 1 and 2 (160ms + 200ms) then settles idle blurred', () => {
	const { clock, states, controller, at } = setup();
	assert.equal(OVERLAY_AUTOHIDE_STAGE_1_MS, 160); assert.equal(OVERLAY_AUTOHIDE_STAGE_2_MS, 200);
	controller.setFocused(false);
	assert.deepEqual(controller.getState(), at('leaving', 1, false));
	clock.advance(159); assert.equal(controller.getState().stage, 1);
	clock.advance(1); assert.deepEqual(controller.getState(), at('leaving', 2, false));
	clock.advance(199); assert.equal(controller.getState().stage, 2);
	clock.advance(1); assert.deepEqual(controller.getState(), at('idle', 0, false));
	assert.equal(clock.size, 0);
	assert.deepEqual(states.map((s) => [s.phase, s.stage]), [['leaving', 1], ['leaving', 2], ['idle', 0]]);
});
test('focus runs entering stages 1 and 2 then settles idle focused', () => {
	const { clock, controller, at } = setup({ focused: false });
	controller.setFocused(true);
	assert.deepEqual(controller.getState(), at('entering', 1)); assert.equal(clock.size, 1);
	clock.advance(160); assert.equal(controller.getState().stage, 2);
	clock.advance(200); assert.deepEqual(controller.getState(), at('idle', 0));
});
test('focus or blur mid-animation restarts the opposite two-stage transition', () => {
	const { clock, controller, at } = setup();
	controller.setFocused(false); clock.advance(100);
	controller.setFocused(true);
	assert.deepEqual(controller.getState(), at('entering', 1)); assert.equal(clock.size, 1);
	clock.advance(160); assert.equal(controller.getState().stage, 2);
	controller.setFocused(false);
	assert.deepEqual(controller.getState(), at('leaving', 1, false));
	clock.advance(160); assert.equal(controller.getState().stage, 2);
	clock.advance(200); assert.deepEqual(controller.getState(), at('idle', 0, false));
});
test('duplicate blur events do not restart the current stage', () => {
	const { clock, controller } = setup();
	controller.setFocused(false); clock.advance(100);
	controller.setFocused(false); clock.advance(60);
	assert.equal(controller.getState().stage, 2);
	clock.advance(200); controller.setFocused(false);
	assert.equal(clock.size, 0);
});
test('reduced motion skips both stages and schedules no timers', () => {
	const { clock, states, controller, at } = setup({ reducedMotion: () => true });
	controller.setFocused(false); assert.deepEqual(controller.getState(), at('idle', 0, false));
	controller.setFocused(true); assert.deepEqual(controller.getState(), at('idle', 0));
	assert.equal(clock.size, 0); assert.deepEqual(states.map((s) => s.phase), ['idle', 'idle']);
});
test('disabled auto-hide tracks focus without animating and enabling settles idle', () => {
	const { clock, controller, at } = setup({ enabled: false, focused: true });
	controller.setFocused(false);
	assert.deepEqual(controller.getState(), at('idle', 0, false, false)); assert.equal(clock.size, 0);
	controller.setEnabled(true); assert.deepEqual(controller.getState(), at('idle', 0, false));
	controller.setFocused(true); assert.equal(controller.getState().phase, 'entering');
	clock.advance(100); controller.setEnabled(false);
	assert.deepEqual(controller.getState(), at('idle', 0, true, false)); assert.equal(clock.size, 0);
});
test('dispose cancels pending timers and stops notifications', () => {
	const { clock, states, controller } = setup();
	controller.setFocused(false);
	const count = states.length;
	controller.dispose();
	assert.equal(clock.size, 0); clock.advance(1000); assert.equal(states.length, count);
	controller.setFocused(true); assert.equal(controller.getState().focused, false);
});
test('focus probe applies when no focus or blur event arrives before it resolves', () => {
	const { clock, controller, at } = setup({ focused: true, reducedMotion: () => true });
	const probe = controller.beginFocusProbe();
	controller.applyFocusProbe(probe, false);
	assert.deepEqual(controller.getState(), at('idle', 0, false));
	assert.equal(clock.size, 0);
});
test('focus probe is ignored when a focus or blur event arrives before it resolves', () => {
	const blurSetup = setup({ focused: true, reducedMotion: () => true });
	const blurProbe = blurSetup.controller.beginFocusProbe();
	blurSetup.controller.setFocused(false);
	blurSetup.controller.applyFocusProbe(blurProbe, true);
	assert.deepEqual(blurSetup.controller.getState(), blurSetup.at('idle', 0, false));

	const focusSetup = setup({ focused: false, reducedMotion: () => true });
	const focusProbe = focusSetup.controller.beginFocusProbe();
	focusSetup.controller.setFocused(true);
	focusSetup.controller.applyFocusProbe(focusProbe, false);
	assert.deepEqual(focusSetup.controller.getState(), focusSetup.at('idle', 0, true));
});
