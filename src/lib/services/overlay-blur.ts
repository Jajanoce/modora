import { invoke } from '@tauri-apps/api/core';

export interface OverlayBlurDeps {
	isTauri: () => boolean;
	invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
}

/** Applies the overlay background blur setting; outside Tauri or on failure it stays quiet. */
export function createOverlayBlurClient(
	deps: OverlayBlurDeps
): (enabled: boolean) => Promise<void> {
	return async (enabled) => {
		if (!deps.isTauri()) return;
		try {
			await deps.invoke('set_overlay_no_blur', { enabled });
		} catch (error) {
			console.warn('[overlay-blur] set_overlay_no_blur failed', error);
		}
	};
}

function hasTauriGlobals(): boolean {
	return (
		typeof window !== 'undefined' &&
		('__TAURI_INTERNALS__' in window || '__TAURI__' in window)
	);
}

let defaultClient: ((enabled: boolean) => Promise<void>) | undefined;

export function setOverlayNoBlur(enabled: boolean): Promise<void> {
	defaultClient ??= createOverlayBlurClient({
		isTauri: hasTauriGlobals,
		invoke: (command, args) => invoke(command, args)
	});
	return defaultClient(enabled);
}
