import test from 'node:test';
import assert from 'node:assert/strict';
import {
	advanceStableReferenceFreeze,
	computeFullAvatarBandRanges,
	computeFullAvatarLayout,
	createStableReferenceFreeze,
	defaultAvatarStageReference,
	liveAvatarReferenceKey,
	sanitizeAvatarStageReference,
	stableReferenceKey,
	FULL_AVATAR_BAND_BOTTOM,
	FULL_AVATAR_BAND_TOP,
	FULL_AVATAR_HORIZONTAL_GAP,
	FULL_AVATAR_MIN_CARD_WIDTH,
	FULL_AVATAR_VERTICAL_GAP
} from './full-avatar-layout.ts';

const near = (actual: number, expected: number, tolerance = 0.01) => {
	assert.ok(
		Math.abs(actual - expected) <= tolerance,
		`expected ${actual} to be within ${tolerance} of ${expected}`
	);
};

type PoseRect = { kind: 'body' | 'face'; left: number; right: number; top: number; bottom: number };

const profileReference = (
	bodyLeft: number,
	bodyRight: number,
	faceLeft: number,
	faceRight: number,
	poses: PoseRect[],
	extra: Record<string, unknown> = {}
) => ({ bodyLeft, bodyRight, faceLeft, faceRight, poses, ...extra });

test('default avatar reference is deterministic and centered from the fitted framing', () => {
	const ref = defaultAvatarStageReference(1920, 1080);
	near(ref.bodyLeft, 761.4636, 0.01);
	near(ref.bodyRight, 1158.5364, 0.01);
	near(ref.faceLeft, 835.2384, 0.01);
	near(ref.faceRight, 1084.7616, 0.01);
	near(ref.bodyLeft + ref.bodyRight, 1920, 0.001);
	assert.ok(ref.faceLeft > ref.bodyLeft);
	assert.ok(ref.faceRight < ref.bodyRight);
});

test('sanitize rejects incomplete, inverted or malformed references and keeps valid pose metadata', () => {
	assert.equal(sanitizeAvatarStageReference(null), null);
	assert.equal(sanitizeAvatarStageReference({ bodyLeft: 10 }), null);
	assert.equal(
		sanitizeAvatarStageReference({ bodyLeft: 20, bodyRight: 10, faceLeft: 5, faceRight: 15 }),
		null
	);
	assert.equal(
		sanitizeAvatarStageReference({
			bodyLeft: 10,
			bodyRight: 20,
			faceLeft: 12,
			faceRight: 18,
			poses: [{ kind: 'body', left: 30, right: 20, top: 0, bottom: 10 }]
		}),
		null
	);
	assert.equal(
		sanitizeAvatarStageReference({
			bodyLeft: 10,
			bodyRight: 20,
			faceLeft: 12,
			faceRight: 18,
			bands: [{ top: 10, bottom: 20, bodyLeft: 30, bodyRight: 20 }]
		}),
		null
	);
	assert.deepEqual(
		sanitizeAvatarStageReference({
			bodyLeft: 10,
			bodyRight: 20,
			faceLeft: 12,
			faceRight: 18,
			viewportWidth: 960,
			viewportHeight: 600,
			modelKey: '/models/AvatarSample_B.vrm',
			bands: [{ top: 100, bottom: 140, bodyLeft: 11, bodyRight: 19 }],
			poses: [{ kind: 'body', left: 11, right: 19, top: 100, bottom: 140 }]
		}),
		{
			bodyLeft: 10,
			bodyRight: 20,
			faceLeft: 12,
			faceRight: 18,
			viewportWidth: 960,
			viewportHeight: 600,
			modelKey: '/models/AvatarSample_B.vrm',
			bands: [{ top: 100, bottom: 140, bodyLeft: 11, bodyRight: 19 }],
			poses: [{ kind: 'body', left: 11, right: 19, top: 100, bottom: 140 }]
		}
	);
});

test('body reference anchors both card edges 20px outside the torso with clear card gap', () => {
	for (const [width, height, reference] of [
		[1920, 1080, { bodyLeft: 760, bodyRight: 1160, faceLeft: 840, faceRight: 1080 }],
		[960, 1080, { bodyLeft: 280, bodyRight: 680, faceLeft: 360, faceRight: 600 }],
		[960, 600, { bodyLeft: 372, bodyRight: 588, faceLeft: 414, faceRight: 546 }]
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
		assert.equal(layout.impossible, false);
		near(reference.bodyLeft - layout.modoraRight, FULL_AVATAR_HORIZONTAL_GAP);
		near(layout.userLeft - reference.bodyRight, FULL_AVATAR_HORIZONTAL_GAP);
		assert.ok(reference.bodyLeft - layout.modoraRight >= 16);
		assert.ok(reference.bodyLeft - layout.modoraRight <= 24);
		assert.ok(layout.modoraRight < layout.userLeft);
		assert.ok(layout.modoraWidth > 0);
		assert.ok(layout.userWidth > 0);
		assert.ok(layout.cardMaxHeight > 0);
	}
	// Side margins follow the compact breakpoint.
	const desktop = computeFullAvatarLayout({
		viewportWidth: 960,
		viewportHeight: 1080,
		reference: { bodyLeft: 280, bodyRight: 680, faceLeft: 360, faceRight: 600 },
		stackHeight: 108,
		cardCount: 2
	});
	assert.equal(desktop.sideMargin, 24);
	const compact = computeFullAvatarLayout({
		viewportWidth: 700,
		viewportHeight: 800,
		reference: { bodyLeft: 210, bodyRight: 490, faceLeft: 262, faceRight: 438 },
		stackHeight: 108,
		cardCount: 2
	});
	assert.equal(compact.sideMargin, 16);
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
		reference: { bodyLeft: 372, bodyRight: 588, faceLeft: 414, faceRight: 546 },
		stackHeight: 396,
		cardCount: 2
	});
	assert.equal(layout.cardMaxHeight, 190);
	near(layout.bottom, 160);
	near(layout.stackBottom, 440);
	assert.ok(layout.stackTop >= 16);
	assert.ok(layout.stackTop < 600 * FULL_AVATAR_BAND_TOP);
	assert.ok(layout.stackTop + 396 <= 440);
	// Before the measured height settles, an over-tall measurement cannot
	// push the stack past the top or bottom limits.
	const oversized = computeFullAvatarLayout({
		viewportWidth: 960,
		viewportHeight: 600,
		reference: { bodyLeft: 372, bodyRight: 588, faceLeft: 414, faceRight: 546 },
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
	const maxStack = layout.cardMaxHeight * 2 + FULL_AVATAR_VERTICAL_GAP;
	assert.ok(layout.stackTop >= 16);
	assert.ok(layout.stackBottom <= 400 - 160 + 0.01);
	assert.ok(layout.stackTop + maxStack <= layout.stackBottom + 0.01);
});

test('independent pose profile extents anchor each side at the actual card vertical band', () => {
	// The flat summary spans a wide overall pose, but at the card band only
	// the narrower arm/torso slice is present. A higher box outside the card
	// vertical range must not reserve room at card height.
	const reference = profileReference(
		300,
		1700,
		950,
		1100,
		[
			{ kind: 'body', left: 300, right: 1700, top: 300, bottom: 400 },
			{ kind: 'body', left: 900, right: 1350, top: 450, bottom: 620 },
			{ kind: 'face', left: 950, right: 1100, top: 150, bottom: 450 }
		]
	);
	const layout = computeFullAvatarLayout({
		viewportWidth: 1920,
		viewportHeight: 1080,
		reference,
		stackHeight: 108,
		cardCount: 2
	});
	assert.equal(layout.modoraAnchor, 'body');
	assert.equal(layout.userAnchor, 'body');
	near(layout.modoraRight, 900 - FULL_AVATAR_HORIZONTAL_GAP);
	near(layout.userLeft, 1350 + FULL_AVATAR_HORIZONTAL_GAP);
	assert.ok(layout.modoraRight < layout.userLeft);
});

test('each side resolves independently when only one lane is insufficient, pinning that card to the gutter with readable width', () => {
	const reference = { bodyLeft: 760, bodyRight: 1790, faceLeft: 840, faceRight: 1080 };
	const layout = computeFullAvatarLayout({
		viewportWidth: 1920,
		viewportHeight: 1080,
		reference,
		stackHeight: 108,
		cardCount: 2
	});
	assert.equal(layout.impossible, false);
	assert.equal(layout.modoraAnchor, 'body');
	assert.equal(layout.userAnchor, 'gutter');
	near(layout.modoraRight, 760 - FULL_AVATAR_HORIZONTAL_GAP);
	near(layout.userWidth, FULL_AVATAR_MIN_CARD_WIDTH);
	near(layout.userLeft, 1920 - 24 - FULL_AVATAR_MIN_CARD_WIDTH);
	assert.ok(layout.userWidth >= 200);
	// Insufficient lane may overlap the torso/arm, but never the face.
	assert.ok(layout.userLeft < reference.bodyRight);
	assert.ok(layout.userLeft >= reference.faceRight + 16);
	assert.ok(layout.modoraRight <= reference.bodyLeft - 16);
});

test('L18 narrow geometry pins readable cards to the minimum window gutter, allows body overlap and never crosses the face', () => {
	const reference = profileReference(60, 340, 112, 288, [
		{ kind: 'body', left: 60, right: 340, top: 0, bottom: 800 },
		{ kind: 'face', left: 112, right: 288, top: 80, bottom: 280 }
	]);
	const layout = computeFullAvatarLayout({
		viewportWidth: 400,
		viewportHeight: 800,
		reference,
		stackHeight: 108,
		cardCount: 2
	});
	assert.equal(layout.impossible, false);
	assert.equal(layout.sideMargin, 16);
	assert.equal(layout.modoraAnchor, 'gutter');
	assert.equal(layout.userAnchor, 'gutter');
	near(layout.modoraWidth, FULL_AVATAR_MIN_CARD_WIDTH);
	near(layout.userWidth, FULL_AVATAR_MIN_CARD_WIDTH);
	near(layout.modoraRight, 16 + FULL_AVATAR_MIN_CARD_WIDTH);
	near(layout.userLeft, 400 - 16 - FULL_AVATAR_MIN_CARD_WIDTH);
	assert.ok(layout.modoraRight > reference.bodyLeft);
	assert.ok(layout.userLeft < reference.bodyRight);
	assert.ok(layout.stackBottom - 108 - 10 > 280);
	assert.equal('stageScale' in layout, false);
});

test('L18 face safety uses the card band and a bounded downward adjustment inside the chest region', () => {
	const reference = {
		bodyLeft: 280,
		bodyRight: 900,
		faceLeft: 360,
		faceRight: 780,
		faceTop: 120,
		faceBottom: 490
	};
	const layout = computeFullAvatarLayout({
		viewportWidth: 960,
		viewportHeight: 1080,
		reference,
		stackHeight: 108,
		cardCount: 2
	});
	assert.equal(layout.impossible, false);
	assert.ok(layout.stackBottom >= 608 - 0.01);
	assert.ok(layout.stackBottom <= 1080 * FULL_AVATAR_BAND_BOTTOM + 1080 * 0.08 + 0.01);
	assert.ok(layout.stackBottom - 108 - 10 >= reference.faceBottom - 0.01);
	assert.equal('stageScale' in layout, false);
});

test('L20 face-safe band search crosses the former ±8% cap for centered and leaning faces with readable edge cards', () => {
	const centered = computeFullAvatarLayout({
		viewportWidth: 960,
		viewportHeight: 1080,
		reference: {
			bodyLeft: 20,
			bodyRight: 940,
			faceLeft: 385,
			faceRight: 615,
			faceTop: 180,
			faceBottom: 560
		},
		stackHeight: 150,
		cardCount: 2
	});
	assert.equal(centered.impossible, false);
	assert.equal(centered.faceRelocated, false);
	near(centered.stackBottom, 1080 * FULL_AVATAR_BAND_BOTTOM);

	for (const reference of [
		{ bodyLeft: 20, bodyRight: 940, faceLeft: 430, faceRight: 730, faceTop: 120, faceBottom: 608 },
		{ bodyLeft: 20, bodyRight: 940, faceLeft: 120, faceRight: 430, faceTop: 120, faceBottom: 608 }
	]) {
		const layout = computeFullAvatarLayout({
			viewportWidth: 960,
			viewportHeight: 1080,
			reference,
			stackHeight: 150,
			cardCount: 2
		});
		assert.equal(layout.impossible, false);
		assert.equal(layout.faceRelocated, true);
		assert.ok(layout.stackBottom >= 608 + 150 + 12 - 0.01);
		assert.ok(layout.stackBottom <= 1080 - 160 + 0.01);
		assert.ok(layout.stackBottom > 1080 * FULL_AVATAR_BAND_BOTTOM + 1080 * 0.08);
		assert.equal(layout.modoraAnchor, 'gutter');
		assert.equal(layout.userAnchor, 'gutter');
		near(layout.modoraWidth, FULL_AVATAR_MIN_CARD_WIDTH);
		near(layout.userWidth, FULL_AVATAR_MIN_CARD_WIDTH);
		near(layout.modoraRight, 24 + FULL_AVATAR_MIN_CARD_WIDTH);
		near(layout.userLeft, 960 - 24 - FULL_AVATAR_MIN_CARD_WIDTH);
		assert.ok(layout.stackTop - 12 >= reference.faceBottom - 0.01);
	}
});

test('L20 a face covering the whole available placement area is reported as a true geometric conflict', () => {
	const layout = computeFullAvatarLayout({
		viewportWidth: 960,
		viewportHeight: 1080,
		reference: {
			bodyLeft: 0,
			bodyRight: 960,
			faceLeft: 0,
			faceRight: 960,
			faceTop: 0,
			faceBottom: 1080
		},
		stackHeight: 150,
		cardCount: 2
	});
	assert.equal(layout.impossible, true);
	assert.equal(layout.anchor, 'impossible');
	assert.equal(layout.faceRelocated, true);
});

test('R4-001 tall stack uses each entry vertical bounds, role and order before suppression', () => {
	const base = { viewportWidth: 960, viewportHeight: 1080, stackHeight: 340, cardCount: 2 };
	const feasibleRef = { bodyLeft: 436, bodyRight: 902, faceLeft: 436, faceRight: 730, faceTop: 232, faceBottom: 608 };
	const entries = [{ role: 'modora' as const, height: 162 }, { role: 'user' as const, height: 162 }];
	const feasible = computeFullAvatarLayout({ ...base, reference: feasibleRef, entries });
	assert.deepEqual(feasible.suppressedEntries, [false, false]);
	assert.equal(feasible.impossible, false); assert.equal(feasible.userSuppressed, false);
	assert.ok(feasible.stackTop + 162 + 16 - 12 > feasibleRef.faceBottom);
	assert.equal(feasible.userLeft, 736);
	assert.equal(feasible.modoraRight, 224);
	const blocked = computeFullAvatarLayout({ ...base, reference: { ...feasibleRef, faceBottom: 760 }, entries });
	assert.deepEqual(blocked.suppressedEntries, [false, true]);
	assert.equal(blocked.modoraSuppressed, false); assert.equal(blocked.userSuppressed, true);
	assert.ok(blocked.modoraRight <= feasibleRef.faceLeft - 16);
	const duplicate = computeFullAvatarLayout({ ...base, reference: feasibleRef, entries: [{ role: 'user', height: 162 }, { role: 'user', height: 162 }] });
	assert.deepEqual(duplicate.suppressedEntries, [true, false]);
});

test('L21 true conflict suppresses both roles and restores both when a safe band exists', () => {
	const blockedReference = {
		bodyLeft: 0,
		bodyRight: 960,
		faceLeft: 0,
		faceRight: 960,
		faceTop: 0,
		faceBottom: 1080
	};
	const blocked = computeFullAvatarLayout({
		viewportWidth: 960,
		viewportHeight: 1080,
		reference: blockedReference,
		stackHeight: 150,
		cardCount: 2
	});
	assert.equal(blocked.impossible, true);
	assert.equal(blocked.faceRelocated, true);
	assert.equal(blocked.modoraSuppressed, true);
	assert.equal(blocked.userSuppressed, true);

	const restored = computeFullAvatarLayout({
		viewportWidth: 960,
		viewportHeight: 1080,
		reference: { bodyLeft: 280, bodyRight: 680, faceLeft: 360, faceRight: 600, faceTop: 120, faceBottom: 450 },
		stackHeight: 150,
		cardCount: 2
	});
	assert.equal(restored.impossible, false);
	assert.equal(restored.faceRelocated, false);
	assert.equal(restored.modoraSuppressed, false);
	assert.equal(restored.userSuppressed, false);
	assert.equal('stageScale' in restored, false);
});

test('L21 only the conflicting side is suppressed while the surviving side stays face-safe and deterministic', () => {
	const rightBlockedReference = {
		bodyLeft: 20,
		bodyRight: 940,
		faceLeft: 730,
		faceRight: 960,
		faceTop: 0,
		faceBottom: 1080
	};
	const right = computeFullAvatarLayout({
		viewportWidth: 960,
		viewportHeight: 1080,
		reference: rightBlockedReference,
		stackHeight: 150,
		cardCount: 2
	});
	assert.equal(right.impossible, true);
	assert.equal(right.faceRelocated, true);
	assert.equal(right.modoraSuppressed, false);
	assert.equal(right.userSuppressed, true);
	assert.ok(right.modoraRight <= rightBlockedReference.faceLeft - 16);
	assert.equal(right.userAnchor, 'gutter');
	const repeated = computeFullAvatarLayout({
		viewportWidth: 960,
		viewportHeight: 1080,
		reference: rightBlockedReference,
		stackHeight: 150,
		cardCount: 2
	});
	assert.equal(repeated.modoraSuppressed, false);
	assert.equal(repeated.userSuppressed, true);
	assert.equal(repeated.stackBottom, right.stackBottom);

	const leftBlockedReference = {
		bodyLeft: 20,
		bodyRight: 940,
		faceLeft: 0,
		faceRight: 230,
		faceTop: 0,
		faceBottom: 1080
	};
	const left = computeFullAvatarLayout({
		viewportWidth: 960,
		viewportHeight: 1080,
		reference: leftBlockedReference,
		stackHeight: 150,
		cardCount: 2
	});
	assert.equal(left.impossible, true);
	assert.equal(left.modoraSuppressed, true);
	assert.equal(left.userSuppressed, false);
	assert.ok(left.userLeft >= leftBlockedReference.faceRight + 16);
});

test('L18 short-message minimum widths keep narrower intrinsic cards body-anchored when the lane only needs a short line', () => {
	const reference = profileReference(160, 240, 180, 220, [
		{ kind: 'body', left: 160, right: 240, top: 0, bottom: 800 },
		{ kind: 'face', left: 180, right: 220, top: 20, bottom: 60 }
	]);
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

test('L20 full-height face conflict is reported impossible without certifying a face-clear placement', () => {
	const reference = { bodyLeft: 20, bodyRight: 380, faceLeft: 50, faceRight: 350 };
	const layout = computeFullAvatarLayout({
		viewportWidth: 400,
		viewportHeight: 800,
		reference,
		stackHeight: 108,
		cardCount: 2
	});
	assert.equal(layout.impossible, true);
	assert.equal(layout.anchor, 'impossible');
	assert.equal(layout.faceRelocated, true);
	assert.equal('stageScale' in layout, false);
	assert.equal('fallback' in layout, false);
});

test('L14 correction: absent lanes, visible-role recovery and face-safe oversized geometry', () => {
	const base = { viewportWidth: 400, viewportHeight: 800, stackHeight: 108, cardCount: 2, compact: true };
	const absent = computeFullAvatarLayout({ ...base, reference: null, avatarAbsent: true });
	assert.equal(absent.impossible, false); assert.equal(absent.modoraAnchor, 'gutter');
	assert.ok(absent.modoraWidth >= FULL_AVATAR_MIN_CARD_WIDTH && absent.userWidth >= FULL_AVATAR_MIN_CARD_WIDTH);
	assert.equal(computeFullAvatarLayout({ ...base, reference: null }).impossible, true);
	const ranges = computeFullAvatarBandRanges({ ...base, stackHeight: 46, cardCount: 1 });
	const bands = ranges.map((range) => ({ top: range.top, bottom: range.bottom, bodyLeft: 50, bodyRight: range.bottom >= 392 ? 355 : 260 }));
	const oneRole = computeFullAvatarLayout({
		...base,
		stackHeight: 46,
		cardCount: 1,
		visibleRoles: { modora: false, user: true },
		reference: { bodyLeft: 50, bodyRight: 355, faceLeft: 100, faceRight: 220, faceTop: 100, faceBottom: 200, bands, viewportWidth: 400, viewportHeight: 800 }
	});
	assert.equal(oneRole.impossible, false); assert.equal(oneRole.userAnchor, 'gutter');
	near(oneRole.userLeft, 400 - 16 - FULL_AVATAR_MIN_CARD_WIDTH); near(oneRole.userWidth, FULL_AVATAR_MIN_CARD_WIDTH);
	near(oneRole.stackBottom, ranges[0].stackBottom);
	const blocked = computeFullAvatarLayout({ ...base, reference: { bodyLeft: 0, bodyRight: 400, faceLeft: 50, faceRight: 350 } });
	assert.equal(blocked.impossible, true);
	assert.equal(blocked.faceRelocated, true);
	assert.equal('stageScale' in blocked, false);
	assert.equal('fallback' in blocked, false);
});

test('an adjacent vertically safe slot inside the 30-55% band is selected when body clearance fits at readable width', () => {
	const reference = profileReference(
		300,
		951,
		400,
		520,
		[
			{ kind: 'body', left: 300, right: 951, top: 486, bottom: 594 },
			{ kind: 'body', left: 300, right: 680, top: 330, bottom: 450 },
			{ kind: 'face', left: 400, right: 520, top: 150, bottom: 500 }
		]
	);
	const layout = computeFullAvatarLayout({
		viewportWidth: 960,
		viewportHeight: 1080,
		reference,
		stackHeight: 108,
		cardCount: 2
	});
	assert.equal(layout.impossible, false);
	assert.ok(layout.stackBottom < 1080 * FULL_AVATAR_BAND_BOTTOM);
	assert.ok(layout.stackBottom >= 1080 * FULL_AVATAR_BAND_TOP + 108);
	assert.equal(layout.modoraAnchor, 'body');
	assert.equal(layout.userAnchor, 'body');
	near(layout.modoraRight, 300 - FULL_AVATAR_HORIZONTAL_GAP);
	near(layout.userLeft, 680 + FULL_AVATAR_HORIZONTAL_GAP);
	near(layout.userWidth, 960 - 24 - (680 + FULL_AVATAR_HORIZONTAL_GAP));
	assert.ok(layout.userWidth >= FULL_AVATAR_MIN_CARD_WIDTH);
	assert.ok(layout.userLeft >= 680 + 16);
});

test('a pose that fills every allowed vertical slot still pins readable cards clear of the face without scaling the avatar', () => {
	const reference = profileReference(
		0,
		960,
		420,
		540,
		[
			{ kind: 'body', left: 0, right: 960, top: 0, bottom: 1080 },
			{ kind: 'face', left: 420, right: 540, top: 150, bottom: 500 }
		]
	);
	const layout = computeFullAvatarLayout({
		viewportWidth: 960,
		viewportHeight: 1080,
		reference,
		stackHeight: 108,
		cardCount: 2
	});
	assert.equal(layout.impossible, false);
	assert.equal(layout.anchor, 'gutter');
	assert.equal(layout.modoraAnchor, 'gutter');
	assert.equal(layout.userAnchor, 'gutter');
	near(layout.modoraWidth, FULL_AVATAR_MIN_CARD_WIDTH);
	near(layout.userWidth, FULL_AVATAR_MIN_CARD_WIDTH);
	near(layout.modoraRight, 24 + FULL_AVATAR_MIN_CARD_WIDTH);
	near(layout.userLeft, 960 - 24 - FULL_AVATAR_MIN_CARD_WIDTH);
	assert.ok(layout.modoraRight <= reference.faceLeft - 16);
	assert.ok(layout.userLeft >= reference.faceRight + 16);
	assert.equal('stageScale' in layout, false);
});

test('exact band contours choose the default band and an adjacent safe slot, and stale band lists fall back', () => {
	const ranges = computeFullAvatarBandRanges({
		viewportWidth: 960,
		viewportHeight: 1080,
		stackHeight: 108,
		cardCount: 2,
		compact: false
	});
	assert.ok(ranges.length > 1);
	const bands = ranges.map((range, index) => ({
		top: range.top,
		bottom: range.bottom,
		bodyLeft: 300,
		bodyRight: index === 0 ? 951 : 800
	}));
	const reference = {
		bodyLeft: 300,
		bodyRight: 951,
		faceLeft: 400,
		faceRight: 520,
		bands,
		viewportWidth: 960,
		viewportHeight: 1080,
		modelKey: 'probe'
	};
	const layout = computeFullAvatarLayout({
		viewportWidth: 960,
		viewportHeight: 1080,
		modelKey: 'probe',
		reference,
		stackHeight: 108,
		cardCount: 2
	});
	assert.equal(layout.impossible, false);
	near(layout.stackBottom, ranges[0].stackBottom);
	near(layout.modoraRight, 300 - FULL_AVATAR_HORIZONTAL_GAP);
	near(layout.userLeft, 960 - 24 - FULL_AVATAR_MIN_CARD_WIDTH);
	near(layout.userWidth, FULL_AVATAR_MIN_CARD_WIDTH);
	assert.equal(layout.userAnchor, 'gutter');
	assert.ok(layout.userLeft < 951);

	const stale = {
		...reference,
		bands: bands.map((band, index) => (index === 0 ? { ...band, top: band.top - 5 } : band))
	};
	const fallback = computeFullAvatarLayout({
		viewportWidth: 960,
		viewportHeight: 1080,
		modelKey: 'probe',
		reference: stale,
		stackHeight: 108,
		cardCount: 2
	});
	const expectedFallback = defaultAvatarStageReference(960, 1080);
	near(fallback.modoraRight, expectedFallback.bodyLeft - FULL_AVATAR_HORIZONTAL_GAP);
});

test('stale coordinates are rejected after resize or model change instead of inferring room', () => {
	const reference = {
		bodyLeft: 760,
		bodyRight: 1160,
		faceLeft: 840,
		faceRight: 1080,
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
	const base = { bodyLeft: 760, bodyRight: 1160, faceLeft: 840, faceRight: 1080 };
	const moved = { bodyLeft: 700, bodyRight: 1220, faceLeft: 800, faceRight: 1120 };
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

test('live reference freeze key ignores animation contour changes but changes with bands or viewport', () => {
	const bands = computeFullAvatarBandRanges({
		viewportWidth: 1920,
		viewportHeight: 1080,
		stackHeight: 108,
		cardCount: 2
	}).slice(0, 2).map((band) => ({ ...band, bodyLeft: 760, bodyRight: 1160 }));
	const base = {
		bodyLeft: 760,
		bodyRight: 1160,
		faceLeft: 840,
		faceRight: 1080,
		viewportWidth: 1920,
		viewportHeight: 1080,
		modelKey: '/models/A.vrm',
		bands
	};
	const key = liveAvatarReferenceKey(base);
	assert.ok(key);
	assert.equal(
		liveAvatarReferenceKey({ ...base, bodyLeft: 700, bodyRight: 1220, bands: bands.map((band) => ({ ...band, bodyLeft: 700, bodyRight: 1220 })) }),
		key
	);
	assert.equal(liveAvatarReferenceKey({ ...base, viewportWidth: 960 }), key?.replace('1920x1080', '960x1080'));
	assert.notEqual(
		liveAvatarReferenceKey({ ...base, bands: bands.map((band, index) => index === 0 ? { ...band, top: band.top - 5 } : band) }),
		key
	);
	assert.notEqual(
		liveAvatarReferenceKey({ ...base, modelKey: '/models/B.vrm' }),
		key
	);
	assert.notEqual(
		liveAvatarReferenceKey({ ...base, displayMode: 'sidebar:full:left' }),
		key
	);
	// Simple summary fixtures have no viewport/band identity and are not frozen.
	assert.equal(liveAvatarReferenceKey({ bodyLeft: 0, bodyRight: 100, faceLeft: 10, faceRight: 90 }), null);
	assert.equal(liveAvatarReferenceKey({ bodyLeft: 0, bodyRight: 100, faceLeft: 10, faceRight: 90, viewportWidth: 1920, viewportHeight: 1080 }), null);
});
