import test from 'node:test';
import assert from 'node:assert/strict';
import { getRendererOptions, usesOverlayCompositingWorkaround } from './renderer-options.ts';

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
