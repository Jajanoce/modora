import type { MicState, ProcessState, ProcessView } from './types.ts';

const states: readonly ProcessState[] = ['stopped', 'starting', 'running', 'stopping', 'crashed', 'disabled'];
const mics: readonly MicState[] = ['idle', 'listening', 'capturing', 'tts-suspended', 'paused', 'stopped'];
const labels: Record<ProcessState, string> = {
	stopped: 'Stopped', starting: 'Starting', running: 'Running', stopping: 'Stopping', crashed: 'Crashed', disabled: 'Disabled',
};
const count = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 0;

export function isProcessView(value: unknown): value is ProcessView {
	if (typeof value !== 'object' || value === null) return false;
	const view = value as Record<string, unknown>;
	return states.includes(view.state as ProcessState)
		&& mics.includes(view.mic as MicState)
		&& count(view.generation) && count(view.sequence) && count(view.failures)
		&& (view.lastError === null || typeof view.lastError === 'string');
}

const micLabels: Record<MicState, string> = {
	idle: 'Idle', listening: 'Listening', capturing: 'Capturing', 'tts-suspended': 'Suspended during speech', paused: 'Paused', stopped: 'Off',
};

export const micLabel = (mic: MicState) => micLabels[mic];

/** Pausing is a microphone property, so "Paused" is composed from a running process. */
export function processLabel(view: ProcessView) {
	return view.state === 'running' && view.mic === 'paused' ? 'Paused' : labels[view.state];
}

/** The closed lastError codes of PROCESS-MOD-SEAM-V0 Addendum C.10, never free text. */
const errorKeys = {
	E_UNSUPPORTED: 'mod_host_process_error_unsupported',
	E_PLATFORM: 'mod_host_process_error_platform',
	E_ENTRY: 'mod_host_process_error_entry',
	E_DIGEST: 'mod_host_process_error_digest',
	E_TIMEOUT: 'mod_host_process_error_timeout',
	E_WORKER_CLOSED: 'mod_host_process_error_worker_closed',
	E_WORKER_BACKPRESSURE: 'mod_host_process_error_worker_backpressure',
	E_WORKER_CLEANUP: 'mod_host_process_error_worker_cleanup',
	E_STORAGE: 'mod_host_process_error_storage',
	E_INTERNAL: 'mod_host_process_error_internal',
	E_PROTOCOL: 'mod_host_process_error_protocol',
	E_CAPABILITY: 'mod_host_process_error_capability',
	E_SAFE_MODE: 'mod_host_process_error_safe_mode',
	E_DISABLED: 'mod_host_process_error_disabled',
	E_BUSY: 'mod_host_process_error_busy',
	E_AUDIO_DEVICE: 'mod_host_process_error_audio_device',
	E_MODEL: 'mod_host_process_error_model',
	E_WORKER_CRASH: 'mod_host_process_error_worker_crash',
	E_WORKER_PROTOCOL: 'mod_host_process_error_worker_protocol',
	E_WORKER_HANDSHAKE: 'mod_host_process_error_worker_handshake',
	E_WORKER_CONFIG: 'mod_host_process_error_worker_config',
	E_WORKER_EXIT: 'mod_host_process_error_worker_exit',
} as const;

export type ProcessErrorCode = keyof typeof errorKeys;
export type ProcessErrorMessageKey = (typeof errorKeys)[ProcessErrorCode] | 'mod_host_process_error_unknown';

export const PROCESS_ERROR_UNKNOWN_KEY = 'mod_host_process_error_unknown';
export const processErrorCodes = Object.keys(errorKeys) as readonly ProcessErrorCode[];

/**
 * Maps a closed host lastError code to its message key. An unknown or empty string gets the generic
 * key and is never interpreted or echoed; null keeps meaning that there is no error.
 */
export function processErrorMessageKey(lastError: string | null): ProcessErrorMessageKey | null {
	if (lastError === null) return null;
	return Object.hasOwn(errorKeys, lastError) ? errorKeys[lastError as ProcessErrorCode] : PROCESS_ERROR_UNKNOWN_KEY;
}

export function processActions(view: ProcessView) {
	const running = view.state === 'running';
	return {
		start: view.state === 'stopped' || view.state === 'disabled',
		stop: view.state === 'starting' || view.state === 'crashed' || running,
		pause: running && view.mic !== 'paused',
		resume: running && view.mic === 'paused',
	};
}

/** Keeps the view with the higher per-mod sequence; a stale or repeated view returns the same object. */
export function mergeProcessView(known: Record<string, ProcessView>, id: string, incoming: ProcessView) {
	const current = Object.hasOwn(known, id) ? known[id] : undefined;
	return current && incoming.sequence <= current.sequence ? known : { ...known, [id]: incoming };
}
