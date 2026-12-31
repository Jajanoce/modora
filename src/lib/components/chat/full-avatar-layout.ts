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
	/** Vertical face span (chin up) for band-aware face safety. */
	faceTop?: number;
	faceBottom?: number;
	/** Exact posed torso/arm contours measured for each card-band candidate. */
	bands?: AvatarBandContour[];
	/** Posed torso/arm/face screen boxes (profile fixtures and fallback). */
	poses?: AvatarPoseRect[];
	viewportWidth?: number;
	viewportHeight?: number;
	modelKey?: string;
	displayMode?: string;
}

export type FullAvatarEntryMetric = { role: 'modora' | 'user'; height: number };

export interface FullAvatarLayoutInput {
	viewportWidth: number;
	viewportHeight: number;
	reference: AvatarStageReference | null;
	stackHeight: number;
	cardCount: number;
	entries?: FullAvatarEntryMetric[];
	compact?: boolean;
	modelKey?: string;
	avatarAbsent?: boolean;
	visibleRoles?: { modora: boolean; user: boolean };
	/** Per-role readable minimum width (short one-line messages may be narrower than 200px). */
	cardMinWidths?: { modora?: number; user?: number };
}

export type SideAnchor = 'body' | 'gutter';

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
	faceRelocated: boolean;
	modoraSuppressed: boolean;
	userSuppressed: boolean;
	suppressedEntries: boolean[];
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
 * Sample a short settle window of rest/idle frames and then freeze. While
 * frozen, animation-driven frames are ignored until the key changes.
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
 * Identity of a live measured reference: viewport, model and requested bands.
 * Contours are deliberately excluded so animation frames with the same bands
 * share one frozen identity, while new bands (new message) or a new viewport
 * produce a new key. Summary fixtures without bands are not frozen here.
 */
export function liveAvatarReferenceKey(reference: AvatarStageReference | null): string | null {
	if (!reference) return null;
	if (reference.viewportWidth === undefined || reference.viewportHeight === undefined) return null;
	if (!reference.bands || reference.bands.length === 0) return null;
	const bands = reference.bands.map((band) => `${band.top}:${band.bottom}`).join(',');
	return `${reference.viewportWidth}x${reference.viewportHeight}|${reference.modelKey ?? ''}|${reference.displayMode ?? ''}|${bands}`;
}

export interface AvatarBandRequest {
	viewportWidth: number;
	viewportHeight: number;
	modelKey: string;
	displayMode?: string;
	bands: { top: number; bottom: number }[];
}

let currentBandRequest: AvatarBandRequest | null = null;
let currentBandRequestKey = '';

/** Route -> Scene: publish the card-band candidates to measure this frame. */
export function publishAvatarStageBandRequest(request: AvatarBandRequest | null) {
	const key = request
		? `${request.viewportWidth}|${request.viewportHeight}|${request.modelKey}|${request.displayMode ?? ''}|${request.bands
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
export const FULL_AVATAR_MIN_CARD_WIDTH = 200;

const SIDE_MARGIN = 24;
const COMPACT_SIDE_MARGIN = 16;
const TOP_MARGIN = 16;
const BOTTOM_RESERVE = 160;
const COMPACT_BOTTOM_RESERVE = 152;
const CARD_MAX_HEIGHT = 190;
const COMPACT_CARD_MAX_HEIGHT = 130;
const MIN_CARD_HEIGHT = 46;
const LABEL_ALLOWANCE = 12;
const SHADOW_ALLOWANCE = 0;
const FACE_CLEARANCE = 16;
const MAX_VERTICAL_FACE_ADJUST_RATIO = 0.08;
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
	if (candidate.displayMode !== undefined && typeof candidate.displayMode !== 'string') return null;
	const hasFaceTop = candidate.faceTop !== undefined;
	const hasFaceBottom = candidate.faceBottom !== undefined;
	if (hasFaceTop !== hasFaceBottom) return null;
	if (
		hasFaceTop &&
		(typeof candidate.faceTop !== 'number' ||
			!Number.isFinite(candidate.faceTop) ||
			typeof candidate.faceBottom !== 'number' ||
			!Number.isFinite(candidate.faceBottom) ||
			candidate.faceTop >= candidate.faceBottom)
	) {
		return null;
	}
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
	if (candidate.faceTop !== undefined && candidate.faceBottom !== undefined) {
		sanitized.faceTop = candidate.faceTop;
		sanitized.faceBottom = candidate.faceBottom;
	}
	if (candidate.viewportWidth !== undefined) sanitized.viewportWidth = candidate.viewportWidth;
	if (candidate.viewportHeight !== undefined) sanitized.viewportHeight = candidate.viewportHeight;
	if (candidate.modelKey !== undefined) sanitized.modelKey = candidate.modelKey;
	if (candidate.displayMode !== undefined) sanitized.displayMode = candidate.displayMode;
	if (poses !== undefined) sanitized.poses = poses;
	if (bands !== undefined) sanitized.bands = bands;
	return sanitized;
}

interface SidePlacement {
	anchor: SideAnchor;
	/** Inner-facing card edge. */
	edge: number;
	/** Space available from the window gutter to the inner edge (or pinned width). */
	width: number;
	gap: number;
	faceSafe: boolean;
}

function placeLeftSide(
	contourLeft: number,
	sideMargin: number,
	pinnedWidth: number,
	faceLeft: number | null
): SidePlacement {
	const edge = contourLeft - FULL_AVATAR_HORIZONTAL_GAP;
	const lane = edge - sideMargin;
	if (lane >= pinnedWidth) {
		return {
			anchor: 'body',
			edge,
			width: lane,
			gap: FULL_AVATAR_HORIZONTAL_GAP,
			faceSafe: true
		};
	}
	const minEdge = contourLeft - FULL_AVATAR_MIN_HORIZONTAL_GAP;
	const minLane = minEdge - sideMargin;
	if (minLane >= pinnedWidth) {
		return {
			anchor: 'body',
			edge: minEdge,
			width: minLane,
			gap: FULL_AVATAR_MIN_HORIZONTAL_GAP,
			faceSafe: true
		};
	}
	const pinnedEdge = sideMargin + pinnedWidth;
	return {
		anchor: 'gutter',
		edge: pinnedEdge,
		width: pinnedWidth,
		gap: contourLeft - pinnedEdge,
		faceSafe: faceLeft === null || pinnedEdge <= faceLeft - FACE_CLEARANCE
	};
}

function placeRightSide(
	contourRight: number,
	viewportWidth: number,
	sideMargin: number,
	pinnedWidth: number,
	faceRight: number | null
): SidePlacement {
	const edge = contourRight + FULL_AVATAR_HORIZONTAL_GAP;
	const lane = viewportWidth - sideMargin - edge;
	if (lane >= pinnedWidth) {
		return {
			anchor: 'body',
			edge,
			width: lane,
			gap: FULL_AVATAR_HORIZONTAL_GAP,
			faceSafe: true
		};
	}
	const minEdge = contourRight + FULL_AVATAR_MIN_HORIZONTAL_GAP;
	const minLane = viewportWidth - sideMargin - minEdge;
	if (minLane >= pinnedWidth) {
		return {
			anchor: 'body',
			edge: minEdge,
			width: minLane,
			gap: FULL_AVATAR_MIN_HORIZONTAL_GAP,
			faceSafe: true
		};
	}
	const pinnedEdge = viewportWidth - sideMargin - pinnedWidth;
	return {
		anchor: 'gutter',
		edge: pinnedEdge,
		width: pinnedWidth,
		gap: pinnedEdge - contourRight,
		faceSafe: faceRight === null || pinnedEdge >= faceRight + FACE_CLEARANCE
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
		preferredStackBottom,
		maxBottomY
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
	// Bounded downward face-safe adjustment: keep the stack at chest/shoulder
	// height instead of falling back to the composer.
	const maxFaceAdjustBottom = Math.min(
		geometry.maxBottomY,
		geometry.preferredStackBottom + height * MAX_VERTICAL_FACE_ADJUST_RATIO
	);
	let lower = geometry.preferredStackBottom + VERTICAL_SLOT_STEP;
	while (lower <= maxFaceAdjustBottom + 0.001) {
		bands.push(bandAt(lower, geometry));
		lower += VERTICAL_SLOT_STEP;
	}
	return bands;
}

/**
 * L20: continue the vertical band search beyond the local ±8% face-adjust
 * window, nearest to the preferred chest/shoulder slot first, while staying
 * between the top margin and the bottom composer reserve.
 */
export function computeFullAvatarExtendedBandRanges(input: {
	viewportWidth: number;
	viewportHeight: number;
	stackHeight: number;
	cardCount: number;
	compact?: boolean;
}): FullAvatarBandRange[] {
	const height = Math.max(0, input.viewportHeight);
	const geometry = computeVerticalGeometry(input);
	const guardHeight = Math.min(
		geometry.maxStackHeight,
		Math.max(geometry.effectiveHeight, geometry.minStackHeight)
	);
	const preferred = geometry.preferredStackBottom;
	const localTopLimit = height * FULL_AVATAR_BAND_TOP + guardHeight + LABEL_ALLOWANCE;
	const localBottomLimit = Math.min(
		geometry.maxBottomY,
		preferred + height * MAX_VERTICAL_FACE_ADJUST_RATIO
	);
	const topLimit = TOP_MARGIN + guardHeight + LABEL_ALLOWANCE;
	const bottomLimit = geometry.maxBottomY;
	const candidates: FullAvatarBandRange[] = [];
	for (let value = preferred + VERTICAL_SLOT_STEP; value <= bottomLimit + 0.001; value += VERTICAL_SLOT_STEP) {
		if (value > localBottomLimit + 0.001) candidates.push(bandAt(value, geometry));
	}
	for (let value = preferred - VERTICAL_SLOT_STEP; value >= topLimit - 0.001; value -= VERTICAL_SLOT_STEP) {
		if (value < localTopLimit - 0.001) candidates.push(bandAt(value, geometry));
	}
	candidates.sort((a, b) => {
		const distanceA = Math.abs(a.stackBottom - preferred);
		const distanceB = Math.abs(b.stackBottom - preferred);
		if (Math.abs(distanceA - distanceB) > 0.001) return distanceA - distanceB;
		return b.stackBottom - a.stackBottom;
	});
	return candidates;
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

interface BandContour {
	bodyLeft: number;
	bodyRight: number;
	faceLeft: number | null;
	faceRight: number | null;
}

function summaryFaceGuard(
	reference: AvatarStageReference,
	band: FullAvatarBandRange
): { left: number; right: number } | null {
	if (reference.faceTop !== undefined && reference.faceBottom !== undefined) {
		if (!(band.bottom > reference.faceTop && band.top < reference.faceBottom)) return null;
	}
	return { left: reference.faceLeft, right: reference.faceRight };
}

function faceGuardForBounds(reference: AvatarStageReference, top: number, bottom: number) {
	const facePoses = reference.poses?.filter((pose) => pose.kind === 'face') ?? [];
	if (facePoses.length > 0) {
		const hits = facePoses.filter((pose) => pose.bottom >= top && pose.top <= bottom);
		return hits.length ? { left: Math.min(...hits.map((p) => p.left)), right: Math.max(...hits.map((p) => p.right)) } : null;
	}
	if (reference.faceTop !== undefined && reference.faceBottom !== undefined && !(bottom > reference.faceTop && top < reference.faceBottom)) return null;
	return { left: reference.faceLeft, right: reference.faceRight };
}

function contourForBand(
	reference: AvatarStageReference,
	band: FullAvatarBandRange
): BandContour | null {
	if (reference.bands && reference.bands.length > 0) {
		const match = findBand(reference, band);
		if (!match) return null;
		const guard = summaryFaceGuard(reference, band);
		return {
			bodyLeft: match.bodyLeft,
			bodyRight: match.bodyRight,
			faceLeft: guard?.left ?? null,
			faceRight: guard?.right ?? null
		};
	}
	const poses = reference.poses;
	if (!poses || poses.length === 0) {
		const guard = summaryFaceGuard(reference, band);
		return {
			bodyLeft: reference.bodyLeft,
			bodyRight: reference.bodyRight,
			faceLeft: guard?.left ?? null,
			faceRight: guard?.right ?? null
		};
	}
	let faceLeft = Infinity;
	let faceRight = -Infinity;
	let bodyLeft = Infinity;
	let bodyRight = -Infinity;
	let hasFacePose = false;
	let hasFaceInBand = false;
	let hasBody = false;
	for (const pose of poses) {
		if (pose.kind === 'face') {
			hasFacePose = true;
			if (pose.bottom >= band.top && pose.top <= band.bottom) {
				hasFaceInBand = true;
				if (pose.left < faceLeft) faceLeft = pose.left;
				if (pose.right > faceRight) faceRight = pose.right;
			}
		} else if (pose.bottom >= band.top && pose.top <= band.bottom) {
			hasBody = true;
			if (pose.left < bodyLeft) bodyLeft = pose.left;
			if (pose.right > bodyRight) bodyRight = pose.right;
		}
	}
	const guard = hasFacePose
		? hasFaceInBand
			? { left: faceLeft, right: faceRight }
			: null
		: summaryFaceGuard(reference, band);
	if (!hasBody) {
		bodyLeft = reference.bodyLeft;
		bodyRight = reference.bodyRight;
	}
	return {
		bodyLeft,
		bodyRight,
		faceLeft: guard?.left ?? null,
		faceRight: guard?.right ?? null
	};
}

function contourForExtendedBand(
	reference: AvatarStageReference,
	band: FullAvatarBandRange
): BandContour {
	if (reference.bands && reference.bands.length > 0) {
		const guard = summaryFaceGuard(reference, band);
		return {
			bodyLeft: reference.bodyLeft,
			bodyRight: reference.bodyRight,
			faceLeft: guard?.left ?? null,
			faceRight: guard?.right ?? null
		};
	}
	const contour = contourForBand(reference, band);
	if (contour) return contour;
	const guard = summaryFaceGuard(reference, band);
	return {
		bodyLeft: reference.bodyLeft,
		bodyRight: reference.bodyRight,
		faceLeft: guard?.left ?? null,
		faceRight: guard?.right ?? null
	};
}

function gutterLeft(
	sideMargin: number,
	pinnedWidth: number,
	faceLeft: number | null
): SidePlacement {
	const edge = sideMargin + pinnedWidth;
	return {
		anchor: 'gutter',
		edge,
		width: pinnedWidth,
		gap: 0,
		faceSafe: faceLeft === null || edge <= faceLeft - FACE_CLEARANCE
	};
}

function gutterRight(
	viewportWidth: number,
	sideMargin: number,
	pinnedWidth: number,
	faceRight: number | null
): SidePlacement {
	const edge = viewportWidth - sideMargin - pinnedWidth;
	return {
		anchor: 'gutter',
		edge,
		width: pinnedWidth,
		gap: 0,
		faceSafe: faceRight === null || edge >= faceRight + FACE_CLEARANCE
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
	if (!reference && input.avatarAbsent) {
		const geometry = computeVerticalGeometry(input);
		const lane = Math.min(
			availableWidth,
			Math.max(
				Math.min(Math.max(modoraPinnedWidth, userPinnedWidth), availableWidth),
				Math.floor((availableWidth - gap) / 2)
			)
		);
		const stackBottom = geometry.preferredStackBottom;
		return {
			anchor: 'gutter', modoraAnchor: 'gutter', userAnchor: 'gutter',
			impossible: false, faceRelocated: false,
			modoraSuppressed: false, userSuppressed: false, suppressedEntries: [],
			modoraRight: sideMargin + lane, userLeft: width - sideMargin - lane,
			modoraWidth: lane, userWidth: lane, sideMargin, horizontalGap: gap,
			bottom: height - stackBottom, cardMaxHeight: geometry.cardMaxHeight,
			stackTop: stackBottom - geometry.effectiveHeight, stackBottom
		};
	}
	const visibleModora = input.visibleRoles?.modora ?? true;
	const visibleUser = input.visibleRoles?.user ?? true;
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
	const rawEntries = input.entries;
	const entries = rawEntries && rawEntries.length > 0 && rawEntries.length === Math.max(1, Math.floor(input.cardCount))
		? rawEntries.map((e) => ({ role: e.role === 'user' ? ('user' as const) : ('modora' as const), height: Number.isFinite(e.height) ? Math.max(0, e.height) : 0 })) : null;
	let entryCursor = 0;
	const entryRanges = entries?.map((entry) => {
		const top = entryCursor - LABEL_ALLOWANCE;
		entryCursor += entry.height + FULL_AVATAR_VERTICAL_GAP;
		return { top, bottom: entryCursor - FULL_AVATAR_VERTICAL_GAP };
	});
	const evaluateEntriesAt = (band: FullAvatarBandRange, extended: boolean) => {
		const top = band.stackBottom - effectiveHeight;
		let leftFace = Infinity;
		let rightFace = -Infinity;
		const guards = entryRanges!.map((range, index) => {
			const guard = faceGuardForBounds(resolved, top + range.top, top + range.bottom);
			if (!guard) return guard;
			if (entries![index].role === 'modora') leftFace = Math.min(leftFace, guard.left);
			else rightFace = Math.max(rightFace, guard.right);
			return guard;
		});
		const leftGuard = Number.isFinite(leftFace) ? leftFace : null;
		const rightGuard = Number.isFinite(rightFace) ? rightFace : null;
		const contour = extended ? null : contourForBand(resolved, band);
		if (!extended && !contour) return null;
		const left = extended ? gutterLeft(sideMargin, modoraPinnedWidth, leftGuard)
			: placeLeftSide(leftGuard !== null ? Math.min(contour!.bodyLeft, leftGuard) : contour!.bodyLeft, sideMargin, modoraPinnedWidth, leftGuard);
		const right = extended ? gutterRight(width, sideMargin, userPinnedWidth, rightGuard)
			: placeRightSide(rightGuard !== null ? Math.max(contour!.bodyRight, rightGuard) : contour!.bodyRight, width, sideMargin, userPinnedWidth, rightGuard);
		const suppressedEntries = entries!.map((entry, index) => {
			const guard = guards[index];
			if (!guard) return false;
			const edge = (entry.role === 'modora' ? left : right).edge;
			return entry.role === 'modora' ? edge > guard.left - FACE_CLEARANCE : edge < guard.right + FACE_CLEARANCE;
		});
		const safeCount = suppressedEntries.filter((suppressed) => !suppressed).length;
		return { stackBottom: band.stackBottom, left, right, faceSafe: safeCount === entries!.length, safeCount, suppressedEntries };
	};
	const evaluateAt = (band: FullAvatarBandRange) => {
		if (entries) return evaluateEntriesAt(band, false);
		const contour = contourForBand(resolved, band);
		if (!contour) return null;
		const faceActive = contour.faceLeft !== null && contour.faceRight !== null;
		const contourLeft = faceActive ? Math.min(contour.bodyLeft, contour.faceLeft!) : contour.bodyLeft;
		const contourRight = faceActive ? Math.max(contour.bodyRight, contour.faceRight!) : contour.bodyRight;
		const left = placeLeftSide(contourLeft, sideMargin, modoraPinnedWidth, faceActive ? contour.faceLeft : null);
		const right = placeRightSide(contourRight, width, sideMargin, userPinnedWidth, faceActive ? contour.faceRight : null);
		return { stackBottom: band.stackBottom, left, right, faceSafe: (!visibleModora || left.faceSafe) && (!visibleUser || right.faceSafe), safeCount: (visibleModora && left.faceSafe ? 1 : 0) + (visibleUser && right.faceSafe ? 1 : 0), suppressedEntries: [] };
	};
	const evaluateExtendedAt = (band: FullAvatarBandRange) => {
		if (entries) return evaluateEntriesAt(band, true);
		const contour = contourForExtendedBand(resolved, band);
		const faceActive = contour.faceLeft !== null && contour.faceRight !== null;
		const left = gutterLeft(sideMargin, modoraPinnedWidth, faceActive ? contour.faceLeft : null);
		const right = gutterRight(width, sideMargin, userPinnedWidth, faceActive ? contour.faceRight : null);
		return { stackBottom: band.stackBottom, left, right, faceSafe: (!visibleModora || left.faceSafe) && (!visibleUser || right.faceSafe), safeCount: (visibleModora && left.faceSafe ? 1 : 0) + (visibleUser && right.faceSafe ? 1 : 0), suppressedEntries: [] };
	};
	const defaultCandidate = evaluateAt(bandRanges[0]);
	const defaultFaceSafe = defaultCandidate?.faceSafe ?? false;
	type Candidate = NonNullable<ReturnType<typeof evaluateAt>>;
	const selectPartial = (candidates: (Candidate | null)[]): Candidate | null => {
		let best: Candidate | null = null;
		for (const candidate of candidates) if (candidate && candidate.safeCount > 0 && (!best || candidate.safeCount > best.safeCount)) best = candidate;
		return best;
	};

	let chosen: Candidate | null = null;
	let safeChosen: Candidate | null = null;
	for (const band of bandRanges) {
		const candidate = evaluateAt(band);
		if (!candidate || !candidate.faceSafe) continue;
		if (!safeChosen) safeChosen = candidate;
		const bothBody =
			(!visibleModora || candidate.left.anchor === 'body') &&
			(!visibleUser || candidate.right.anchor === 'body');
		if (bothBody) {
			chosen = candidate;
			break;
		}
	}
	if (!chosen && safeChosen) chosen = safeChosen;
	if (!chosen) {
		const extendedBands = computeFullAvatarExtendedBandRanges(input);
		for (const band of extendedBands) {
			const candidate = evaluateExtendedAt(band);
			if (candidate?.faceSafe) {
				chosen = candidate;
				break;
			}
		}
	}
	if (!chosen) {
		// L21: if no band fits both roles, keep the maximum number of face-safe
		// roles and suppress only the floating cards that do not fit.
		chosen = selectPartial(bandRanges.map((band) => evaluateAt(band)));
		if (!chosen) {
			chosen = selectPartial(
				computeFullAvatarExtendedBandRanges(input).map((band) => evaluateExtendedAt(band))
			);
		}
		if (!chosen) chosen = evaluateAt(bandRanges[0]);
	}
	if (!chosen) {
		const stackBottom = bandRanges[0].stackBottom;
		return {
			anchor: 'impossible', modoraAnchor: 'gutter', userAnchor: 'gutter',
			impossible: true, faceRelocated: true,
			modoraSuppressed: visibleModora, userSuppressed: visibleUser,
			suppressedEntries: entries ? entries.map(() => true) : [],
			modoraRight: sideMargin + modoraPinnedWidth,
			userLeft: width - sideMargin - userPinnedWidth, modoraWidth: modoraPinnedWidth,
			userWidth: userPinnedWidth, sideMargin, horizontalGap: gap,
			bottom: height - stackBottom, cardMaxHeight,
			stackTop: stackBottom - effectiveHeight, stackBottom
		};
	}
	const suppressedEntries = entries ? chosen.suppressedEntries : [];
	const roleSuppressed = (role: 'modora' | 'user') => entries?.some((entry, index) => entry.role === role && suppressedEntries[index]) ?? false;
	const modoraSuppressed = entries ? roleSuppressed('modora') : visibleModora && !chosen.left.faceSafe;
	const userSuppressed = entries ? roleSuppressed('user') : visibleUser && !chosen.right.faceSafe;
	const impossible = entries ? suppressedEntries.some(Boolean) : modoraSuppressed || userSuppressed;
	const faceRelocated = !defaultFaceSafe;
	const modoraAnchor = chosen.left.anchor;
	const userAnchor = chosen.right.anchor;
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
		faceRelocated,
		modoraSuppressed,
		userSuppressed,
		suppressedEntries,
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
