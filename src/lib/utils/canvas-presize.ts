/**
 * Sets a canvas backing store to its final size BEFORE a WebGL context is created on it.
 *
 * Without a context these writes only store the size; they do not touch any GPU surface.
 * three.js then initializes from the canvas size, so the first real `renderer.setSize()` of
 * the floating avatar no longer reallocates the drawing buffer right after context creation
 * (the step that crashed the NVIDIA EGL driver on Linux). The size matches three.js's own
 * `setSize` arithmetic: floor(cssSize * pixelRatio).
 *
 * Returns true when a write was made. Invalid, zero or already-correct sizes are ignored.
 */
export interface PresizableCanvas {
	width: number;
	height: number;
	readonly clientWidth: number;
	readonly clientHeight: number;
}

export function presizeCanvas(canvas: PresizableCanvas, dpr: number): boolean {
	const { clientWidth, clientHeight } = canvas;
	if (!(Number.isFinite(clientWidth) && Number.isFinite(clientHeight))) return false;
	if (!(Number.isFinite(dpr) && dpr > 0)) return false;
	const w = Math.floor(clientWidth * dpr);
	const h = Math.floor(clientHeight * dpr);
	if (!(w > 0 && h > 0)) return false;
	if (canvas.width === w && canvas.height === h) return false;
	canvas.width = w;
	canvas.height = h;
	return true;
}
