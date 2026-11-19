import test from 'node:test';
import assert from 'node:assert/strict';
import { presizeCanvas } from './canvas-presize.ts';

const canvas = (cw: number, ch: number) => ({ width: 300, height: 150, clientWidth: cw, clientHeight: ch });

test('presizeCanvas: sets the backing store to client size times dpr (floored, like three.js setSize)', () => {
	const c = canvas(1265, 687);
	assert.equal(presizeCanvas(c, 1), true);
	assert.deepEqual([c.width, c.height], [1265, 687]);
	const d = canvas(401, 333);
	assert.equal(presizeCanvas(d, 1.5), true);
	assert.deepEqual([d.width, d.height], [Math.floor(401 * 1.5), Math.floor(333 * 1.5)]);
});

test('presizeCanvas: zero, negative or non-finite client size leaves the canvas untouched', () => {
	for (const [w, h] of [
		[0, 0],
		[0, 600],
		[800, 0],
		[-5, 100],
		[Number.NaN, 100],
		[100, Number.POSITIVE_INFINITY]
	]) {
		const c = canvas(w, h);
		assert.equal(presizeCanvas(c, 1), false);
		assert.deepEqual([c.width, c.height], [300, 150]);
	}
});

test('presizeCanvas: invalid dpr leaves the canvas untouched', () => {
	for (const dpr of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
		const c = canvas(800, 600);
		assert.equal(presizeCanvas(c, dpr), false);
		assert.deepEqual([c.width, c.height], [300, 150]);
	}
});

test('presizeCanvas: already at the target size performs no write (no needless buffer reset)', () => {
	let writes = 0;
	const c = {
		_w: 800,
		_h: 600,
		clientWidth: 800,
		clientHeight: 600,
		get width() {
			return this._w;
		},
		set width(v: number) {
			writes++;
			this._w = v;
		},
		get height() {
			return this._h;
		},
		set height(v: number) {
			writes++;
			this._h = v;
		}
	};
	assert.equal(presizeCanvas(c, 1), false);
	assert.equal(writes, 0);
});

test('presizeCanvas: a zero floor result (tiny size) is ignored', () => {
	const c = canvas(1, 1);
	assert.equal(presizeCanvas(c, 0.4), false);
	assert.deepEqual([c.width, c.height], [300, 150]);
});
