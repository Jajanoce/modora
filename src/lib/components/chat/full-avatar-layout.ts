/**
 * Part 5 T1/L11+L14: measured/deterministic avatar-relative placement for the
 * full-avatar message stack. All values are viewport CSS pixels.
 */
export interface AvatarPoseRect {
	kind: 'body' | 'face';
	left: number;
	right: number;
	top: number;
	bottom: number;
}

export interface AvatarBandContour {
	top: number;
	bottom: number;
	bodyLeft: number;
	bodyRight: number;
}

export interface AvatarStageReference {
	/** Summary edges (also the complete reference for simple fixtures). */
	bodyLeft: number;
	bodyRight: number;
	faceLeft: number;
	faceRight: number;
	/** Exact posed torso/arm contours measured for each card-band candidate. */
	bands?: AvatarBandContour[];
	/** Posed torso/arm/face screen boxes (profile fixtures and fallback). */
	poses?: AvatarPoseRect[];
	viewportWidth?: number;
	viewportHeight?: number;
	modelKey?: string;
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
	visibleRoles?: { modora: boolean; user: boolean };
}

export type SideAnchor = 'body' | 'gutter' | 'impossible';

export interface FullAvatarBandRange {
	stackBottom: number;
	top: number;
	bottom: number;
}

export interface FullAvatarLayout {
	/** Overall anchor summary; side anchors below carry the per-side result. */
	anchor: 'body' | 'mixed' | 'gutter' | 'impossible';
	modoraAnchor: SideAnchor;
	userAnchor: SideAnchor;
	impossible: boolean;
	fallback: boolean;
	stageScale: number;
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
export const AVATAR_STAGE_BAND_REQUEST_EVENT = 'modora:avatar-stage-band-request';

export interface AvatarBandRequest {
	viewportWidth: number;
	viewportHeight: number;
	modelKey: string;
	bands: { top: number; bottom: number }[];
}

let currentBandRequest: AvatarBandRequest | null = null;
let currentBandRequestKey = '';

/** Route -> Scene: publish the card-band candidates to measure this frame. */
export function publishAvatarStageBandRequest(request: AvatarBandRequest | null) {
	const key = request
		? `${request.viewportWidth}|${request.viewportHeight}|${request.modelKey}|${request.bands
				.map((band) => `${band.top}:${band.bottom}`)
				.join(',')}`
		: '';
	if (key === currentBandRequestKey) return;
	currentBandRequestKey = key;
	currentBandRequest = request;
	if (typeof window !== 'undefined') {
		window.dispatchEvent(
			new CustomEvent<AvatarBandRequest | null>(AVATAR_STAGE_BAND_REQUEST_EVENT, {
				detail: request
			})
		);
	}
}

export function getAvatarStageBandRequest(): AvatarBandRequest | null {
	return currentBandRequest;
}
export const FULL_AVATAR_HORIZONTAL_GAP = 20;
export const FULL_AVATAR_MIN_HORIZONTAL_GAP = 16;
export const FULL_AVATAR_VERTICAL_GAP = 16;
export const FULL_AVATAR_BAND_TOP = 0.3;
export const FULL_AVATAR_BAND_BOTTOM = 0.55;
export const FULL_AVATAR_MAX_CARD_WIDTH = 440;
export const FULL_AVATAR_MIN_CARD_WIDTH = 28;

const SIDE_MARGIN = 24;
const COMPACT_SIDE_MARGIN = 16;
const TOP_MARGIN = 16;
const BOTTOM_RESERVE = 160;
const COMPACT_BOTTOM_RESERVE = 152;
const CARD_MAX_HEIGHT = 190;
const COMPACT_CARD_MAX_HEIGHT = 130;
const MIN_BODY_SIDE_WIDTH = 96;
const MIN_CARD_HEIGHT = 46;
const LABEL_ALLOWANCE = 10;
const SHADOW_ALLOWANCE = 0;
const VERTICAL_SLOT_STEP = 8;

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

function sanitizeBandContours(value: unknown): AvatarBandContour[] | null | undefined {
	if (value === undefined) return undefined;
	if (!Array.isArray(value)) return null;
	const bands: AvatarBandContour[] = [];
	for (const item of value) {
		if (!item || typeof item !== 'object') return null;
		const band = item as Partial<AvatarBandContour>;
		const keys: (keyof AvatarBandContour)[] = ['top', 'bottom', 'bodyLeft', 'bodyRight'];
		if (!keys.every((key) => typeof band[key] === 'number' && Number.isFinite(band[key]))) {
			return null;
		}
		if ((band.top as number) >= (band.bottom as number)) return null;
		if ((band.bodyLeft as number) >= (band.bodyRight as number)) return null;
		bands.push({
			top: band.top as number,
			bottom: band.bottom as number,
			bodyLeft: band.bodyLeft as number,
			bodyRight: band.bodyRight as number
		});
	}
	return bands;
}

function sanitizePoseRects(value: unknown): AvatarPoseRect[] | null | undefined {
	if (value === undefined) return undefined;
	if (!Array.isArray(value)) return null;
	const poses: AvatarPoseRect[] = [];
	for (const item of value) {
		if (!item || typeof item !== 'object') return null;
		const rect = item as Partial<AvatarPoseRect>;
		if (rect.kind !== 'body' && rect.kind !== 'face') return null;
		const keys: (keyof AvatarPoseRect)[] = ['left', 'right', 'top', 'bottom'];
		if (!keys.every((key) => typeof rect[key] === 'number' && Number.isFinite(rect[key]))) {
			return null;
		}
		if ((rect.left as number) >= (rect.right as number)) return null;
		if ((rect.top as number) >= (rect.bottom as number)) return null;
		poses.push({
			kind: rect.kind,
			left: rect.left as number,
			right: rect.right as number,
			top: rect.top as number,
			bottom: rect.bottom as number
		});
	}
	return poses;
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
	const poses = sanitizePoseRects(candidate.poses);
	if (poses === null) return null;
	const bands = sanitizeBandContours(candidate.bands);
	if (bands === null) return null;
	const sanitized: AvatarStageReference = {
		bodyLeft: reference.bodyLeft,
		bodyRight: reference.bodyRight,
		faceLeft: reference.faceLeft,
		faceRight: reference.faceRight
	};
	if (candidate.viewportWidth !== undefined) sanitized.viewportWidth = candidate.viewportWidth;
	if (candidate.viewportHeight !== undefined) sanitized.viewportHeight = candidate.viewportHeight;
	if (candidate.modelKey !== undefined) sanitized.modelKey = candidate.modelKey;
	if (poses !== undefined) sanitized.poses = poses;
	if (bands !== undefined) sanitized.bands = bands;
	return sanitized;
}

interface SidePlacement {
	anchor: SideAnchor;
	/** Inner-facing card edge. */
	edge: number;
	/** Space available from the window gutter to the inner edge. */
	width: number;
	gap: number;
}

function placeLeftSide(leftContour: number, sideMargin: number): SidePlacement {
	const edge = leftContour - FULL_AVATAR_HORIZONTAL_GAP;
	const lane = edge - sideMargin;
	if (lane >= FULL_AVATAR_MIN_CARD_WIDTH) {
		return {
			anchor: lane >= MIN_BODY_SIDE_WIDTH ? 'body' : 'gutter',
			edge,
			width: lane,
			gap: FULL_AVATAR_HORIZONTAL_GAP
		};
	}
	const minEdge = leftContour - FULL_AVATAR_MIN_HORIZONTAL_GAP;
	const minLane = minEdge - sideMargin;
	if (minLane >= FULL_AVATAR_MIN_CARD_WIDTH) {
		return {
			anchor: 'gutter',
			edge: minEdge,
			width: minLane,
			gap: FULL_AVATAR_MIN_HORIZONTAL_GAP
		};
	}
	return { anchor: 'impossible', edge: sideMargin, width: 0, gap: FULL_AVATAR_MIN_HORIZONTAL_GAP };
}

function placeRightSide(
	rightContour: number,
	viewportWidth: number,
	sideMargin: number
): SidePlacement {
	const edge = rightContour + FULL_AVATAR_HORIZONTAL_GAP;
	const lane = viewportWidth - sideMargin - edge;
	if (lane >= FULL_AVATAR_MIN_CARD_WIDTH) {
		return {
			anchor: lane >= MIN_BODY_SIDE_WIDTH ? 'body' : 'gutter',
			edge,
			width: lane,
			gap: FULL_AVATAR_HORIZONTAL_GAP
		};
	}
	const minEdge = rightContour + FULL_AVATAR_MIN_HORIZONTAL_GAP;
	const minLane = viewportWidth - sideMargin - minEdge;
	if (minLane >= FULL_AVATAR_MIN_CARD_WIDTH) {
		return {
			anchor: 'gutter',
			edge: minEdge,
			width: minLane,
			gap: FULL_AVATAR_MIN_HORIZONTAL_GAP
		};
	}
	return {
		anchor: 'impossible',
		edge: viewportWidth - sideMargin,
		width: 0,
		gap: FULL_AVATAR_MIN_HORIZONTAL_GAP
	};
}

interface VerticalGeometry {
	effectiveHeight: number;
	cardMaxHeight: number;
	maxStackHeight: number;
	minStackHeight: number;
	preferredStackBottom: number;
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
	const verticalGap = FULL_AVATAR_VERTICAL_GAP;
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
		preferredStackBottom
	};
}

function bandAt(
	stackBottom: number,
	geometry: VerticalGeometry
): FullAvatarBandRange {
	const bandHeight = Math.min(
		geometry.maxStackHeight,
		Math.max(geometry.effectiveHeight, geometry.minStackHeight)
	);
	return {
		stackBottom,
		top: stackBottom - bandHeight - LABEL_ALLOWANCE,
		bottom: stackBottom + SHADOW_ALLOWANCE
	};
}

/** Vertical card-band candidates, ordered from the preferred 55% slot upward. */
export function computeFullAvatarBandRanges(input: {
	viewportWidth: number;
	viewportHeight: number;
	stackHeight: number;
	cardCount: number;
	compact?: boolean;
}): FullAvatarBandRange[] {
	const height = Math.max(0, input.viewportHeight);
	const geometry = computeVerticalGeometry(input);
	const bands: FullAvatarBandRange[] = [bandAt(geometry.preferredStackBottom, geometry)];
	const guardHeight = Math.min(
		geometry.maxStackHeight,
		Math.max(geometry.effectiveHeight, geometry.minStackHeight)
	);
	const minSlotBottom = height * FULL_AVATAR_BAND_TOP + guardHeight + LABEL_ALLOWANCE;
	let candidate = geometry.preferredStackBottom - VERTICAL_SLOT_STEP;
	while (candidate >= minSlotBottom - 0.001) {
		bands.push(bandAt(candidate, geometry));
		candidate -= VERTICAL_SLOT_STEP;
	}
	if (
		minSlotBottom < geometry.preferredStackBottom - 0.001 &&
		Math.abs(bands[bands.length - 1].stackBottom - minSlotBottom) > 0.001
	) {
		bands.push(bandAt(minSlotBottom, geometry));
	}
	return bands;
}

function findBand(
	reference: AvatarStageReference,
	band: FullAvatarBandRange
): AvatarBandContour | null {
	if (!reference.bands || reference.bands.length === 0) return null;
	for (const candidate of reference.bands) {
		if (Math.abs(candidate.top - band.top) <= 0.75 && Math.abs(candidate.bottom - band.bottom) <= 0.75) {
			return candidate;
		}
	}
	return null;
}

function contourForBand(
	reference: AvatarStageReference,
	band: FullAvatarBandRange
): { left: number; right: number } | null {
	if (reference.bands && reference.bands.length > 0) {
		const match = findBand(reference, band);
		if (!match) return null;
		return {
			left: Math.min(match.bodyLeft, reference.faceLeft),
			right: Math.max(match.bodyRight, reference.faceRight)
		};
	}
	const poses = reference.poses;
	if (!poses || poses.length === 0) {
		return {
			left: Math.min(reference.bodyLeft, reference.faceLeft),
			right: Math.max(reference.bodyRight, reference.faceRight)
		};
	}
	let faceLeft = Infinity;
	let faceRight = -Infinity;
	let bodyLeft = Infinity;
	let bodyRight = -Infinity;
	let hasFace = false;
	let hasBody = false;
	for (const pose of poses) {
		if (pose.kind === 'face') {
			hasFace = true;
			if (pose.left < faceLeft) faceLeft = pose.left;
			if (pose.right > faceRight) faceRight = pose.right;
		} else if (pose.bottom >= band.top && pose.top <= band.bottom) {
			hasBody = true;
			if (pose.left < bodyLeft) bodyLeft = pose.left;
			if (pose.right > bodyRight) bodyRight = pose.right;
		}
	}
	if (!hasFace) {
		faceLeft = reference.faceLeft;
		faceRight = reference.faceRight;
	}
	if (!hasBody) {
		return { left: faceLeft, right: faceRight };
	}
	return {
		left: Math.min(bodyLeft, faceLeft),
		right: Math.max(bodyRight, faceRight)
	};
}

export function computeFullAvatarLayout(input: FullAvatarLayoutInput): FullAvatarLayout {
	const width = Math.max(0, input.viewportWidth);
	const height = Math.max(0, input.viewportHeight);
	const compact = input.compact ?? width <= 760;
	const sideMargin = compact ? COMPACT_SIDE_MARGIN : SIDE_MARGIN;
	const gap = FULL_AVATAR_HORIZONTAL_GAP;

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
	if (!reference && input.avatarAbsent) {
		const geometry = computeVerticalGeometry(input);
		const lane = Math.max(0, Math.floor((width - 2 * sideMargin - gap) / 2));
		const stackBottom = geometry.preferredStackBottom;
		return {
			anchor: 'gutter', modoraAnchor: 'gutter', userAnchor: 'gutter',
			impossible: false, fallback: false, stageScale: 1,
			modoraRight: sideMargin + lane, userLeft: width - sideMargin - lane,
			modoraWidth: lane, userWidth: lane, sideMargin, horizontalGap: gap,
			bottom: height - stackBottom, cardMaxHeight: geometry.cardMaxHeight,
			stackTop: stackBottom - geometry.effectiveHeight, stackBottom
		};
	}
	const visibleModora = input.visibleRoles?.modora ?? true;
	const visibleUser = input.visibleRoles?.user ?? true;
	const visibleImpossible = (choice: { left: SidePlacement; right: SidePlacement }) =>
		(visibleModora && choice.left.anchor === 'impossible') ||
		(visibleUser && choice.right.anchor === 'impossible');
	const geometry = computeVerticalGeometry(input);
	const { effectiveHeight, cardMaxHeight } = geometry;
	const bandRanges = computeFullAvatarBandRanges(input);
	let resolved = reference ?? defaultAvatarStageReference(width, height);
	if (resolved.bands && resolved.bands.length > 0 && !findBand(resolved, bandRanges[0])) {
		// Stale card-band geometry (stack height or vertical layout changed):
		// never place cards from old coordinates; use the deterministic fallback
		// until the Scene answers the new band request.
		resolved = defaultAvatarStageReference(width, height);
	}

	const evaluateAt = (band: FullAvatarBandRange) => {
		const contour = contourForBand(resolved, band);
		if (!contour) return null;
		const left = placeLeftSide(contour.left, sideMargin);
		const right = placeRightSide(contour.right, width, sideMargin);
		return { stackBottom: band.stackBottom, left, right };
	};

	let chosen = evaluateAt(bandRanges[0]);
	if (!chosen) {
		chosen = {
			stackBottom: bandRanges[0].stackBottom,
			left: { anchor: 'impossible', edge: sideMargin, width: 0, gap: FULL_AVATAR_MIN_HORIZONTAL_GAP },
			right: {
				anchor: 'impossible',
				edge: width - sideMargin,
				width: 0,
				gap: FULL_AVATAR_MIN_HORIZONTAL_GAP
			}
		};
	}
	const hasPoseProfile =
		(resolved.bands && resolved.bands.length > 0) ||
		(resolved.poses && resolved.poses.length > 0);
	if (visibleImpossible(chosen) && hasPoseProfile) {
		for (let index = 1; index < bandRanges.length; index += 1) {
			const next = evaluateAt(bandRanges[index]);
			if (!next) continue;
			if (!visibleImpossible(next)) {
				chosen = next;
				break;
			}
		}
	}

	const modoraAnchor = chosen.left.anchor;
	const userAnchor = chosen.right.anchor;
	const impossible = visibleImpossible(chosen);
	if (impossible) {
		const stackBottom = bandRanges[0].stackBottom;
		const stackTop = stackBottom - effectiveHeight;
		const lane = Math.max(0, width - 2 * sideMargin);
		return {
			anchor: 'impossible', modoraAnchor, userAnchor, impossible: true, fallback: true,
			stageScale: Math.max(0, Math.min(1, (stackTop - LABEL_ALLOWANCE - 8) / Math.max(1, height))),
			modoraRight: width - sideMargin, userLeft: sideMargin,
			modoraWidth: lane, userWidth: lane, sideMargin, horizontalGap: gap,
			bottom: height - stackBottom, cardMaxHeight, stackTop, stackBottom
		};
	}
	const stackBottom = chosen.stackBottom;
	const stackTop = stackBottom - effectiveHeight;
	const anchor: FullAvatarLayout['anchor'] = impossible
		? 'impossible'
		: modoraAnchor === 'body' && userAnchor === 'body'
			? 'body'
			: modoraAnchor === 'gutter' && userAnchor === 'gutter'
				? 'gutter'
				: 'mixed';

	return {
		anchor,
		modoraAnchor,
		userAnchor,
		impossible,
		fallback: false,
		stageScale: 1,
		modoraRight: chosen.left.edge,
		userLeft: chosen.right.edge,
		modoraWidth: chosen.left.width,
		userWidth: chosen.right.width,
		sideMargin,
		horizontalGap: gap,
		bottom: height - stackBottom,
		cardMaxHeight,
		stackTop,
		stackBottom
	};
}
