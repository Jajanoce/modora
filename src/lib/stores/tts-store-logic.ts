// NOTE: relative imports use .ts extensions because this file is loaded directly
// by the Node test runner (`node --test --experimental-strip-types`).
import { isLocalTTSProvider } from '../services/providers/local-endpoints.ts';
import type { TTSOptions } from '../services/tts/index.ts';

export interface QueueItem {
	text: string;
	options: TTSOptions;
}

export interface QueueSnapshot {
	isSpeaking: boolean;
	queue: QueueItem[];
	/** Ownership token for the active playback, so stale async completions cannot alter a newer one. */
	playbackId?: number;
}

export interface PlaybackIdentity {
	playbackGeneration: number;
	playbackInstance: string;
}

export interface PlaybackState extends PlaybackIdentity {
	playbackId: number;
}

export interface QueueEngine {
	get snapshot(): QueueSnapshot;
	set snapshot(value: QueueSnapshot);
	play(item: QueueItem): Promise<void>;
	onError?(error: unknown): void;
	onFinished?(): void;
}

/** Stable identity for one mounted/reloaded trusted chat window. */
export function createPlaybackInstance(): string {
	if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
		return crypto.randomUUID();
	}
	if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
		const bytes = new Uint8Array(16);
		crypto.getRandomValues(bytes);
		return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
	}
	return `mount-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function nextPlaybackGeneration(generation: number): number {
	return Number.isSafeInteger(generation) && generation >= 1 ? generation + 1 : 1;
}

function nextPlaybackId(playbackId: number | undefined): number {
	return (
		(Number.isSafeInteger(playbackId) && (playbackId as number) >= 0 ? (playbackId as number) : 0) +
		1
	);
}

export function createPlaybackState(instance: string = createPlaybackInstance()): PlaybackState {
	return { playbackGeneration: 1, playbackInstance: instance, playbackId: 0 };
}

/** Claim a fresh ownership token without changing the reported identity. */
export function reservePlayback(state: PlaybackState): PlaybackState {
	return { ...state, playbackId: nextPlaybackId(state.playbackId) };
}

/** Give a newly starting batch or streaming playback its fresh generation. */
export function startPlayback(state: PlaybackState): PlaybackState {
	return { ...state, playbackGeneration: nextPlaybackGeneration(state.playbackGeneration) };
}

export function isPlaybackCurrent(state: PlaybackState, playbackId: number | undefined): boolean {
	return typeof playbackId === 'number' && playbackId > 0 && state.playbackId === playbackId;
}

/** Cloud providers need an API key; local endpoints (e.g. Kokoro) don't. */
export function canSpeak(options: TTSOptions): boolean {
	if (options.apiKey) return true;
	return isLocalTTSProvider(options.provider);
}

/** Append a new utterance to the queue without starting playback. */
export function enqueue(
	text: string,
	options: TTSOptions,
	snapshot: QueueSnapshot
): QueueSnapshot {
	return { ...snapshot, queue: [...snapshot.queue, { text, options }] };
}

/**
 * Claim the next queue item for playback.
 * Returns `null` when playback is already active or the queue is empty.
 */
export function beginNext(
	snapshot: QueueSnapshot
): { snapshot: QueueSnapshot; item: QueueItem | null } {
	if (snapshot.isSpeaking || snapshot.queue.length === 0) {
		return { snapshot, item: null };
	}
	return {
		snapshot: {
			...snapshot,
			isSpeaking: true,
			queue: snapshot.queue.slice(1),
			playbackId: nextPlaybackId(snapshot.playbackId)
		},
		item: snapshot.queue[0]
	};
}

/** Mark the current utterance as finished so the next one can start. */
export function finishCurrent(snapshot: QueueSnapshot, playbackId?: number): QueueSnapshot {
	if (playbackId !== undefined && snapshot.playbackId !== playbackId) {
		return snapshot;
	}
	return { ...snapshot, isSpeaking: false };
}

/** Stop playback and drop all pending utterances. */
export function clearQueue(snapshot: QueueSnapshot): QueueSnapshot {
	return {
		...snapshot,
		isSpeaking: false,
		queue: [],
		playbackId: nextPlaybackId(snapshot.playbackId)
	};
}

/**
 * Drive the queue until it is empty.
 * The engine's `snapshot` is read and written through getters/setters so the
 * caller can wire it to Svelte runes or plain state.
 */
export async function runQueue(engine: QueueEngine): Promise<void> {
	const claim = beginNext(engine.snapshot);
	if (!claim.item) return;

	const claimId = claim.snapshot.playbackId;
	engine.snapshot = claim.snapshot;

	try {
		await engine.play(claim.item);
	} catch (error) {
		const current = engine.snapshot;
		if (current.playbackId === claimId) {
			engine.onError?.(error);
		}
	} finally {
		const current = engine.snapshot;
		if (current.playbackId === claimId) {
			engine.snapshot = finishCurrent(current, claimId);
			engine.onFinished?.();
			await runQueue(engine);
		} else if (!current.isSpeaking) {
			// Stopped/cleared while this item was in flight: release UI hooks
			// without touching the newer queue or playback ownership.
			engine.onFinished?.();
		}
	}
}
