export const ARC_VIEWBOX_SIZE = 200;
export const ARC_STROKE = 16;
export const ARC_COMPACT_STROKE = 14;
const ARC_CENTER = ARC_VIEWBOX_SIZE / 2;
const ARC_START_DEGREES = 135;
const ARC_SWEEP_DEGREES = 270;
const ARC_GAP_RATIO = 0.24;
const SEGMENTS = 28;
const STEP = ARC_SWEEP_DEGREES / SEGMENTS;
const RADIUS = Math.min(86, ARC_CENTER - ARC_STROKE / 2);

function point(degrees: number) {
	const radians = degrees * Math.PI / 180;
	return [ARC_CENTER + RADIUS * Math.cos(radians), ARC_CENTER + RADIUS * Math.sin(radians)].join(' ');
}

const paths = Array.from({ length: SEGMENTS }, (_, i) => {
	const start = ARC_START_DEGREES + i * STEP;
	return `M ${point(start)} A ${RADIUS} ${RADIUS} 0 0 1 ${point(start + STEP * (1 - ARC_GAP_RATIO))}`;
});

export function arcSegments(value: number, active: boolean) {
	const percent = Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 0;
	const lit = Math.round(percent / 100 * SEGMENTS);
	return paths.map((path, i) => ({ path, state: i >= lit ? 'off' : active ? 'lit' : 'muted' }));
}

export const SEG_RING_SIZE = 230;
const SEG_RING_GAP = 0.35;
const stageRings = [[0.9, 22, 5], [0.68, 17, 4], [0.46, 12, 3]].map(([ratio, count, stroke]) => {
	const radius = ratio * SEG_RING_SIZE;
	const step = Math.PI * radius / 2 / count;
	return { radius, stroke, arc: step * (1 - SEG_RING_GAP), gap: step * SEG_RING_GAP };
});

export function segmentedRings() {
	return stageRings;
}

export function ringGeometry(count: number, step: number) {
	const length = Math.floor(count);
	const size = length * step + 1; // Include the outer half of the 2px stroke.
	if (!Number.isSafeInteger(length) || length < 1 || !Number.isFinite(step) || step <= 0 || !Number.isFinite(size)) {
		return { size: 1, radii: [] };
	}
	return { size, radii: Array.from({ length }, (_, i) => (i + 1) * step) };
}
