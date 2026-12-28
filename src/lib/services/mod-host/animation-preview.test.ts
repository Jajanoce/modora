import assert from 'node:assert/strict';
import { test } from 'node:test';
import { previewAnimation, type AnimationPreviewDeps } from './animation-preview.ts';

function createDeps(entries: Record<string, { id: string; url?: string | null } | null>) {
	const played: string[] = [];
	const navigated: string[] = [];
	const deps: AnimationPreviewDeps = {
		lookup(id) {
			return entries[id] ?? null;
		},
		setCurrentAnimation(url) {
			played.push(url);
		},
		goto(path) {
			navigated.push(path);
		},
		appPath: '/app',
	};
	return { deps, played, navigated };
}

test('animations.preview rejects invalid, unknown and unplayable ids without navigating', () => {
	const fixture = createDeps({
		vrma_01: { id: 'vrma_01', url: '/animations/VRMA_01.vrma' },
		blank: { id: 'blank', url: '' },
		missingUrl: { id: 'missingUrl', url: null },
		whitespace: { id: 'whitespace', url: '   ' },
	});
	const rejected = [
		[null, 'Animation id must be a string'],
		[[], 'Animation id must be a string'],
		[{}, 'Animation id must be a string'],
		[{ id: 1 }, 'Animation id must be a string'],
		[{ id: '' }, 'Animation id must be a string'],
		[{ id: 'vrma_01', extra: true }, 'Animation id must be a string'],
		[{ id: 'not a valid id!' }, 'Animation id is invalid'],
		[{ id: 'ghost' }, 'Unknown animation id: ghost'],
		[{ id: 'blank' }, 'Animation has no playable url: blank'],
		[{ id: 'missingUrl' }, 'Animation has no playable url: missingUrl'],
		[{ id: 'whitespace' }, 'Animation has no playable url: whitespace'],
	] as const;
	for (const [input, message] of rejected) {
		assert.deepEqual(previewAnimation(input, fixture.deps), { status: 'invalid', message }, message);
	}
	assert.deepEqual(fixture.played, []);
	assert.deepEqual(fixture.navigated, []);
});

test('animations.preview plays entry.url and navigates like AnimationRow, including custom vrma', () => {
	const fixture = createDeps({
		vrma_01: { id: 'vrma_01', url: '/animations/VRMA_01.vrma' },
		'sway-custom': { id: 'sway-custom', url: 'blob:http://localhost/sway.vrma' },
	});
	assert.deepEqual(previewAnimation({ id: 'vrma_01' }, fixture.deps), {
		status: 'ok',
		value: { id: 'vrma_01' },
	});
	assert.deepEqual(previewAnimation({ id: 'sway-custom' }, fixture.deps), {
		status: 'ok',
		value: { id: 'sway-custom' },
	});
	assert.deepEqual(fixture.played, ['/animations/VRMA_01.vrma', 'blob:http://localhost/sway.vrma']);
	assert.deepEqual(fixture.navigated, ['/app', '/app']);
});
