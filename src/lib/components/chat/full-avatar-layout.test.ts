import test from 'node:test';
import assert from 'node:assert/strict';
import {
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

test('sanitize rejects incomplete or inverted references', () => {
	assert.equal(sanitizeAvatarStageReference(null), null);
	assert.equal(sanitizeAvatarStageReference({ bodyLeft: 10 }), null);
	assert.equal(
		sanitizeAvatarStageReference({ bodyLeft: 20, bodyRight: 10, faceLeft: 5, faceRight: 15 }),
		null
	);
	assert.deepEqual(
		sanitizeAvatarStageReference({ bodyLeft: 10, bodyRight: 20, faceLeft: 12, faceRight: 18 }),
		{ bodyLeft: 10, bodyRight: 20, faceLeft: 12, faceRight: 18 }
	);
});

test('body reference anchors both card edges 20px outside the torso with a 16px card gap', () => {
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

test('narrow viewports fall back from the torso gap to the face-safety boundary', () => {
	const reference = { bodyLeft: 60, bodyRight: 340, faceLeft: 112, faceRight: 288 };
	const layout = computeFullAvatarLayout({
		viewportWidth: 400,
		viewportHeight: 800,
		reference,
		stackHeight: 108,
		cardCount: 2
	});
	assert.equal(layout.anchor, 'face');
	assert.equal(layout.sideMargin, 16);
	assert.ok(layout.modoraRight <= reference.faceLeft - 16);
	assert.ok(layout.userLeft >= reference.faceRight + 16);
	assert.ok(layout.modoraWidth > 0);
	assert.ok(layout.userWidth > 0);
	assert.ok(layout.modoraRight <= layout.userLeft);
	assert.ok(layout.modoraWidth > reference.bodyLeft - FULL_AVATAR_HORIZONTAL_GAP - layout.sideMargin);
});

test('extreme avatar references fall back to bounded readable viewport lanes and keep calibrated face fallback', () => {
	const extremes = [
		{ bodyLeft: -2000, bodyRight: 2960, faceLeft: -1000, faceRight: 1960 },
		{ bodyLeft: 5000, bodyRight: 6000, faceLeft: 5000, faceRight: 6000 }
	];
	for (const [width, height] of [
		[960, 600],
		[400, 800]
	] as const) {
		for (const reference of extremes) {
			const layout = computeFullAvatarLayout({
				viewportWidth: width,
				viewportHeight: height,
				reference,
				stackHeight: 108,
				cardCount: 2
			});
			assert.equal(layout.anchor, 'viewport');
			assert.ok(layout.modoraWidth >= 120);
			assert.ok(layout.userWidth >= 120);
			assert.ok(layout.modoraRight <= width / 2);
			assert.ok(layout.userLeft >= width / 2);
			assert.ok(layout.modoraRight <= layout.userLeft);
		}
	}
	const calibrated = computeFullAvatarLayout({
		viewportWidth: 400,
		viewportHeight: 800,
		reference: { bodyLeft: 60, bodyRight: 340, faceLeft: 112, faceRight: 288 },
		stackHeight: 108,
		cardCount: 2
	});
	assert.equal(calibrated.anchor, 'face');
	assert.ok(calibrated.modoraWidth >= 72 && calibrated.userWidth >= 72);
	const invalid = computeFullAvatarLayout({
		viewportWidth: 960,
		viewportHeight: 600,
		reference: { bodyLeft: Number.NaN, bodyRight: 10, faceLeft: 2, faceRight: 8 },
		stackHeight: 108,
		cardCount: 2
	});
	assert.equal(invalid.anchor, 'body');
	assert.ok(invalid.modoraWidth > 0 && invalid.userWidth > 0);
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
