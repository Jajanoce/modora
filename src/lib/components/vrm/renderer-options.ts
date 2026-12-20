export interface RendererOptionsInput {
	overlay: boolean;
	webkitCompositing: boolean;
}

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
