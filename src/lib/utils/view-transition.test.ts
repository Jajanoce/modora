import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldUseViewTransition } from './view-transition.ts';

test('uses a view transition when supported and webkitCompositing is false', () => {
	assert.equal(
		shouldUseViewTransition({ supported: true, webkitCompositing: false }),
		true
	);
});

test('skips the view transition when webkitCompositing is enabled', () => {
	assert.equal(
		shouldUseViewTransition({ supported: true, webkitCompositing: true }),
		false
	);
});

test('skips while the workaround flag has not resolved', () => {
	assert.equal(
		shouldUseViewTransition({ supported: true, webkitCompositing: undefined }),
		false
	);
});

test('skips when the runtime lacks document.startViewTransition', () => {
	assert.equal(
		shouldUseViewTransition({ supported: false, webkitCompositing: false }),
		false
	);
	assert.equal(
		shouldUseViewTransition({ supported: false, webkitCompositing: true }),
		false
	);
});
