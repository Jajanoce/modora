import { invoke } from '@tauri-apps/api/core';

export interface OverlayOpacityDeps {
	isTauri: () => boolean;
	invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
}

/** Applies 100% window opacity; resolves true only when applied, false outside Tauri, when not found, or on error. */
export function createOverlayOpacityClient(deps: OverlayOpacityDeps): () => Promise<boolean> {
	return async () => {
		if (!deps.isTauri()) return false;
		try {
			return (await deps.invoke('set_overlay_opaque')) === true;
		} catch (error) {
			console.warn('[overlay-opacity] set_overlay_opaque failed', error);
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

let defaultClient: (() => Promise<boolean>) | undefined;

export function setOverlayOpaque(): Promise<boolean> {
	defaultClient ??= createOverlayOpacityClient({
		isTauri: hasTauriGlobals,
		invoke: (command, args) => invoke(command, args)
	});
	return defaultClient();
}
