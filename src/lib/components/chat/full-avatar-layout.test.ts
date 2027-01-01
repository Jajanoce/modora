import test from 'node:test';
import assert from 'node:assert/strict';
import {
	advanceStableReferenceFreeze,
	computeFullAvatarLayout,
	createStableReferenceFreeze,
	defaultAvatarStageReference,
	liveAvatarReferenceKey,
	sanitizeAvatarStageReference,
	stableReferenceKey,
	FULL_AVATAR_BAND_BOTTOM,
	FULL_AVATAR_BAND_TOP,
	FULL_AVATAR_HORIZONTAL_GAP,
	FULL_AVATAR_LABEL_SPACE,
	FULL_AVATAR_MIN_CARD_WIDTH,
	FULL_AVATAR_ROW_GAP,
	FULL_AVATAR_VERTICAL_GAP,
	type AvatarStageReference
} from './full-avatar-layout.ts';

const near = (actual: number, expected: number, tolerance = 0.01) => {
	assert.ok(
		Math.abs(actual - expected) <= tolerance,
		`expected ${actual} to be within ${tolerance} of ${expected}`
	);
};

test('default avatar reference is deterministic and centered from the fitted framing', () => {
	const ref = defaultAvatarStageReference(1920, 1080);
	near(ref.bodyLeft, 761.4636, 0.01);
	near(ref.bodyRight, 1158.5364, 0.01);
	near(ref.bodyLeft + ref.bodyRight, 1920, 0.001);
});

test('sanitize accepts rest torso references, rejects malformed ones and ignores legacy face/band fields', () => {
	assert.equal(sanitizeAvatarStageReference(null), null);
	assert.equal(sanitizeAvatarStageReference({ bodyLeft: 10 }), null);
	assert.equal(sanitizeAvatarStageReference({ bodyLeft: 20, bodyRight: 10 }), null);
	assert.equal(
		sanitizeAvatarStageReference({
			bodyLeft: 10,
			bodyRight: 20,
			viewportWidth: Number.NaN
		}),
		null
	);
	assert.equal(
		sanitizeAvatarStageReference({
			bodyLeft: 10,
			bodyRight: 20,
			modelKey: 7
		}),
		null
	);
	assert.deepEqual(
		sanitizeAvatarStageReference({
			bodyLeft: 10,
			bodyRight: 20,
			viewportWidth: 960,
			viewportHeight: 600,
			modelKey: '/models/AvatarSample_B.vrm',
			displayMode: 'sidebar:full:right'
		}),
		{
			bodyLeft: 10,
			bodyRight: 20,
			viewportWidth: 960,
			viewportHeight: 600,
			modelKey: '/models/AvatarSample_B.vrm',
			displayMode: 'sidebar:full:right'
		}
	);
	const withLegacy = sanitizeAvatarStageReference({
		bodyLeft: 760,
		bodyRight: 1160,
		faceLeft: 0,
		faceRight: 1920,
		faceTop: 0,
		faceBottom: 1080,
		poses: [{ kind: 'face', left: 0, right: 1920, top: 0, bottom: 1080 }],
		bands: [{ top: 0, bottom: 1080, bodyLeft: 0, bodyRight: 1920 }]
	});
	assert.deepEqual(withLegacy, { bodyLeft: 760, bodyRight: 1160 });
});

test('body reference anchors both card edges the same 20px outside a symmetric rest torso with clear card gap', () => {
	for (const [width, height, reference] of [
		[1920, 1080, { bodyLeft: 760, bodyRight: 1160 }],
		[960, 1080, { bodyLeft: 280, bodyRight: 680 }],
		[960, 600, { bodyLeft: 372, bodyRight: 588 }]
	] as const) {
		const layout = computeFullAvatarLayout({
			viewportWidth: width,
			viewportHeight: height,
			reference,
			stackHeight: 108,
			cardCount: 2
		});
		assert.equal(layout.anchor, 'body');
		assert.equal(layout.modoraAnchor, 'body');
		assert.equal(layout.userAnchor, 'body');
		const leftGap = reference.bodyLeft - layout.modoraRight;
		const rightGap = layout.userLeft - reference.bodyRight;
		near(leftGap, FULL_AVATAR_HORIZONTAL_GAP);
		near(rightGap, FULL_AVATAR_HORIZONTAL_GAP);
		near(leftGap, rightGap);
		assert.ok(leftGap >= 16 && leftGap <= 24);
		assert.ok(rightGap >= 16 && rightGap <= 24);
		assert.ok(layout.modoraRight < layout.userLeft);
		assert.ok(layout.modoraWidth > 0);
		assert.ok(layout.userWidth > 0);
		assert.ok(layout.cardMaxHeight > 0);
	}
	const desktop = computeFullAvatarLayout({
		viewportWidth: 960,
		viewportHeight: 1080,
		reference: { bodyLeft: 280, bodyRight: 680 },
		stackHeight: 108,
		cardCount: 2
	});
	assert.equal(desktop.sideMargin, 24);
	const compact = computeFullAvatarLayout({
		viewportWidth: 700,
		viewportHeight: 800,
		reference: { bodyLeft: 210, bodyRight: 490 },
		stackHeight: 108,
		cardCount: 2
	});
	assert.equal(compact.sideMargin, 16);
});

test('symmetric rest torso anchors are symmetric about the avatar rest center line', () => {
	const center = 960;
	const reference = { bodyLeft: center - 230, bodyRight: center + 230 };
	const layout = computeFullAvatarLayout({
		viewportWidth: 1920,
		viewportHeight: 1080,
		reference,
		stackHeight: 108,
		cardCount: 2
	});
	const leftGap = reference.bodyLeft - layout.modoraRight;
	const rightGap = layout.userLeft - reference.bodyRight;
	assert.ok(Math.abs(leftGap - rightGap) <= 2);
	near(center - layout.modoraRight, layout.userLeft - center, 0.01);
});

test('normal two-card stacks sit at chest/shoulder height inside the 30-55% window band', () => {
	for (const [width, height, stackHeight] of [
		[1920, 1080, 108],
		[960, 1080, 108],
		[960, 600, 108],
		[960, 540, 108],
		[700, 800, 108]
	] as const) {
		const layout = computeFullAvatarLayout({
			viewportWidth: width,
			viewportHeight: height,
			reference: defaultAvatarStageReference(width, height),
			stackHeight,
			cardCount: 2
		});
		assert.ok(layout.stackTop >= height * FULL_AVATAR_BAND_TOP - 0.5);
		assert.ok(layout.stackBottom <= height * FULL_AVATAR_BAND_BOTTOM + 0.5);
		near(layout.stackBottom, height * FULL_AVATAR_BAND_BOTTOM);
		near(layout.stackTop, height * FULL_AVATAR_BAND_BOTTOM - stackHeight);
		near(layout.bottom + layout.stackBottom, height);
	}
});

test('tall long-message stacks stay inside the window and above the bottom reserve', () => {
	const layout = computeFullAvatarLayout({
		viewportWidth: 960,
		viewportHeight: 600,
		reference: { bodyLeft: 372, bodyRight: 588 },
		stackHeight: 396,
		cardCount: 2
	});
	assert.equal(layout.cardMaxHeight, 190);
	near(layout.bottom, 160);
	near(layout.stackBottom, 440);
	assert.ok(layout.stackTop >= 16);
	assert.ok(layout.stackTop < 600 * FULL_AVATAR_BAND_TOP);
	assert.ok(layout.stackTop + 396 <= 440);
	const oversized = computeFullAvatarLayout({
		viewportWidth: 960,
		viewportHeight: 600,
		reference: { bodyLeft: 372, bodyRight: 588 },
		stackHeight: 900,
		cardCount: 2
	});
	assert.equal(oversized.cardMaxHeight, 190);
	assert.ok(oversized.stackTop >= 16);
	assert.ok(oversized.stackBottom <= 440);
});

test('short viewports reduce the card height cap to keep the two-card stack in bounds', () => {
	const layout = computeFullAvatarLayout({
		viewportWidth: 960,
		viewportHeight: 400,
		reference: null,
		stackHeight: 300,
		cardCount: 2
	});
	assert.ok(layout.cardMaxHeight > 0);
	assert.ok(layout.cardMaxHeight < 190);
	const maxStack = layout.cardMaxHeight * 2 + layout.rowGap;
	assert.ok(layout.stackTop >= 16);
	assert.ok(layout.stackBottom <= 400 - 160 + 0.01);
	assert.ok(layout.stackTop + maxStack <= layout.stackBottom + 0.01);
});

test('same-side rows keep 16-20px of air plus label space', () => {
	assert.equal(FULL_AVATAR_ROW_GAP, FULL_AVATAR_VERTICAL_GAP + FULL_AVATAR_LABEL_SPACE);
	assert.ok(FULL_AVATAR_VERTICAL_GAP >= 16 && FULL_AVATAR_VERTICAL_GAP <= 20);
	assert.ok(FULL_AVATAR_LABEL_SPACE >= 10.5);
	const layout = computeFullAvatarLayout({
		viewportWidth: 1920,
		viewportHeight: 1080,
		reference: { bodyLeft: 760, bodyRight: 1160 },
		stackHeight: 300,
		cardCount: 3
	});
	assert.equal(layout.rowGap, FULL_AVATAR_ROW_GAP);
	assert.ok(layout.rowGap - FULL_AVATAR_LABEL_SPACE >= 16);
	assert.ok(layout.rowGap - FULL_AVATAR_LABEL_SPACE <= 20);
});

test('three-card stacks fit without overlap at 1920x1080, 960x1080 and 960x600', () => {
	for (const [width, height, reference] of [
		[1920, 1080, { bodyLeft: 760, bodyRight: 1160 }],
		[960, 1080, { bodyLeft: 280, bodyRight: 680 }],
		[960, 600, { bodyLeft: 372, bodyRight: 588 }]
	] as const) {
		const probe = computeFullAvatarLayout({
			viewportWidth: width,
			viewportHeight: height,
			reference,
			stackHeight: 0,
			cardCount: 3
		});
		const maxStack = probe.cardMaxHeight * 3 + probe.rowGap * 2;
		const layout = computeFullAvatarLayout({
			viewportWidth: width,
			viewportHeight: height,
			reference,
			stackHeight: maxStack,
			cardCount: 3
		});
		assert.ok(layout.cardMaxHeight >= 46, `${width}x${height} readable card cap ${layout.cardMaxHeight}`);
		assert.equal(layout.rowGap, FULL_AVATAR_ROW_GAP);
		assert.ok(layout.stackTop >= 16 - 0.01, `${width}x${height} stack top ${layout.stackTop}`);
		assert.ok(
			layout.stackBottom <= height - 160 + 0.01,
			`${width}x${height} stack bottom ${layout.stackBottom}`
		);
		assert.ok(
			layout.stackTop + maxStack <= layout.stackBottom + 0.01,
			`${width}x${height} overlap`
		);
	}
});

test('each side resolves independently when only one lane is insufficient, pinning that card to the gutter with readable width', () => {
	const reference = { bodyLeft: 760, bodyRight: 1790 };
	const layout = computeFullAvatarLayout({
		viewportWidth: 1920,
		viewportHeight: 1080,
		reference,
		stackHeight: 108,
		cardCount: 2
	});
	assert.equal(layout.modoraAnchor, 'body');
	assert.equal(layout.userAnchor, 'gutter');
	near(layout.modoraRight, 760 - FULL_AVATAR_HORIZONTAL_GAP);
	near(layout.modoraWidth, 760 - FULL_AVATAR_HORIZONTAL_GAP - 24);
	near(layout.userWidth, FULL_AVATAR_MIN_CARD_WIDTH);
	near(layout.userLeft, 1920 - 24 - FULL_AVATAR_MIN_CARD_WIDTH);
	assert.ok(layout.userWidth >= 200);
	// The pinned card may overlap the avatar torso.
	assert.ok(layout.userLeft < reference.bodyRight);
});

test('narrow geometry pins readable cards to the minimum window gutter and allows body overlap', () => {
	const reference = { bodyLeft: 60, bodyRight: 340 };
	const layout = computeFullAvatarLayout({
		viewportWidth: 400,
		viewportHeight: 800,
		reference,
		stackHeight: 108,
		cardCount: 2
	});
	assert.equal(layout.sideMargin, 16);
	assert.equal(layout.modoraAnchor, 'gutter');
	assert.equal(layout.userAnchor, 'gutter');
	near(layout.modoraWidth, FULL_AVATAR_MIN_CARD_WIDTH);
	near(layout.userWidth, FULL_AVATAR_MIN_CARD_WIDTH);
	near(layout.modoraRight, 16 + FULL_AVATAR_MIN_CARD_WIDTH);
	near(layout.userLeft, 400 - 16 - FULL_AVATAR_MIN_CARD_WIDTH);
	assert.ok(layout.modoraRight > reference.bodyLeft);
	assert.ok(layout.userLeft < reference.bodyRight);
	assert.equal('stageScale' in layout, false);
});

test('face-region coverage is ignored: cards stay body-anchored, visible and never suppressed', () => {
	const layout = computeFullAvatarLayout({
		viewportWidth: 960,
		viewportHeight: 1080,
		reference: {
			bodyLeft: 280,
			bodyRight: 680,
			faceLeft: 0,
			faceRight: 960,
			faceTop: 0,
			faceBottom: 1080,
			viewportWidth: 960,
			viewportHeight: 1080,
			modelKey: 'probe',
			displayMode: 'sidebar:full:right'
		} as unknown as AvatarStageReference,
		stackHeight: 108,
		cardCount: 2
	});
	assert.equal(layout.modoraAnchor, 'body');
	assert.equal(layout.userAnchor, 'body');
	near(layout.modoraRight, 280 - FULL_AVATAR_HORIZONTAL_GAP);
	near(layout.userLeft, 680 + FULL_AVATAR_HORIZONTAL_GAP);
	near(layout.stackBottom, 1080 * FULL_AVATAR_BAND_BOTTOM);
	assert.equal('impossible' in layout, false);
	assert.equal('faceRelocated' in layout, false);
	assert.equal('modoraSuppressed' in layout, false);
	assert.equal('userSuppressed' in layout, false);
	assert.equal('suppressedEntries' in layout, false);
});

test('short-message minimum widths keep narrower intrinsic cards body-anchored when the lane only needs a short line', () => {
	const reference = { bodyLeft: 160, bodyRight: 240 };
	const longCard = computeFullAvatarLayout({
		viewportWidth: 400,
		viewportHeight: 800,
		reference,
		stackHeight: 108,
		cardCount: 2
	});
	assert.equal(longCard.modoraAnchor, 'gutter');
	assert.equal(longCard.userAnchor, 'gutter');
	near(longCard.modoraWidth, FULL_AVATAR_MIN_CARD_WIDTH);
	near(longCard.userWidth, FULL_AVATAR_MIN_CARD_WIDTH);
	const shortCard = computeFullAvatarLayout({
		viewportWidth: 400,
		viewportHeight: 800,
		reference,
		stackHeight: 108,
		cardCount: 2,
		cardMinWidths: { modora: 100, user: 110 }
	});
	assert.equal(shortCard.modoraAnchor, 'body');
	assert.equal(shortCard.userAnchor, 'body');
	near(shortCard.modoraRight, 160 - FULL_AVATAR_HORIZONTAL_GAP);
	near(shortCard.userLeft, 240 + FULL_AVATAR_HORIZONTAL_GAP);
	near(shortCard.modoraWidth, 124);
	near(shortCard.userWidth, 124);
});

test('stale coordinates are rejected after resize or model change instead of inferring room', () => {
	const reference = {
		bodyLeft: 760,
		bodyRight: 1160,
		viewportWidth: 1920,
		viewportHeight: 1080,
		modelKey: '/models/AvatarSample_B.vrm'
	};
	const matching = computeFullAvatarLayout({
		viewportWidth: 1920,
		viewportHeight: 1080,
		modelKey: '/models/AvatarSample_B.vrm',
		reference,
		stackHeight: 108,
		cardCount: 2
	});
	assert.equal(matching.anchor, 'body');
	near(matching.modoraRight, 760 - FULL_AVATAR_HORIZONTAL_GAP);

	const default960 = defaultAvatarStageReference(960, 1080);
	const resized = computeFullAvatarLayout({
		viewportWidth: 960,
		viewportHeight: 1080,
		modelKey: '/models/AvatarSample_B.vrm',
		reference,
		stackHeight: 108,
		cardCount: 2
	});
	near(resized.modoraRight, default960.bodyLeft - FULL_AVATAR_HORIZONTAL_GAP);
	assert.ok(Math.abs(resized.modoraRight - matching.modoraRight) > 400);

	const default1920 = defaultAvatarStageReference(1920, 1080);
	const switched = computeFullAvatarLayout({
		viewportWidth: 1920,
		viewportHeight: 1080,
		modelKey: '/models/Vita.vrm',
		reference,
		stackHeight: 108,
		cardCount: 2
	});
	near(switched.modoraRight, default1920.bodyLeft - FULL_AVATAR_HORIZONTAL_GAP);
	assert.ok(switched.modoraRight > 740);
});

test('moving the avatar reference moves the card anchors instead of using a fixed inset', () => {
	const base = { bodyLeft: 760, bodyRight: 1160 };
	const moved = { bodyLeft: 700, bodyRight: 1220 };
	const a = computeFullAvatarLayout({
		viewportWidth: 1920,
		viewportHeight: 1080,
		reference: base,
		stackHeight: 108,
		cardCount: 2
	});
	const b = computeFullAvatarLayout({
		viewportWidth: 1920,
		viewportHeight: 1080,
		reference: moved,
		stackHeight: 108,
		cardCount: 2
	});
	near(a.modoraRight - b.modoraRight, base.bodyLeft - moved.bodyLeft);
	near(b.userLeft - a.userLeft, moved.bodyRight - base.bodyRight);
	assert.ok(a.modoraRight !== b.modoraRight);
	assert.ok(a.userLeft !== b.userLeft);
});

test('stable reference key changes with avatar model, viewport, mode and model generation', () => {
	const base = stableReferenceKey({
		viewportWidth: 1920,
		viewportHeight: 1080,
		modelKey: '/models/A.vrm',
		displayMode: 'sidebar:full:right',
		modelGeneration: 1
	});
	assert.notEqual(
		base,
		stableReferenceKey({ viewportWidth: 960, viewportHeight: 1080, modelKey: '/models/A.vrm', displayMode: 'sidebar:full:right', modelGeneration: 1 })
	);
	assert.notEqual(
		base,
		stableReferenceKey({ viewportWidth: 1920, viewportHeight: 600, modelKey: '/models/A.vrm', displayMode: 'sidebar:full:right', modelGeneration: 1 })
	);
	assert.notEqual(
		base,
		stableReferenceKey({ viewportWidth: 1920, viewportHeight: 1080, modelKey: '/models/B.vrm', displayMode: 'sidebar:full:right', modelGeneration: 1 })
	);
	assert.notEqual(
		base,
		stableReferenceKey({ viewportWidth: 1920, viewportHeight: 1080, modelKey: '/models/A.vrm', displayMode: 'sidebar:full:left', modelGeneration: 1 })
	);
	assert.notEqual(
		base,
		stableReferenceKey({ viewportWidth: 1920, viewportHeight: 1080, modelKey: '/models/A.vrm', displayMode: 'sidebar:full:right', modelGeneration: 2 })
	);
	assert.equal(
		base,
		stableReferenceKey({ viewportWidth: 1920, viewportHeight: 1080, modelKey: '/models/A.vrm', displayMode: 'sidebar:full:right', modelGeneration: 1 })
	);
});

test('stable reference freeze samples a short settle window, then ignores animation frames until the key changes', () => {
	const options = { settleMs: 1000, minSamples: 3 };
	const first = advanceStableReferenceFreeze(createStableReferenceFreeze(), 'key-a', 0, options);
	assert.equal(first.keyChanged, true);
	assert.equal(first.phase, 'sampling');
	assert.equal(first.state.samples, 1);
	assert.equal(first.state.frozen, false);

	const second = advanceStableReferenceFreeze(first.state, 'key-a', 400, options);
	assert.equal(second.keyChanged, false);
	assert.equal(second.phase, 'sampling');
	assert.equal(second.state.samples, 2);

	const third = advanceStableReferenceFreeze(second.state, 'key-a', 700, options);
	assert.equal(third.phase, 'sampling');
	assert.equal(third.state.samples, 3);
	assert.equal(third.state.frozen, false);

	const frozen = advanceStableReferenceFreeze(third.state, 'key-a', 1100, options);
	assert.equal(frozen.keyChanged, false);
	assert.equal(frozen.phase, 'freeze');
	assert.equal(frozen.state.frozen, true);

	const ignored = advanceStableReferenceFreeze(frozen.state, 'key-a', 5000, options);
	assert.equal(ignored.keyChanged, false);
	assert.equal(ignored.phase, 'frozen');
	assert.equal(ignored.state, frozen.state);

	const reset = advanceStableReferenceFreeze(ignored.state, 'key-b', 5200, options);
	assert.equal(reset.keyChanged, true);
	assert.equal(reset.phase, 'sampling');
	assert.equal(reset.state.frozen, false);
	assert.equal(reset.state.key, 'key-b');
	assert.equal(reset.state.startedAt, 5200);
	assert.equal(reset.state.samples, 1);
});

test('live rest reference key ignores contour changes but changes with viewport, model or display mode', () => {
	const base = {
		bodyLeft: 760,
		bodyRight: 1160,
		viewportWidth: 1920,
		viewportHeight: 1080,
		modelKey: '/models/A.vrm',
		displayMode: 'sidebar:full:right'
	};
	const key = liveAvatarReferenceKey(base);
	assert.ok(key);
	assert.equal(liveAvatarReferenceKey({ ...base, bodyLeft: 700, bodyRight: 1220 }), key);
	assert.notEqual(liveAvatarReferenceKey({ ...base, viewportWidth: 960 }), key);
	assert.notEqual(liveAvatarReferenceKey({ ...base, viewportHeight: 600 }), key);
	assert.notEqual(liveAvatarReferenceKey({ ...base, modelKey: '/models/B.vrm' }), key);
	assert.notEqual(liveAvatarReferenceKey({ ...base, displayMode: 'sidebar:full:left' }), key);
	assert.equal(liveAvatarReferenceKey({ bodyLeft: 760, bodyRight: 1160 }), null);
	assert.equal(liveAvatarReferenceKey(null), null);
});
