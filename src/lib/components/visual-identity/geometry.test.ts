import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
	ARC_COMPACT_STROKE, ARC_STROKE, ARC_VIEWBOX_SIZE, arcSegments, ringGeometry,
	SEG_RING_SIZE, segmentedRings
} from './geometry.ts';

test('ZSegRings fits three segmented quarter circles with a 35% gap', () => {
	assert.equal(SEG_RING_SIZE, 230);
	const rings = segmentedRings();
	assert.equal(rings.length, 3);
	for (const [index, [ratio, count, stroke]] of [[0.9, 22, 5], [0.68, 17, 4], [0.46, 12, 3]].entries()) {
		const ring = rings[index];
		assert.equal(ring.radius, ratio * 230);
		assert.equal(ring.stroke, stroke);
		assert.ok(ring.radius + stroke / 2 < 230);
		assert.ok(Math.abs((ring.arc + ring.gap) * count - Math.PI * ring.radius / 2) < 1e-9);
		assert.ok(Math.abs(ring.gap / (ring.arc + ring.gap) - 0.35) < 1e-9);
	}
});

test('ZArc draws 28 equal segments clockwise from 135° with a 24% gap', () => {
	const segments = arcSegments(60, true);
	assert.equal(segments.length, 28);
	const step = 270 / 28;
	for (const [{ path }, i] of segments.map((segment, index) => [segment, index] as const)) {
		const match = /^M (\S+) (\S+) A (\S+) \3 0 0 1 (\S+) (\S+)$/.exec(path);
		assert.ok(match, path);
		const [, x1, y1, radius, x2, y2] = match.map(Number);
		for (const [x, y, angle] of [[x1, y1, 135 + i * step], [x2, y2, 135 + (i + 0.76) * step]]) {
			const radians = angle * Math.PI / 180;
			assert.ok(Math.abs(x - (100 + radius * Math.cos(radians))) < 0.001);
			assert.ok(Math.abs(y - (100 + radius * Math.sin(radians))) < 0.001);
		}
		assert.ok(radius > 0 && radius <= 92);
	}
});

test('ZArc rounds and clamps the fill, preserving the same geometry when muted', () => {
	const states = (value: number, active = true) => arcSegments(value, active).map(({ state }) => state);
	const pattern = (count: number, on = 'lit') => Array.from({ length: 28 }, (_, i) => i < count ? on : 'off');
	for (const [value, count] of [[-1, 0], [0, 0], [1.7, 0], [1.8, 1], [60, 17], [100, 28], [101, 28], [NaN, 0], [Infinity, 0]]) {
		assert.deepEqual(states(value), pattern(count));
	}
	assert.deepEqual(states(60, false), pattern(17, 'muted'));
	assert.deepEqual(arcSegments(60, false).map(({ path }) => path), arcSegments(0, true).map(({ path }) => path));
});

test('ZArc is a static decorative viewport with two stroke widths and three paint states', () => {
	const markup = readFileSync(new URL('./ZArc.svelte', import.meta.url), 'utf8');
	for (const binding of ['viewBox="0 0 {ARC_VIEWBOX_SIZE} {ARC_VIEWBOX_SIZE}"', 'width={ARC_VIEWBOX_SIZE}', 'height={ARC_VIEWBOX_SIZE}',
		'aria-hidden="true"', 'focusable="false"', 'stroke-width={compact ? ARC_COMPACT_STROKE : ARC_STROKE}',
		'arcSegments(value, active)', 'd={path}', 'data-state={state}']) assert.ok(markup.includes(binding), binding);
	assert.match(markup, /stroke:\s*var\(--color-signal\)/);
	assert.match(markup, /\[data-state="muted"\][^{}]*\{[^{}]*stroke-opacity:\s*0\.40/);
	assert.match(markup, /\[data-state="off"\][^{}]*\{[^{}]*stroke-opacity:\s*0\.16/);
	assert.doesNotMatch(markup, /animation\s*:|setInterval|setTimeout/);
});

test('ZRings calculates corner radii and includes the outer half-stroke', () => {
	assert.deepEqual(ringGeometry(4, 44), { size: 177, radii: [44, 88, 132, 176] });
	assert.deepEqual(ringGeometry(2.5, 36), { size: 73, radii: [36, 72] });
});

test('ZRings uses an empty, valid viewport for nonpositive or nonfinite geometry', () => {
	for (const value of [0, -1, NaN, Infinity, -Infinity]) {
		assert.deepEqual(ringGeometry(value, 44), { size: 1, radii: [] });
		assert.deepEqual(ringGeometry(4, value), { size: 1, radii: [] });
	}
	assert.deepEqual(ringGeometry(2, Number.MAX_VALUE), { size: 1, radii: [] });
});

test('ZArc radius and the largest half stroke fit the shared viewport', () => {
	assert.equal(ARC_VIEWBOX_SIZE, 200);
	assert.equal(ARC_STROKE, 16);
	assert.equal(ARC_COMPACT_STROKE, 14);
	const radius = Number(arcSegments(0, false)[0].path.split(' A ')[1].split(' ')[0]);
	assert.ok(radius + Math.max(ARC_STROKE, ARC_COMPACT_STROKE) / 2 <= ARC_VIEWBOX_SIZE / 2);
});
