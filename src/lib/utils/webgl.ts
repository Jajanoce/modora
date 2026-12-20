/**
 * Reports whether a WebGL context can be created at all. Chrome blocks new
 * context creation for a page after a context loss ("was blocked"), in
 * which case `getContext` returns null — checked before we let Threlte
 * mount a Canvas so the page shows a fallback instead of crashing with an
 * uncaught WebGLRenderer error.
 *
 * The probe context is released immediately and only a successful result is
 * cached per document, so mounting a fresh scene never leaves another live
 * context, while a transient failure is retried on the next mount.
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

export interface WebGLProbe {
	available: boolean;
	context: WebGLRenderingContext | WebGL2RenderingContext | null;
	release: () => void;
}

/**
 * Creates a WebGL context with the requested attributes on a throwaway canvas
 * and keeps it alive until `release()` is called. Callers that immediately
 * create the real renderer use this so the probe context is not destroyed
 * before the real context exists (WebKitGTK ANGLE shares one EGL renderer per
 * page; releasing the hidden overlay probe first can make the next context
 * fail with "Failed to create a shared renderer: eglCreateContext failed").
 */
export function probeWebGLContext(attributes?: WebGLContextAttributes): WebGLProbe {
	if (typeof document === 'undefined') {
		return { available: false, context: null, release: () => {} };
	}
	let gl: WebGLRenderingContext | WebGL2RenderingContext | null = null;
	try {
		const canvas = document.createElement('canvas');
		gl = canvas.getContext('webgl2', attributes) ?? canvas.getContext('webgl', attributes);
	} catch {
		gl = null;
	}
	if (!gl) return { available: false, context: null, release: () => {} };

	const context = gl;
	let released = false;
	return {
		available: true,
		context,
		release: () => {
			if (released) return;
			released = true;
			releaseProbeContext(context);
		}
	};
}

export function isWebGLAvailable(): boolean {
	if (typeof document === 'undefined') return false;
	if (availabilityByDocument.get(document) === true) return true;

	const probe = probeWebGLContext();
	const available = probe.available;
	probe.release();
	if (available) availabilityByDocument.set(document, true);
	return available;
}
