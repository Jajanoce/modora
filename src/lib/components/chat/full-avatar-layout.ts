/**
 * Part 5 T1/L11+L14 + Part 6 T3/S5: measured/deterministic avatar-relative
 * placement for the full-avatar message stack. All values are viewport CSS
 * pixels. Cards follow the avatar's rest torso contour (never its animation)
 * and always draw in front of the avatar.
 */
export interface AvatarStageReference {
	/** Rest-pose torso edges projected at chest/shoulder height. */
	bodyLeft: number;
	bodyRight: number;
	viewportWidth?: number;
	viewportHeight?: number;
	modelKey?: string;
	displayMode?: string;
}

export interface FullAvatarLayoutInput {
	viewportWidth: number;
	viewportHeight: number;
	reference: AvatarStageReference | null;
	stackHeight: number;
	cardCount: number;
	compact?: boolean;
	modelKey?: string;
	avatarAbsent?: boolean;
	/** Per-role readable minimum width (short one-line messages may be narrower than 200px). */
	cardMinWidths?: { modora?: number; user?: number };
}

export type SideAnchor = 'body' | 'gutter';

export interface FullAvatarLayout {
	/** Overall anchor summary; side anchors below carry the per-side result. */
	anchor: 'body' | 'mixed' | 'gutter';
	modoraAnchor: SideAnchor;
	userAnchor: SideAnchor;
	modoraRight: number;
	userLeft: number;
	modoraWidth: number;
	userWidth: number;
	sideMargin: number;
	horizontalGap: number;
	/** CSS `bottom` offset of the stack inside the full-avatar stage. */
	bottom: number;
	cardMaxHeight: number;
	/** Vertical row pitch: visible air plus the speaker label space. */
	rowGap: number;
	stackTop: number;
	stackBottom: number;
}

export const AVATAR_STAGE_REFERENCE_EVENT = 'modora:avatar-stage-reference';
export const STABLE_REFERENCE_SETTLE_MS = 1200;
export const STABLE_REFERENCE_MIN_SAMPLES = 6;

export interface StableReferenceFreezeState {
	key: string;
	startedAt: number;
	samples: number;
	frozen: boolean;
}

export interface StableReferenceFreezeOptions {
	settleMs?: number;
	minSamples?: number;
}

export type StableReferencePhase = 'sampling' | 'freeze' | 'frozen';

export function createStableReferenceFreeze(): StableReferenceFreezeState {
	return { key: '', startedAt: 0, samples: 0, frozen: false };
}

/** One stable reference per avatar model, viewport size and display mode. */
export function stableReferenceKey(input: {
	viewportWidth: number;
	viewportHeight: number;
	modelKey?: string;
	displayMode?: string;
	modelGeneration?: number;
}): string {
	return `${input.viewportWidth}x${input.viewportHeight}|${input.modelKey ?? ''}|${input.displayMode ?? ''}|${input.modelGeneration ?? 0}`;
}

/**
 * Keep the T1 settle-window helper for reference freeze bookkeeping.
 */
export function advanceStableReferenceFreeze(
	state: StableReferenceFreezeState,
	key: string,
	now: number,
	options: StableReferenceFreezeOptions = {}
): { state: StableReferenceFreezeState; keyChanged: boolean; phase: StableReferencePhase } {
	if (state.key !== key) {
		return {
			state: { key, startedAt: now, samples: 1, frozen: false },
			keyChanged: true,
			phase: 'sampling'
		};
	}
	if (state.frozen) return { state, keyChanged: false, phase: 'frozen' };
	const settleMs = options.settleMs ?? STABLE_REFERENCE_SETTLE_MS;
	const minSamples = Math.max(1, options.minSamples ?? STABLE_REFERENCE_MIN_SAMPLES);
	const samples = state.samples + 1;
	if (now - state.startedAt >= settleMs && samples >= minSamples) {
		return {
			state: { ...state, samples, frozen: true },
			keyChanged: false,
			phase: 'freeze'
		};
	}
	return { state: { ...state, samples }, keyChanged: false, phase: 'sampling' };
}

/**
 * Identity of a live measured reference: viewport, model and display mode.
 * Rest contours are deliberately excluded so animation or redundant publishes
 * share one frozen identity while a new viewport/model/mode produces a new key.
 */
export function liveAvatarReferenceKey(reference: AvatarStageReference | null): string | null {
	if (!reference) return null;
	if (reference.viewportWidth === undefined || reference.viewportHeight === undefined) return null;
	return `${reference.viewportWidth}x${reference.viewportHeight}|${reference.modelKey ?? ''}|${reference.displayMode ?? ''}`;
}

export const FULL_AVATAR_HORIZONTAL_GAP = 20;
/** Clear air between the card above and the next row's speaker label. */
export const FULL_AVATAR_VERTICAL_GAP = 18;
/** 9.5px speaker label at line-height 1 plus its 1px offset, rounded up. */
export const FULL_AVATAR_LABEL_SPACE = 11;
export const FULL_AVATAR_ROW_GAP = FULL_AVATAR_VERTICAL_GAP + FULL_AVATAR_LABEL_SPACE;
export const FULL_AVATAR_BAND_TOP = 0.3;
export const FULL_AVATAR_BAND_BOTTOM = 0.55;
export const FULL_AVATAR_MAX_CARD_WIDTH = 440;
export const FULL_AVATAR_MIN_CARD_WIDTH = 200;

const SIDE_MARGIN = 24;
const COMPACT_SIDE_MARGIN = 16;
const TOP_MARGIN = 16;
const BOTTOM_RESERVE = 160;
const COMPACT_BOTTOM_RESERVE = 152;
const CARD_MAX_HEIGHT = 190;
const COMPACT_CARD_MAX_HEIGHT = 130;
const MIN_CARD_HEIGHT = 46;

// Ratio measured from the default fitted avatar render (AvatarSample_B at the
// default camera fit, relative to viewport height) for the fallback before the
// Scene publishes the rest torso contour.
const AVATAR_BODY_HALF_RATIO = 0.18383;

/**
 * Deterministic fallback for the period before the Scene publishes a measured
 * rest torso reference (or when an avatar cannot be measured at all).
 */
export function defaultAvatarStageReference(
	viewportWidth: number,
	viewportHeight: number
): AvatarStageReference {
	const center = viewportWidth / 2;
	const bodyHalf = Math.max(0, viewportHeight) * AVATAR_BODY_HALF_RATIO;
	return {
		bodyLeft: center - bodyHalf,
		bodyRight: center + bodyHalf
	};
}

export function sanitizeAvatarStageReference(value: unknown): AvatarStageReference | null {
	if (!value || typeof value !== 'object') return null;
	const candidate = value as Partial<AvatarStageReference>;
	const keys: (keyof AvatarStageReference)[] = ['bodyLeft', 'bodyRight'];
	if (!keys.every((key) => typeof candidate[key] === 'number' && Number.isFinite(candidate[key]))) {
		return null;
	}
	if ((candidate.bodyLeft as number) >= (candidate.bodyRight as number)) return null;
	if (
		candidate.viewportWidth !== undefined &&
		(typeof candidate.viewportWidth !== 'number' || !Number.isFinite(candidate.viewportWidth))
	) {
		return null;
	}
	if (
		candidate.viewportHeight !== undefined &&
		(typeof candidate.viewportHeight !== 'number' || !Number.isFinite(candidate.viewportHeight))
	) {
		return null;
	}
	if (candidate.modelKey !== undefined && typeof candidate.modelKey !== 'string') return null;
	if (candidate.displayMode !== undefined && typeof candidate.displayMode !== 'string') return null;
	const sanitized: AvatarStageReference = {
		bodyLeft: candidate.bodyLeft as number,
		bodyRight: candidate.bodyRight as number
	};
	if (candidate.viewportWidth !== undefined) sanitized.viewportWidth = candidate.viewportWidth;
	if (candidate.viewportHeight !== undefined) sanitized.viewportHeight = candidate.viewportHeight;
	if (candidate.modelKey !== undefined) sanitized.modelKey = candidate.modelKey;
	if (candidate.displayMode !== undefined) sanitized.displayMode = candidate.displayMode;
	return sanitized;
}

interface SidePlacement {
	anchor: SideAnchor;
	/** Inner-facing card edge. */
	edge: number;
	/** Space available from the window gutter to the inner edge (or pinned width). */
	width: number;
}

function placeLeftSide(contourLeft: number, sideMargin: number, pinnedWidth: number): SidePlacement {
	const edge = contourLeft - FULL_AVATAR_HORIZONTAL_GAP;
	const lane = edge - sideMargin;
	if (lane >= pinnedWidth) {
		return { anchor: 'body', edge, width: lane };
	}
	return {
		anchor: 'gutter',
		edge: sideMargin + pinnedWidth,
		width: pinnedWidth
	};
}

function placeRightSide(
	contourRight: number,
	viewportWidth: number,
	sideMargin: number,
	pinnedWidth: number
): SidePlacement {
	const edge = contourRight + FULL_AVATAR_HORIZONTAL_GAP;
	const lane = viewportWidth - sideMargin - edge;
	if (lane >= pinnedWidth) {
		return { anchor: 'body', edge, width: lane };
	}
	return {
		anchor: 'gutter',
		edge: viewportWidth - sideMargin - pinnedWidth,
		width: pinnedWidth
	};
}

interface VerticalGeometry {
	effectiveHeight: number;
	cardMaxHeight: number;
	maxStackHeight: number;
	minStackHeight: number;
	preferredStackBottom: number;
	maxBottomY: number;
}

function computeVerticalGeometry(input: {
	viewportWidth: number;
	viewportHeight: number;
	stackHeight: number;
	cardCount: number;
	compact?: boolean;
}): VerticalGeometry {
	const height = Math.max(0, input.viewportHeight);
	const width = Math.max(0, input.viewportWidth);
	const compact = input.compact ?? width <= 760;
	const topMargin = TOP_MARGIN;
	const bottomReserve = compact ? COMPACT_BOTTOM_RESERVE : BOTTOM_RESERVE;
	const maxBottomY = Math.max(topMargin, height - bottomReserve);
	const maxAvailable = Math.max(0, maxBottomY - topMargin);
	const count = Math.max(1, Math.floor(input.cardCount));
	const verticalGap = FULL_AVATAR_ROW_GAP;
	const maxCardBase = compact ? COMPACT_CARD_MAX_HEIGHT : CARD_MAX_HEIGHT;
	const perCardCap = Math.floor((maxAvailable - verticalGap * (count - 1)) / count);
	const cardMaxHeight = Math.max(0, Math.min(maxCardBase, perCardCap));
	const maxStackHeight = count * cardMaxHeight + verticalGap * (count - 1);
	const measuredHeight = Number.isFinite(input.stackHeight) ? Math.max(0, input.stackHeight) : 0;
	const effectiveHeight = Math.min(measuredHeight, maxStackHeight);
	const minStackHeight = count * MIN_CARD_HEIGHT + verticalGap * (count - 1);
	const preferredBottomY = height * FULL_AVATAR_BAND_BOTTOM;
	const bandTopBottomY = height * FULL_AVATAR_BAND_TOP + effectiveHeight;
	let preferredStackBottom = Math.max(preferredBottomY, bandTopBottomY);
	preferredStackBottom = Math.min(preferredStackBottom, maxBottomY);
	preferredStackBottom = Math.max(
		preferredStackBottom,
		Math.min(maxBottomY, topMargin + effectiveHeight)
	);
	return {
		effectiveHeight,
		cardMaxHeight,
		maxStackHeight,
		minStackHeight,
		preferredStackBottom,
		maxBottomY
	};
}

export function computeFullAvatarLayout(input: FullAvatarLayoutInput): FullAvatarLayout {
	const width = Math.max(0, input.viewportWidth);
	const height = Math.max(0, input.viewportHeight);
	const compact = input.compact ?? width <= 760;
	const sideMargin = compact ? COMPACT_SIDE_MARGIN : SIDE_MARGIN;
	const gap = FULL_AVATAR_HORIZONTAL_GAP;
	const availableWidth = Math.max(0, width - 2 * sideMargin);
	const requestedMinWidth = (value: number | undefined) => {
		if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
			return FULL_AVATAR_MIN_CARD_WIDTH;
		}
		return Math.min(FULL_AVATAR_MIN_CARD_WIDTH, value);
	};
	const modoraPinnedWidth = Math.min(availableWidth, requestedMinWidth(input.cardMinWidths?.modora));
	const userPinnedWidth = Math.min(availableWidth, requestedMinWidth(input.cardMinWidths?.user));

	let reference = sanitizeAvatarStageReference(input.reference);
	if (reference) {
		if (
			reference.viewportWidth !== undefined &&
			Math.abs(reference.viewportWidth - width) > 0.5
		) {
			reference = null;
		} else if (
			reference.viewportHeight !== undefined &&
			Math.abs(reference.viewportHeight - height) > 0.5
		) {
			reference = null;
		} else if (
			reference.modelKey !== undefined &&
			input.modelKey !== undefined &&
			reference.modelKey !== input.modelKey
		) {
			reference = null;
		}
	}
	const geometry = computeVerticalGeometry(input);
	const { effectiveHeight, cardMaxHeight } = geometry;
	const stackBottom = geometry.preferredStackBottom;
	if (!reference && input.avatarAbsent) {
		const lane = Math.min(
			availableWidth,
			Math.max(
				Math.min(Math.max(modoraPinnedWidth, userPinnedWidth), availableWidth),
				Math.floor((availableWidth - gap) / 2)
			)
		);
		return {
			anchor: 'gutter',
			modoraAnchor: 'gutter',
			userAnchor: 'gutter',
			modoraRight: sideMargin + lane,
			userLeft: width - sideMargin - lane,
			modoraWidth: lane,
			userWidth: lane,
			sideMargin,
			horizontalGap: gap,
			bottom: height - stackBottom,
			cardMaxHeight,
			rowGap: FULL_AVATAR_ROW_GAP,
			stackTop: stackBottom - effectiveHeight,
			stackBottom
		};
	}
	const resolved = reference ?? defaultAvatarStageReference(width, height);
	const left = placeLeftSide(resolved.bodyLeft, sideMargin, modoraPinnedWidth);
	const right = placeRightSide(resolved.bodyRight, width, sideMargin, userPinnedWidth);
	const modoraAnchor = left.anchor;
	const userAnchor = right.anchor;
	const anchor: FullAvatarLayout['anchor'] =
		modoraAnchor === 'body' && userAnchor === 'body'
			? 'body'
			: modoraAnchor === 'gutter' && userAnchor === 'gutter'
				? 'gutter'
				: 'mixed';
	return {
		anchor,
		modoraAnchor,
		userAnchor,
		modoraRight: left.edge,
		userLeft: right.edge,
		modoraWidth: left.width,
		userWidth: right.width,
		sideMargin,
		horizontalGap: gap,
		bottom: height - stackBottom,
		cardMaxHeight,
		rowGap: FULL_AVATAR_ROW_GAP,
		stackTop: stackBottom - effectiveHeight,
		stackBottom
	};
}
