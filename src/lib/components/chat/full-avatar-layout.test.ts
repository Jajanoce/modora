import test from 'node:test';
import assert from 'node:assert/strict';
import {
	computeFullAvatarBandRanges,
	computeFullAvatarLayout,
	defaultAvatarStageReference,
	sanitizeAvatarStageReference,
	FULL_AVATAR_BAND_BOTTOM,
	FULL_AVATAR_BAND_TOP,
	FULL_AVATAR_HORIZONTAL_GAP,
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

test('each side resolves independently when only one lane is insufficient, pinning that card to the gutter with constrained width', () => {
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
	near(layout.userLeft, 1790 + FULL_AVATAR_HORIZONTAL_GAP);
	near(layout.userWidth, 1920 - 24 - (1790 + FULL_AVATAR_HORIZONTAL_GAP));
	assert.ok(layout.userWidth >= 28);
	assert.ok(layout.userLeft >= reference.bodyRight + 16);
	assert.ok(layout.modoraRight <= reference.bodyLeft - 16);
});

test('narrow geometry pins cards to the minimum window gutter, constrains width and keeps the 16px minimum separation', () => {
	const reference = { bodyLeft: 60, bodyRight: 340, faceLeft: 112, faceRight: 288 };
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
	near(layout.modoraRight, 60 - 16);
	near(layout.userLeft, 340 + 16);
	near(layout.modoraWidth, 28);
	near(layout.userWidth, 28);
	assert.ok(layout.modoraRight >= reference.bodyLeft - 24);
	assert.ok(layout.modoraRight <= reference.bodyLeft - 16);
	assert.ok(layout.userLeft >= reference.bodyRight + 16);
	assert.ok(layout.userLeft <= reference.bodyRight + 24);
	assert.ok(layout.modoraRight <= reference.faceLeft - 16);
	assert.ok(layout.userLeft >= reference.faceRight + 16);
	assert.ok(layout.modoraWidth >= 28 && layout.userWidth >= 28);
});

test('mathematically impossible lateral geometry is flagged instead of silently covering the avatar', () => {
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
	assert.equal(layout.modoraAnchor, 'impossible');
	assert.equal(layout.userAnchor, 'impossible');
	assert.equal(layout.fallback, true);
	assert.equal(layout.modoraRight, 384);
	assert.ok(layout.modoraWidth >= 300 && layout.userWidth >= 300);
});

test('L14 correction: absent lanes, visible-role recovery and fallback strip', () => {
	const base = { viewportWidth: 400, viewportHeight: 800, stackHeight: 108, cardCount: 2, compact: true };
	const absent = computeFullAvatarLayout({ ...base, reference: null, avatarAbsent: true });
	assert.equal(absent.impossible, false); assert.equal(absent.modoraAnchor, 'gutter');
	assert.ok(absent.modoraWidth >= 150 && absent.userWidth >= 150);
	assert.equal(computeFullAvatarLayout({ ...base, reference: null }).impossible, true);
	const ranges = computeFullAvatarBandRanges({ ...base, stackHeight: 46, cardCount: 1 });
	const bands = ranges.map((range) => ({ top: range.top, bottom: range.bottom, bodyLeft: 50, bodyRight: range.bottom >= 392 ? 355 : 260 }));
	const oneRole = computeFullAvatarLayout({
		...base,
		stackHeight: 46,
		cardCount: 1,
		visibleRoles: { modora: false, user: true },
		reference: { bodyLeft: 50, bodyRight: 355, faceLeft: 100, faceRight: 220, bands, viewportWidth: 400, viewportHeight: 800 }
	});
	assert.equal(oneRole.impossible, false); assert.equal(oneRole.userAnchor, 'body');
	near(oneRole.userLeft, 280); near(oneRole.userWidth, 104);
	assert.ok(oneRole.stackBottom < ranges[0].stackBottom);
	const blocked = computeFullAvatarLayout({ ...base, reference: { bodyLeft: 0, bodyRight: 400, faceLeft: 50, faceRight: 350 } });
	assert.equal(blocked.impossible, true); assert.equal(blocked.fallback, true);
	assert.ok(blocked.modoraWidth >= 300 && blocked.userWidth >= 300); assert.ok(blocked.stageScale > 0 && blocked.stageScale < 1);
	assert.ok(blocked.stackTop >= 800 * FULL_AVATAR_BAND_TOP - 1);
	assert.ok(800 * blocked.stageScale <= blocked.stackTop - 8);
});

test('an adjacent vertically safe slot inside the 30-55% band is selected when the default lower slot is blocked', () => {
	const reference = profileReference(
		300,
		951,
		400,
		520,
		[
			{ kind: 'body', left: 300, right: 951, top: 486, bottom: 594 },
			{ kind: 'body', left: 300, right: 800, top: 330, bottom: 450 },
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
	near(layout.userLeft, 800 + FULL_AVATAR_HORIZONTAL_GAP);
	near(layout.userWidth, 960 - 24 - (800 + FULL_AVATAR_HORIZONTAL_GAP));
	assert.ok(layout.userWidth >= 28);
	assert.ok(layout.userLeft >= 800 + 16);
});

test('a pose that fills every allowed vertical slot is explicitly reported impossible', () => {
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
	assert.equal(layout.impossible, true);
	assert.equal(layout.anchor, 'impossible');
	assert.equal(layout.modoraAnchor, 'impossible');
	assert.equal(layout.userAnchor, 'impossible');
	assert.equal(layout.fallback, true);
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
	near(layout.stackBottom, ranges[1].stackBottom);
	near(layout.modoraRight, 300 - FULL_AVATAR_HORIZONTAL_GAP);
	near(layout.userLeft, 800 + FULL_AVATAR_HORIZONTAL_GAP);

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
