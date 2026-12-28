/**
 * Minimal platform state needed to decide whether a navigation may use a View
 * Transition.
 */
export interface ViewTransitionContext {
	/** Whether the runtime exposes `document.startViewTransition`. */
	supported: boolean;
	/**
	 * Environment workaround flag (`webkitCompositing`). `undefined` means the
	 * asynchronous platform lookup has not resolved yet.
	 */
	webkitCompositing: boolean | undefined;
}

/**
 * Returns whether the app layout may wrap a navigation in a View Transition.
 *
 * On WebKitGTK with native compositing (CachyOS or Hyprland) snapshotting a
 * page with a live WebGL canvas can crash the WebProcess when Settings first
 * opens, so transitions are skipped only there. Other Linux environments and
 * the browser keep the crossfade. While the flag is unresolved we also skip:
 * a missing animation is harmless, while the crash is fatal.
 */
export function shouldUseViewTransition({
	supported,
	webkitCompositing
}: ViewTransitionContext): boolean {
	return supported && webkitCompositing === false;
}
