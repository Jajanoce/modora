/**
 * Gate for creating the floating-avatar WebGL renderer on Linux.
 *
 * On Linux/WebKitGTK with the NVIDIA driver the overlay WebProcess crashed (SIGFPE in
 * libnvidia-eglcore) in the first frame after the hidden overlay window became visible,
 * when the first drawing-buffer resize ran while the window geometry was still settling.
 * The renderer is therefore created only once the page is visible and its viewport has
 * been valid and unchanged for several consecutive frames. No fixed delays are used:
 * readiness is driven by visibility events and animation frames.
 */
export interface ReadyEnv {
	visible: () => boolean;
	size: () => { w: number; h: number };
	raf: (cb: () => void) => number;
	cancelRaf: (id: number) => void;
	onVisibility: (cb: () => void) => () => void;
}

export function browserReadyEnv(): ReadyEnv {
	return {
		visible: () => document.visibilityState === 'visible',
		size: () => ({ w: window.innerWidth, h: window.innerHeight }),
		raf: (cb) => requestAnimationFrame(() => cb()),
		cancelRaf: (id) => cancelAnimationFrame(id),
		onVisibility: (cb) => {
			document.addEventListener('visibilitychange', cb);
			return () => document.removeEventListener('visibilitychange', cb);
		}
	};
}

/** Linux desktop WebView (excludes Android, which also reports "Linux"). */
export function isLinuxDesktop(): boolean {
	const ua = typeof navigator === 'undefined' ? undefined : navigator?.userAgent;
	return typeof ua === 'string' && /Linux/.test(ua) && !/Android/.test(ua);
}

/**
 * Calls `onReady` once the page is visible and its size has been valid (>0, finite) and
 * identical for `frames` consecutive animation frames. Returns a cancel function.
 */
export function whenStableVisible(
	env: ReadyEnv,
	onReady: () => void,
	frames = 3,
	log?: (msg: string) => void
): () => void {
	let rafId = 0;
	let last = '';
	let count = 0;
	let done = false;
	let cancelled = false;

	const reset = () => {
		last = '';
		count = 0;
	};
	const stopRaf = () => {
		if (rafId) env.cancelRaf(rafId);
		rafId = 0;
	};
	const tick = () => {
		rafId = 0;
		if (done || cancelled) return;
		if (!env.visible()) {
			reset();
			return; // wait for the visibility event; no frames are scheduled while hidden
		}
		const { w, h } = env.size();
		if (!(w > 0 && h > 0 && Number.isFinite(w) && Number.isFinite(h))) {
			reset();
		} else {
			const key = `${w}x${h}`;
			count = key === last ? count + 1 : 1;
			last = key;
			if (count >= frames) {
				done = true;
				unsubscribe();
				log?.(`ready: visible and stable ${key} for ${count} frames`);
				onReady();
				return;
			}
		}
		rafId = env.raf(tick);
	};
	const unsubscribe = env.onVisibility(() => {
		if (done || cancelled) return;
		stopRaf();
		reset();
		if (env.visible()) rafId = env.raf(tick);
	});
	if (env.visible()) rafId = env.raf(tick);
	return () => {
		cancelled = true;
		stopRaf();
		unsubscribe();
	};
}
