import assert from 'node:assert/strict';
import test from 'node:test';
import type { BubbleMode } from '../services/mod-host/types.ts';
import { acceptRevision, parseRevisionPayload, shouldSuppress } from './mod-host-logic.ts';

const MODES: BubbleMode[] = ['observe', 'hide-when-present', 'show-normal'];

test('shouldSuppress follows the plan truth table for every mode, owner and content', () => {
	for (const mode of MODES) {
		for (const owner of [null, 'local.bubble-control']) {
			for (const hasRealContent of [false, true]) {
				assert.equal(
					shouldSuppress({ revision: 1, bubble: { owner, mode } }, hasRealContent),
					mode === 'hide-when-present' && owner !== null && hasRealContent,
					JSON.stringify({ mode, owner, hasRealContent })
				);
			}
		}
	}
});

test('shouldSuppress fails open without a projection', () => {
	assert.equal(shouldSuppress(null, false), false);
	assert.equal(shouldSuppress(null, true), false);
});

test('acceptRevision accepts the initial, equal and newer revision only', () => {
	assert.equal(acceptRevision(-1, 0), true);
	assert.equal(acceptRevision(4, 4), true);
	assert.equal(acceptRevision(4, 5), true);
	assert.equal(acceptRevision(4, 3), false);
	assert.equal(acceptRevision(0, -1), false);
	assert.equal(acceptRevision(-1, -1), false);
	for (const malformed of [Number.NaN, Infinity, 1.5, -1, Number.MAX_SAFE_INTEGER + 1]) {
		assert.equal(acceptRevision(-1, malformed), false, String(malformed));
		assert.equal(acceptRevision(4, malformed), false, String(malformed));
	}
});

test('parseRevisionPayload accepts only a non-negative safe integer revision', () => {
	assert.equal(parseRevisionPayload({ revision: 0 }), 0);
	assert.equal(parseRevisionPayload({ revision: 7 }), 7);
	const rejected: unknown[] = [undefined, null, '7', 7, {}, { revision: '7' }, { revision: -1 }, { revision: 1.5 }, { revision: Number.NaN }];
	for (const payload of rejected) {
		assert.equal(parseRevisionPayload(payload), null, JSON.stringify(payload) ?? String(payload));
	}
});
