import test from 'node:test';
import assert from 'node:assert/strict';
import { BACKGROUND_PRESETS, backgroundToCss, coverCrop, drawSceneBackground, sanitizeSceneBackground } from './scene-backgrounds.ts';

const grid = { type: 'pattern', value: 'grid' } as const;

test('Modora grid is a selectable, theme-aware pattern and the default only when unset', () => {
	const preset = BACKGROUND_PRESETS.find(({ id }) => id === grid.value);
	assert.equal(preset?.label, 'Modora grid');
	assert.deepEqual(preset?.bg, grid);
	assert.match(backgroundToCss(grid) ?? '', /--z-ink.*40px 40px.*--z-stage/);
	for (const [raw, expected] of [[undefined, grid], [grid, grid], [{ type: 'default' }, { type: 'default' }], [{ type: 'pattern', value: 'unknown' }, { type: 'default' }]]) {
		assert.deepEqual(sanitizeSceneBackground(raw), expected);
	}
});

test('Modora grid draws the background and scales both sets of lines for a photo', () => {
	const fills: number[][] = [];
	const ctx = { globalAlpha: 1, save() {}, restore() {}, fillRect: (...rect: number[]) => fills.push(rect) };
	drawSceneBackground(ctx as unknown as CanvasRenderingContext2D, 100, 90, grid, 2);
	assert.deepEqual(fills, [[0, 0, 100, 90], [0, 0, 2, 90], [80, 0, 2, 90], [0, 0, 100, 2], [0, 80, 100, 2]]);
});

test('coverCrop returns the full source when aspects match', () => {
	assert.deepEqual(coverCrop(1600, 900, 800, 450), { sx: 0, sy: 0, sw: 1600, sh: 900 });
});

test('coverCrop trims the sides evenly for a wider source', () => {
	// 2:1 source into a 1:1 destination keeps the middle square
	assert.deepEqual(coverCrop(2000, 1000, 500, 500), { sx: 500, sy: 0, sw: 1000, sh: 1000 });
});

test('coverCrop trims top and bottom evenly for a taller source', () => {
	assert.deepEqual(coverCrop(1000, 2000, 500, 500), { sx: 0, sy: 500, sw: 1000, sh: 1000 });
});

test('coverCrop falls back to the full source for zero or negative sizes', () => {
	const full = { sx: 0, sy: 0, sw: 1600, sh: 900 };
	assert.deepEqual(coverCrop(1600, 900, 0, 450), full);
	assert.deepEqual(coverCrop(1600, 900, 800, -1), full);
	assert.deepEqual(coverCrop(0, 900, 800, 450), { sx: 0, sy: 0, sw: 0, sh: 900 });
});

test('sanitizeSceneBackground keeps image references with an id', () => {
	assert.deepEqual(sanitizeSceneBackground({ type: 'image', value: 'custom-1' }), {
		type: 'image',
		value: 'custom-1'
	});
	assert.deepEqual(sanitizeSceneBackground({ type: 'image', value: '' }), { type: 'default' });
	assert.deepEqual(sanitizeSceneBackground({ type: 'image' }), { type: 'default' });
});
