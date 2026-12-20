/**
 * Reports whether a WebGL context can be created at all. Chrome blocks new
 * context creation for a page after a context loss ("was blocked"), in
 * which case `getContext` returns null — checked before we let Threlte
 * mount a Canvas so the page shows a fallback instead of crashing with an
 * uncaught WebGLRenderer error.
 *
 * The probe context is released immediately and the result is cached per
 * document, so mounting a fresh scene never leaves another live context or
 * probes availability again in the same session.
 */
const availabilityByDocument = new WeakMap<object, boolean>();

function releaseProbeContext(gl: unknown): void {
	try {
		const extension = (
			gl as { getExtension?: (name: string) => { loseContext?: () => void } | null }
		).getExtension?.('WEBGL_lose_context');
		extension?.loseContext?.();
	} catch {
		// A missing or failing extension must not change the availability result.
	}
}

export function isWebGLAvailable(): boolean {
	if (typeof document === 'undefined') return false;
	const cached = availabilityByDocument.get(document);
	if (cached !== undefined) return cached;

	let available = false;
	try {
		const canvas = document.createElement('canvas');
		const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
		available = gl != null;
		if (gl) releaseProbeContext(gl);
	} catch {
		available = false;
	}
	availabilityByDocument.set(document, available);
	return available;
}