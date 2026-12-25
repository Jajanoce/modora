import { invoke } from '@tauri-apps/api/core';

export interface OverlayBlurDeps {
	isTauri: () => boolean;
	invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
}

/** Applies overlay blur; resolves true only when applied, false outside Tauri, when not found, or on error. */
export function createOverlayBlurClient(
	deps: OverlayBlurDeps
): (enabled: boolean) => Promise<boolean> {
	return async (enabled) => {
		if (!deps.isTauri()) return false;
		try {
			return (await deps.invoke('set_overlay_no_blur', { enabled })) === true;
		} catch (error) {
			console.warn('[overlay-blur] set_overlay_no_blur failed', error);
			return false;
		}
	};
}

function hasTauriGlobals(): boolean {
	return (
		typeof window !== 'undefined' &&
		('__TAURI_INTERNALS__' in window || '__TAURI__' in window)
	);
}

let defaultClient: ((enabled: boolean) => Promise<boolean>) | undefined;

export function setOverlayNoBlur(enabled: boolean): Promise<boolean> {
	defaultClient ??= createOverlayBlurClient({
		isTauri: hasTauriGlobals,
		invoke: (command, args) => invoke(command, args)
	});
	return defaultClient(enabled);
}
