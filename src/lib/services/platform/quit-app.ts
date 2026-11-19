/**
 * Quit helpers for the desktop shell (INC-EXIT-001). Pure and dependency-injected so they can
 * be unit-tested without Tauri or the stores.
 */
export interface QuitDeps {
	/** Persist any pending local state (best effort). */
	flush: () => Promise<void>;
	/** Invoke a Rust command by name. */
	invoke: (command: string) => Promise<unknown>;
}

/**
 * Flushes pending state, then asks the shell to end the app. A failing flush never blocks
 * quitting; returns false (without throwing) when the quit command itself fails.
 */
export async function quitApp(deps: QuitDeps): Promise<boolean> {
	try {
		await deps.flush();
	} catch (e) {
		console.warn('Could not flush state before quitting:', e);
	}
	try {
		await deps.invoke('quit_app');
		return true;
	} catch (e) {
		console.error('Failed to quit the app:', e);
		return false;
	}
}

type TimerId = ReturnType<typeof setTimeout>;

/**
 * Two-step confirmation: the first request arms the gate for `timeoutMs`; a second request
 * while armed confirms. Used so a stray click on the small floating avatar cannot quit the app.
 */
export function createTwoStepConfirm(
	onConfirm: () => void,
	onArmedChange: (armed: boolean) => void,
	timeoutMs = 3000,
	setTimer: (fn: () => void, ms: number) => TimerId = setTimeout,
	clearTimer: (id: TimerId) => void = clearTimeout
) {
	let armed = false;
	let timer: TimerId | undefined;

	function set(next: boolean) {
		if (armed === next) return;
		armed = next;
		onArmedChange(armed);
	}
	function cancel() {
		if (timer !== undefined) clearTimer(timer);
		timer = undefined;
		set(false);
	}
	function request() {
		if (!armed) {
			set(true);
			timer = setTimer(() => {
				timer = undefined;
				set(false);
			}, timeoutMs);
			return;
		}
		cancel();
		onConfirm();
	}
	return { request, cancel, armed: () => armed };
}
