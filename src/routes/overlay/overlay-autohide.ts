export const OVERLAY_AUTOHIDE_STAGE_1_MS = 160;
export const OVERLAY_AUTOHIDE_STAGE_2_MS = 200;
export type AutoHidePhase = 'idle' | 'leaving' | 'entering';
export type AutoHideStage = 0 | 1 | 2;
export interface AutoHideState { enabled: boolean; focused: boolean; phase: AutoHidePhase; stage: AutoHideStage; }
export interface AutoHideOptions {
	enabled?: boolean; focused?: boolean; reducedMotion?: () => boolean;
	setTimeout?: (callback: () => void, ms: number) => unknown; clearTimeout?: (handle: unknown) => void;
	onChange?: (state: AutoHideState) => void;
}
export interface OverlayAutoHide {
	getState(): AutoHideState; setEnabled(enabled: boolean): void; setFocused(focused: boolean): void; dispose(): void;
}
/** Focus-driven state machine for "Auto-hide controls": leaving/entering stages (160ms + 200ms). */
export function createOverlayAutoHide(options: AutoHideOptions = {}): OverlayAutoHide {
	const schedule = options.setTimeout ?? ((callback: () => void, ms: number) => setTimeout(callback, ms));
	const cancel = options.clearTimeout ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
	const reducedMotion = options.reducedMotion ?? (() => false);
	let state: AutoHideState = { enabled: options.enabled ?? false, focused: options.focused ?? true, phase: 'idle', stage: 0 };
	let timer: unknown, disposed = false;
	const emit = () => options.onChange?.({ ...state });
	const clearTimer = () => { if (timer !== undefined) { cancel(timer); timer = undefined; } };
	const settle = () => { clearTimer(); state = { ...state, phase: 'idle', stage: 0 }; };
	const startTransition = (phase: 'leaving' | 'entering') => {
		clearTimer();
		state = { ...state, phase, stage: 1 };
		emit();
		timer = schedule(() => {
			timer = undefined;
			if (disposed) return;
			state = { ...state, phase, stage: 2 };
			emit();
			timer = schedule(() => {
				timer = undefined;
				if (disposed) return;
				state = { ...state, phase: 'idle', stage: 0 };
				emit();
			}, OVERLAY_AUTOHIDE_STAGE_2_MS);
		}, OVERLAY_AUTOHIDE_STAGE_1_MS);
	};
	return {
		getState: () => ({ ...state }),
		setEnabled(enabled) {
			if (disposed || state.enabled === enabled) return;
			state = { ...state, enabled };
			settle();
			emit();
		},
		setFocused(focused) {
			if (disposed || state.focused === focused) return;
			state = { ...state, focused };
			if (!state.enabled || reducedMotion()) { settle(); emit(); return; }
			startTransition(focused ? 'entering' : 'leaving');
		},
		dispose() { disposed = true; clearTimer(); }
	};
}
