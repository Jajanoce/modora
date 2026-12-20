export interface RendererOptionsInput {
	overlay: boolean;
	webkitCompositing: boolean;
}

/** Maximum time the overlay waits for the platform flag before using legacy options. */
export const OVERLAY_WORKAROUNDS_TIMEOUT_MS = 1500;

export interface VrmRendererOptions {
	antialias: true;
	alpha: true;
	preserveDrawingBuffer: boolean;
	premultipliedAlpha?: true;
}

/**
 * Environment workaround (S2/S8): only the transparent overlay on WebKitGTK
 * compositing environments (CachyOS or Hyprland) drops preserveDrawingBuffer
 * and clears with premultiplied alpha so the compositor does not retain a
 * ghost trail when the avatar moves. Every other scene and environment keeps
 * the historical renderer options.
 */
export function usesOverlayCompositingWorkaround({
	overlay,
	webkitCompositing
}: RendererOptionsInput): boolean {
	return overlay && webkitCompositing === true;
}

export function getRendererOptions(input: RendererOptionsInput): VrmRendererOptions {
	if (!usesOverlayCompositingWorkaround(input)) {
		return { antialias: true, alpha: true, preserveDrawingBuffer: true };
	}
	return {
		antialias: true,
		alpha: true,
		preserveDrawingBuffer: false,
		premultipliedAlpha: true
	};
}

/**
 * Resolves with `promise`, or with `fallback` when the promise rejects or
 * `timeoutMs` elapses first. Any late result or rejection is ignored.
 */
export function resolveWithin<T>(
	promise: Promise<T>,
	timeoutMs: number,
	fallback: T
): Promise<T> {
	return new Promise<T>((resolve) => {
		let settled = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const finish = (value: T) => {
			if (settled) return;
			settled = true;
			if (timer !== undefined) clearTimeout(timer);
			resolve(value);
		};
		timer = setTimeout(() => finish(fallback), timeoutMs);
		promise.then(finish, () => finish(fallback));
	});
}
