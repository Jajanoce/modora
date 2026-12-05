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
