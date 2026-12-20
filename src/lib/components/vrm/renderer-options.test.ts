import test from 'node:test';
import assert from 'node:assert/strict';
import {
	getRendererOptions,
	getOverlayRendererOptionsCandidates,
	usesOverlayCompositingWorkaround,
	resolveWithin
} from './renderer-options.ts';

const nextTask = () => new Promise<void>((resolve) => setImmediate(resolve));

test('gated overlay disables preserveDrawingBuffer and requests premultiplied alpha', () => {
	assert.deepEqual(getRendererOptions({ overlay: true, webkitCompositing: true }), {
		antialias: true,
		alpha: true,
		preserveDrawingBuffer: false,
		premultipliedAlpha: true
	});
	assert.equal(
		usesOverlayCompositingWorkaround({ overlay: true, webkitCompositing: true }),
		true
	);
});

test('overlay without the webkitCompositing flag keeps preserveDrawingBuffer', () => {
	assert.deepEqual(getRendererOptions({ overlay: true, webkitCompositing: false }), {
		antialias: true,
		alpha: true,
		preserveDrawingBuffer: true
	});
	assert.equal(
		usesOverlayCompositingWorkaround({ overlay: true, webkitCompositing: false }),
		false
	);
});

test('non-overlay scenes keep preserveDrawingBuffer even with webkitCompositing', () => {
	for (const webkitCompositing of [false, true]) {
		assert.deepEqual(getRendererOptions({ overlay: false, webkitCompositing }), {
			antialias: true,
			alpha: true,
			preserveDrawingBuffer: true
		});
		assert.equal(
			usesOverlayCompositingWorkaround({ overlay: false, webkitCompositing }),
			false
		);
	}
});

test('overlay candidate options try the flagged renderer then the legacy fallback', () => {
	assert.deepEqual(getOverlayRendererOptionsCandidates({ overlay: true, webkitCompositing: true }), [
		{
			antialias: true,
			alpha: true,
			preserveDrawingBuffer: false,
			premultipliedAlpha: true
		},
		{ antialias: true, alpha: true, preserveDrawingBuffer: true }
	]);
	assert.deepEqual(getOverlayRendererOptionsCandidates({ overlay: true, webkitCompositing: false }), [
		{ antialias: true, alpha: true, preserveDrawingBuffer: true }
	]);
	assert.deepEqual(getOverlayRendererOptionsCandidates({ overlay: false, webkitCompositing: true }), [
		{ antialias: true, alpha: true, preserveDrawingBuffer: true }
	]);
});

test('resolveWithin returns the lookup result when it settles before the timeout', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	let resolveLookup!: (value: string) => void;
	const lookup = new Promise<string>((resolve) => {
		resolveLookup = resolve;
	});
	const result = resolveWithin(lookup, 1500, 'legacy');
	resolveLookup('workaround');
	assert.equal(await result, 'workaround');
});

test('resolveWithin falls back on timeout and ignores a late result', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	let resolveLookup!: (value: string) => void;
	const lookup = new Promise<string>((resolve) => {
		resolveLookup = resolve;
	});
	let observed: string | undefined;
	const bounded = resolveWithin(lookup, 1500, 'legacy');
	void bounded.then((value) => {
		observed = value;
	});
	await nextTask();
	t.mock.timers.tick(1499);
	await nextTask();
	assert.equal(observed, undefined);
	t.mock.timers.tick(1);
	await nextTask();
	assert.equal(observed, 'legacy');
	resolveLookup('workaround');
	await nextTask();
	assert.equal(observed, 'legacy');
	assert.equal(await bounded, 'legacy');
});

test('resolveWithin falls back when the lookup rejects before the timeout', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const lookup = Promise.reject(new Error('lookup failed'));
	assert.equal(await resolveWithin(lookup, 1500, false), false);
});
