const SEGMENTS = 28;
const STEP = 270 / SEGMENTS;
const RADIUS = 86;

function point(degrees: number) {
	const radians = degrees * Math.PI / 180;
	return [100 + RADIUS * Math.cos(radians), 100 + RADIUS * Math.sin(radians)].join(' ');
}

const paths = Array.from({ length: SEGMENTS }, (_, i) => {
	const start = 135 + i * STEP;
	return `M ${point(start)} A ${RADIUS} ${RADIUS} 0 0 1 ${point(start + STEP * 0.76)}`;
});

export function arcSegments(value: number, active: boolean) {
	const percent = Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 0;
	const lit = Math.round(percent / 100 * SEGMENTS);
	return paths.map((path, i) => ({ path, state: i >= lit ? 'off' : active ? 'lit' : 'muted' }));
}

export function ringGeometry(count: number, step: number) {
	const length = Math.floor(count);
	const size = length * step + 1; // Include the outer half of the 2px stroke.
	if (!Number.isSafeInteger(length) || length < 1 || !Number.isFinite(step) || step <= 0 || !Number.isFinite(size)) {
		return { size: 1, radii: [] };
	}
	return { size, radii: Array.from({ length }, (_, i) => (i + 1) * step) };
}
