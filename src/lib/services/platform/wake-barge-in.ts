import { STORAGE_INVENTORY } from '../../db/storage-inventory.ts';

export const WAKE_BARGE_IN_COMMAND = 'mod_host_set_wake_barge_in';
export const WAKE_BARGE_IN_MOD_ID = 'utsuwa.wake';
export const WAKE_BARGE_IN_STORAGE_KEY = STORAGE_INVENTORY.localStorage.wakeBargeIn;

export interface WakeBargeInStorage {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
}

export type WakeBargeInInvoke = (command: string, args: Record<string, unknown>) => Promise<unknown>;

/** Validated opt-in: only the exact persisted true enables the experimental path. */
export function parseWakeBargeIn(raw: string | null | undefined): boolean {
	return raw === 'true';
}

interface TauriWindowInternals {
	__TAURI_INTERNALS__?: {
		metadata?: { currentWindow?: { label?: unknown } };
	};
}

function defaultStorage(): WakeBargeInStorage | null {
	try {
		return typeof window === 'undefined' ? null : (window.localStorage ?? null);
	} catch {
		return null;
	}
}

/** Only the authoritative main window may update the host gate; other windows never write. */
function isMainWindow(): boolean {
	if (typeof window === 'undefined') return true;
	try {
		const currentWindow = (window as unknown as TauriWindowInternals).__TAURI_INTERNALS__?.metadata
			?.currentWindow;
		return currentWindow === undefined || currentWindow.label === 'main';
	} catch {
		return false;
	}
}

export function readStoredWakeBargeIn(
	storage: WakeBargeInStorage | null = defaultStorage()
): boolean {
	try {
		return storage ? parseWakeBargeIn(storage.getItem(WAKE_BARGE_IN_STORAGE_KEY)) : false;
	} catch {
		return false;
	}
}

export function persistWakeBargeIn(
	next: boolean,
	storage: WakeBargeInStorage | null = defaultStorage()
): boolean {
	const enabled = next === true;
	try {
		if (!storage) return false;
		if (enabled) storage.setItem(WAKE_BARGE_IN_STORAGE_KEY, 'true');
		else storage.removeItem(WAKE_BARGE_IN_STORAGE_KEY);
		return enabled;
	} catch {
		return readStoredWakeBargeIn(storage);
	}
}

async function desktopInvoke(): Promise<WakeBargeInInvoke> {
	const { invoke } = await import('@tauri-apps/api/core');
	return invoke as WakeBargeInInvoke;
}

let pendingPush: Promise<void> = Promise.resolve();
let pendingPreference: Promise<void> = Promise.resolve();

/**
 * Pushes the opt-in from trusted desktop frontend paths; web stays a no-op.
 * Pushes are serialized so a later toggle cannot be overtaken by an earlier startup sync.
 */
export function pushWakeBargeIn(
	enabled: boolean,
	desktop: boolean,
	invoke?: WakeBargeInInvoke
): Promise<boolean> {
	if (desktop !== true || !isMainWindow()) return Promise.resolve(false);
	const run = async () => {
		if (!isMainWindow()) return false;
		try {
			const call = invoke ?? (await desktopInvoke());
			await call(WAKE_BARGE_IN_COMMAND, { enabled: enabled === true });
			return true;
		} catch (error) {
			console.error('Failed to update wake-word barge-in:', error);
			return false;
		}
	};
	const result = pendingPush.then(run, run);
	pendingPush = result.then(
		() => undefined,
		() => undefined
	);
	return result;
}

/** Startup sync for desktop connection paths; reads the persisted value when its turn runs. */
export function syncStoredWakeBargeIn(
	desktop: boolean,
	storage: WakeBargeInStorage | null = defaultStorage(),
	invoke?: WakeBargeInInvoke
): Promise<boolean> {
	if (desktop !== true) return Promise.resolve(false);
	const run = () => pushWakeBargeIn(readStoredWakeBargeIn(storage), true, invoke);
	const result = pendingPreference.then(run, run);
	pendingPreference = result.then(() => undefined, () => undefined);
	return result;
}

async function applyWakeBargeIn(
	desired: boolean,
	desktop: boolean,
	storage: WakeBargeInStorage | null,
	invoke: WakeBargeInInvoke | undefined,
	previous: boolean,
	onWarning?: (kind: 'enable' | 'remove') => void
): Promise<boolean> {
	if (desktop !== true) {
		const stored = persistWakeBargeIn(desired, storage);
		if (desired ? !stored : stored) onWarning?.(desired ? 'enable' : 'remove');
		return stored;
	}
	if (!desired) {
		if (!(await pushWakeBargeIn(false, true, invoke))) return previous;
		const stored = persistWakeBargeIn(false, storage);
		if (stored) onWarning?.('remove');
		return stored;
	}
	if (!persistWakeBargeIn(true, storage)) {
		onWarning?.('enable');
		return false;
	}
	if (await pushWakeBargeIn(true, true, invoke)) return true;
	if (persistWakeBargeIn(previous, storage) !== previous) onWarning?.('remove');
	return previous;
}

/**
 * Persists the toggle and pushes it to the desktop host; returns the confirmed stored value.
 * Failed saves keep the host off and warn; a rejected desktop change restores the previous state.
 */
export function setWakeBargeIn(
	next: boolean,
	desktop: boolean,
	storage: WakeBargeInStorage | null = defaultStorage(),
	invoke?: WakeBargeInInvoke,
	previous?: boolean,
	onWarning?: (kind: 'enable' | 'remove') => void
): Promise<boolean> {
	const run = () => {
		const base = previous ?? readStoredWakeBargeIn(storage);
		return applyWakeBargeIn(next === true, desktop, storage, invoke, base, onWarning);
	};
	const result = pendingPreference.then(run, run);
	pendingPreference = result.then(() => undefined, () => undefined);
	return result;
}
