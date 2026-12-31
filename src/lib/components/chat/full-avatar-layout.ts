/**
 * Part 5 T1/L11: measured/deterministic avatar-relative placement for the
 * full-avatar message stack. All values are viewport CSS pixels.
 */
export interface AvatarStageReference {
	/** Left/right edges of the avatar torso at chest/shoulder height. */
	bodyLeft: number;
	bodyRight: number;
	/** Conservative face bounds used when the torso gap cannot fit. */
	faceLeft: number;
	faceRight: number;
}

export interface FullAvatarLayoutInput {
	viewportWidth: number;
	viewportHeight: number;
	reference: AvatarStageReference | null;
	stackHeight: number;
	cardCount: number;
	compact?: boolean;
}

export interface FullAvatarLayout {
	/** Body-relative normally; face-safety or bounded viewport fallback. */
	anchor: 'body' | 'face' | 'viewport';
	modoraRight: number;
	userLeft: number;
	modoraWidth: number;
	userWidth: number;
	sideMargin: number;
	horizontalGap: number;
	/** CSS `bottom` offset of the stack inside the full-avatar stage. */
	bottom: number;
	cardMaxHeight: number;
	stackTop: number;
	stackBottom: number;
}

export const AVATAR_STAGE_REFERENCE_EVENT = 'modora:avatar-stage-reference';
export const FULL_AVATAR_HORIZONTAL_GAP = 20;
export const FULL_AVATAR_VERTICAL_GAP = 16;
export const FULL_AVATAR_BAND_TOP = 0.3;
export const FULL_AVATAR_BAND_BOTTOM = 0.55;
export const FULL_AVATAR_MAX_CARD_WIDTH = 440;

const SIDE_MARGIN = 24;
const COMPACT_SIDE_MARGIN = 16;
const TOP_MARGIN = 16;
const BOTTOM_RESERVE = 160;
const COMPACT_BOTTOM_RESERVE = 152;
const CARD_MAX_HEIGHT = 190;
const COMPACT_CARD_MAX_HEIGHT = 130;
const MIN_BODY_SIDE_WIDTH = 96;
const MIN_READABLE_LANE_WIDTH = 64;

// Ratios measured from the default fitted avatar render (AvatarSample_B at the
// default camera fit, relative to viewport height).
const AVATAR_BODY_HALF_RATIO = 0.18383;
const AVATAR_FACE_HALF_RATIO = 0.11552;

/**
 * Deterministic fallback for the period before the Scene publishes a measured
 * avatar reference (or when an avatar cannot be measured at all).
 */
export function defaultAvatarStageReference(
	viewportWidth: number,
	viewportHeight: number
): AvatarStageReference {
	const center = viewportWidth / 2;
	const bodyHalf = Math.max(0, viewportHeight) * AVATAR_BODY_HALF_RATIO;
	const faceHalf = Math.max(0, viewportHeight) * AVATAR_FACE_HALF_RATIO;
	return {
		bodyLeft: center - bodyHalf,
		bodyRight: center + bodyHalf,
		faceLeft: center - faceHalf,
		faceRight: center + faceHalf
	};
}

export function sanitizeAvatarStageReference(value: unknown): AvatarStageReference | null {
	if (!value || typeof value !== 'object') return null;
	const candidate = value as Partial<AvatarStageReference>;
	const keys: (keyof AvatarStageReference)[] = ['bodyLeft', 'bodyRight', 'faceLeft', 'faceRight'];
	if (!keys.every((key) => typeof candidate[key] === 'number' && Number.isFinite(candidate[key]))) {
		return null;
	}
	const reference = candidate as AvatarStageReference;
	if (reference.bodyLeft >= reference.bodyRight) return null;
	if (reference.faceLeft >= reference.faceRight) return null;
	return {
		bodyLeft: reference.bodyLeft,
		bodyRight: reference.bodyRight,
		faceLeft: reference.faceLeft,
		faceRight: reference.faceRight
	};
}

export function computeFullAvatarLayout(input: FullAvatarLayoutInput): FullAvatarLayout {
	const width = Math.max(0, input.viewportWidth);
	const height = Math.max(0, input.viewportHeight);
	const compact = input.compact ?? width <= 760;
	const sideMargin = compact ? COMPACT_SIDE_MARGIN : SIDE_MARGIN;
	const reference = sanitizeAvatarStageReference(input.reference) ?? defaultAvatarStageReference(width, height);
	const gap = FULL_AVATAR_HORIZONTAL_GAP;

	const bodyModoraRight = reference.bodyLeft - gap;
	const bodyUserLeft = reference.bodyRight + gap;
	const bodyModoraWidth = bodyModoraRight - sideMargin;
	const bodyUserWidth = width - sideMargin - bodyUserLeft;
	const bodyFits = bodyModoraWidth >= MIN_BODY_SIDE_WIDTH && bodyUserWidth >= MIN_BODY_SIDE_WIDTH;

	let anchor: 'body' | 'face' | 'viewport' = bodyFits ? 'body' : 'face';
	let modoraRight = bodyFits ? bodyModoraRight : reference.faceLeft - gap;
	let userLeft = bodyFits ? bodyUserLeft : reference.faceRight + gap;
	if (!bodyFits) {
		// Keep face safety even if a very narrow viewport cannot satisfy the
		// full gap on both sides.
		const minRight = Math.min(width, sideMargin);
		const maxLeft = Math.max(0, width - sideMargin);
		modoraRight = Math.min(Math.max(modoraRight, minRight), maxLeft);
		userLeft = Math.max(Math.min(userLeft, maxLeft), minRight);
	}
	if (modoraRight > userLeft) {
		anchor = 'face';
		const center = width / 2;
		modoraRight = Math.min(modoraRight, center);
		userLeft = Math.max(userLeft, center);
	}

	let modoraWidth = Math.max(0, modoraRight - sideMargin);
	let userWidth = Math.max(0, width - sideMargin - userLeft);
	if (modoraWidth < MIN_READABLE_LANE_WIDTH || userWidth < MIN_READABLE_LANE_WIDTH) {
		anchor = 'viewport';
		const lane = Math.max(
			0,
			Math.min(
				FULL_AVATAR_MAX_CARD_WIDTH,
				Math.floor((width - 2 * sideMargin - gap) / 2)
			)
		);
		modoraRight = sideMargin + lane;
		userLeft = width - sideMargin - lane;
		if (modoraRight > userLeft) {
			modoraRight = width / 2;
			userLeft = width / 2;
		}
		modoraWidth = Math.max(0, modoraRight - sideMargin);
		userWidth = Math.max(0, width - sideMargin - userLeft);
	}

	const topMargin = TOP_MARGIN;
	const bottomReserve = compact ? COMPACT_BOTTOM_RESERVE : BOTTOM_RESERVE;
	const maxBottomY = Math.max(topMargin, height - bottomReserve);
	const maxAvailable = Math.max(0, maxBottomY - topMargin);
	const count = Math.max(1, Math.floor(input.cardCount));
	const verticalGap = FULL_AVATAR_VERTICAL_GAP;
	const maxCardBase = compact ? COMPACT_CARD_MAX_HEIGHT : CARD_MAX_HEIGHT;
	const perCardCap = Math.floor((maxAvailable - verticalGap * (count - 1)) / count);
	const cardMaxHeight = Math.max(0, Math.min(maxCardBase, perCardCap));
	const maxStackHeight = count * cardMaxHeight + verticalGap * (count - 1);
	const measuredHeight = Number.isFinite(input.stackHeight) ? Math.max(0, input.stackHeight) : 0;
	const effectiveHeight = Math.min(measuredHeight, maxStackHeight);

	const preferredBottomY = height * FULL_AVATAR_BAND_BOTTOM;
	const bandTopBottomY = height * FULL_AVATAR_BAND_TOP + effectiveHeight;
	let stackBottom = Math.max(preferredBottomY, bandTopBottomY);
	stackBottom = Math.min(stackBottom, maxBottomY);
	stackBottom = Math.max(stackBottom, Math.min(maxBottomY, topMargin + effectiveHeight));
	const stackTop = stackBottom - effectiveHeight;

	return {
		anchor,
		modoraRight,
		userLeft,
		modoraWidth,
		userWidth,
		sideMargin,
		horizontalGap: gap,
		bottom: height - stackBottom,
		cardMaxHeight,
		stackTop,
		stackBottom
	};
}
