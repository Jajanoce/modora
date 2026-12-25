import { invoke } from '@tauri-apps/api/core';

export interface OverlayBorderDeps {
	isTauri: () => boolean;
	invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
}

/** Applies the overlay border preference; resolves true only when applied, false outside Tauri, when not found, or on error. */
export function createOverlayBorderClient(
	deps: OverlayBorderDeps
): (disabled: boolean) => Promise<boolean> {
	return async (disabled) => {
		if (!deps.isTauri()) return false;
		try {
			return (await deps.invoke('set_overlay_no_border', { enabled: disabled })) === true;
		} catch (error) {
			console.warn('[overlay-border] set_overlay_no_border failed', error);
			return false;
		}
	};
}

export interface OverlayBorderApplierDeps {
	isTauri: () => boolean;
	readDisabled: () => boolean;
	apply: (disabled: boolean) => Promise<boolean>;
	retryMs: number;
	setTimer?: (callback: () => void, delayMs: number) => unknown;
	clearTimer?: (handle: unknown) => void;
}

export interface OverlayBorderApplier {
	start(): void;
	reapply(): void;
	dispose(): void;
}

/** Orders mount/retry/focus attempts within this webview and ignores superseded results; Hyprland effects are serialized process-wide natively across webviews. */
export function createOverlayBorderApplier(deps: OverlayBorderApplierDeps): OverlayBorderApplier {
	const schedule = deps.setTimer ?? ((callback: () => void, delayMs: number) => setTimeout(callback, delayMs));
	const cancel = deps.clearTimer ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
	let disposed = false;
	let retryTimer: unknown;
	let generation = 0;

	const clearRetry = () => {
		if (retryTimer !== undefined) {
			cancel(retryTimer);
			retryTimer = undefined;
		}
	};

	const apply = async (retry: boolean) => {
		if (disposed) return;
		const token = ++generation;
		clearRetry();
		const disabled = deps.readDisabled();
		const applied = await deps.apply(disabled);
		if (disposed || token !== generation) return;
		if (!applied && retry && deps.isTauri()) {
			retryTimer = schedule(() => {
				retryTimer = undefined;
				void apply(false);
			}, deps.retryMs);
		}
	};

	return {
		start() {
			void apply(true);
		},
		reapply() {
			void apply(false);
		},
		dispose() {
			disposed = true;
			generation++;
			clearRetry();
		}
	};
}

function hasTauriGlobals(): boolean {
	return (
		typeof window !== 'undefined' &&
		('__TAURI_INTERNALS__' in window || '__TAURI__' in window)
	);
}

let defaultClient: ((disabled: boolean) => Promise<boolean>) | undefined;

export function setOverlayNoBorder(disabled: boolean): Promise<boolean> {
	defaultClient ??= createOverlayBorderClient({
		isTauri: hasTauriGlobals,
		invoke: (command, args) => invoke(command, args)
	});
	return defaultClient(disabled);
}
