import { syncStoredWakeBargeIn } from './wake-barge-in.ts';

export interface ConversationFlags {
	speaking: boolean;
	confirmationPending: boolean;
	playbackGeneration?: number;
	playbackInstance?: string;
}

interface ConversationTransport {
	enabled: boolean;
	listen: (receive: (payload: unknown) => void) => Promise<() => void>;
	listenWakeStop?: (receive: (payload: unknown) => void) => Promise<() => void>;
	acknowledgeWakeStop?: (token: string) => Promise<void>;
	stopPlayback?: () => void;
	currentFlags?: () => ConversationFlags;
	report: (flags: ConversationFlags) => Promise<void>;
	canSubmit: () => boolean;
	submit: (text: string) => void | Promise<void>;
}

/** Bounded wait for the host to accept a wake-stop ack (host deadline is 5 s). */
export const WAKE_STOP_ACK_TIMEOUT_MS = 2000;
const MAX_WAKE_STOP_TOKENS = 32;
const MAX_PLAYBACK_INSTANCE_BYTES = 128;

interface WakeStopNotice {
	token: string;
	playbackGeneration: number;
	playbackInstance: string;
}

function isIntent(value: unknown): value is { id: string; text: string } {
	if (!value || typeof value !== 'object') return false;
	const { id, text, modId, lease, confidence } = value as Record<string, unknown>;
	return typeof id === 'string' && id.length > 0 && typeof text === 'string'
		&& typeof modId === 'string' && modId.length > 0
		&& typeof lease === 'number' && Number.isInteger(lease) && lease > 0
		&& typeof confidence === 'number' && confidence >= 0 && confidence <= 1;
}

function parseWakeStopNotice(value: unknown): WakeStopNotice | null {
	if (!value || typeof value !== 'object') return null;
	const { token, playbackGeneration, playbackInstance } = value as Record<string, unknown>;
	if (typeof token !== 'string' || token.length === 0 || token.length > 256) return null;
	if (
		typeof playbackGeneration !== 'number' ||
		!Number.isSafeInteger(playbackGeneration) ||
		playbackGeneration <= 0
	) {
		return null;
	}
	if (
		typeof playbackInstance !== 'string' ||
		playbackInstance.length === 0 ||
		playbackInstance.length > MAX_PLAYBACK_INSTANCE_BYTES ||
		!/^[\x21-\x7e]+$/.test(playbackInstance)
	) {
		return null;
	}
	return { token, playbackGeneration, playbackInstance };
}

const RETRY_DELAYS_MS = [50, 100, 200, 400, 800];

function sameFlags(previous: ConversationFlags | undefined, next: ConversationFlags) {
	return previous?.speaking === next.speaking && previous.confirmationPending === next.confirmationPending
		&& previous.playbackGeneration === next.playbackGeneration
		&& previous.playbackInstance === next.playbackInstance;
}

interface IntentTransport {
	enabled: boolean;
	listen: ConversationTransport['listen'];
	canSubmit: () => boolean;
	submit: ConversationTransport['submit'];
}

export function connectModIntentListener({ enabled, listen, canSubmit, submit }: IntentTransport) {
	if (!enabled) return { dispose: () => {} };

	const seen = new Set<string>();
	let disposed = false;
	let unlisten: (() => void) | undefined;
	void listen((payload) => {
		if (disposed || !isIntent(payload) || seen.has(payload.id)) return;
		seen.add(payload.id);
		// Do not replay accepted events after a local guard has cleared.
		if (canSubmit()) void submit(payload.text);
	}).then((stop) => {
		if (disposed) stop();
		else unlisten = stop;
	}).catch(() => {});

	return {
		dispose() {
			if (disposed) return;
			disposed = true;
			unlisten?.();
		}
	};
}

export function connectModConversation({
	enabled,
	listen,
	report,
	canSubmit,
	submit,
	listenWakeStop,
	acknowledgeWakeStop,
	stopPlayback,
	currentFlags
}: ConversationTransport) {
	if (!enabled) return { update: (_flags: ConversationFlags) => {}, dispose: () => {} };

	const listener = connectModIntentListener({ enabled, listen, canSubmit, submit });
	let disposed = false;
	let mayBeBusy = false;
	let inFlight: Promise<void> | undefined;

	let desired: ConversationFlags | undefined;
	let acknowledged: ConversationFlags | undefined;
	let reporting = false;
	let retryIndex = 0;
	let retryTimer: ReturnType<typeof setTimeout> | undefined;
	let exhausted = false;

	let unlistenWake: (() => void) | undefined;
	const handledTokens = new Set<string>();

	interface PendingStop {
		token: string;
		playbackGeneration: number;
		playbackInstance: string;
		settled: boolean;
		timer?: ReturnType<typeof setTimeout>;
	}
	let pendingStop: PendingStop | null = null;
	let wakeStopContext: { playbackGeneration: number; playbackInstance: string } | null = null;
	let pendingInvalidation: ConversationFlags | null = null;

	function cancelRetry() {
		if (retryTimer === undefined) return;
		clearTimeout(retryTimer);
		retryTimer = undefined;
	}

	function heldIdle(flags: ConversationFlags | undefined) {
		if (!pendingStop || !flags) return false;
		if (flags.speaking || flags.confirmationPending) return false;
		if (flags.playbackGeneration !== undefined || flags.playbackInstance !== undefined) {
			return (
				flags.playbackGeneration === pendingStop.playbackGeneration &&
				flags.playbackInstance === pendingStop.playbackInstance
			);
		}
		return true;
	}

	function matchesWakeStopIdentity(
		flags: ConversationFlags,
		context: { playbackGeneration: number; playbackInstance: string }
	) {
		return (
			(flags.playbackGeneration === undefined ||
				flags.playbackGeneration === context.playbackGeneration) &&
			(flags.playbackInstance === undefined ||
				flags.playbackInstance === context.playbackInstance)
		);
	}

	function invalidatesWakeStop(
		flags: ConversationFlags,
		context: { playbackGeneration: number; playbackInstance: string }
	) {
		return flags.confirmationPending || !matchesWakeStopIdentity(flags, context);
	}

	function settlePendingStop(pending: PendingStop) {
		if (pending.settled) return;
		pending.settled = true;
		if (pending.timer !== undefined) {
			clearTimeout(pending.timer);
			pending.timer = undefined;
		}
		if (pendingStop === pending) pendingStop = null;
		if (!disposed) scheduleReport();
	}

	function rememberToken(token: string) {
		handledTokens.add(token);
		if (handledTokens.size > MAX_WAKE_STOP_TOKENS) {
			const oldest = handledTokens.values().next().value;
			if (oldest !== undefined) handledTokens.delete(oldest);
		}
	}

	function scheduleReport() {
		if (
			disposed ||
			reporting ||
			retryTimer !== undefined ||
			exhausted ||
			!desired ||
			sameFlags(acknowledged, desired) ||
			(!pendingInvalidation && heldIdle(desired))
		) {
			return;
		}
		reporting = true;
		queueMicrotask(() => void flush());
	}

	async function flush() {
		let flags = desired;
		let forced = false;
		try {
			if (disposed || !flags) return;
			if (
				pendingInvalidation &&
				wakeStopContext &&
				!invalidatesWakeStop(flags, wakeStopContext)
			) {
				flags = pendingInvalidation;
				forced = true;
			}
			if (
				!flags ||
				sameFlags(acknowledged, flags) ||
				heldIdle(flags)
			) {
				return;
			}
			if (flags.speaking || flags.confirmationPending) mayBeBusy = true;
			const pending = report(flags);
			inFlight = pending.then(() => undefined, () => undefined);
			await pending;
			acknowledged = flags;
			retryIndex = 0;
			if (!flags.speaking && !flags.confirmationPending) mayBeBusy = false;
			if (
				wakeStopContext &&
				(flags.confirmationPending ||
					!flags.speaking ||
					!matchesWakeStopIdentity(flags, wakeStopContext))
			) {
				wakeStopContext = null;
				pendingInvalidation = null;
			}
		} catch {
			// The host might have applied the request before the reply failed.
			acknowledged = undefined;
			if (disposed) return;
			if (forced) {
				if (!wakeStopContext) pendingInvalidation = null;
				if (
					desired !== flags &&
					(!wakeStopContext ||
						(desired && invalidatesWakeStop(desired, wakeStopContext)))
				) {
					return;
				}
			} else if (desired !== flags) {
				return;
			}
			const delay = RETRY_DELAYS_MS[retryIndex++];
			if (delay === undefined) {
				exhausted = true;
				return;
			}
			retryTimer = setTimeout(() => {
				retryTimer = undefined;
				scheduleReport();
			}, delay);
		} finally {
			inFlight = undefined;
			reporting = false;
			scheduleReport();
		}
	}

	function handleWakeStop(payload: unknown) {
		if (disposed || pendingStop) return;
		if (!stopPlayback || !acknowledgeWakeStop) return;
		const notice = parseWakeStopNotice(payload);
		if (!notice || handledTokens.has(notice.token)) return;

		const current = currentFlags?.() ?? desired;
		if (!current || !current.speaking || current.confirmationPending) return;
		if (
			current.playbackGeneration !== notice.playbackGeneration ||
			current.playbackInstance !== notice.playbackInstance
		) {
			return;
		}

		rememberToken(notice.token);
		wakeStopContext = {
			playbackGeneration: notice.playbackGeneration,
			playbackInstance: notice.playbackInstance
		};
		pendingInvalidation = null;
		const pending: PendingStop = {
			token: notice.token,
			playbackGeneration: notice.playbackGeneration,
			playbackInstance: notice.playbackInstance,
			settled: false
		};
		pendingStop = pending;

		// Hold outgoing idle reports before the real TTS queue/stream and turn stop.
		try {
			stopPlayback();
		} catch {
			wakeStopContext = null;
			pendingInvalidation = null;
			settlePendingStop(pending);
			return;
		}

		let ack: Promise<void>;
		try {
			ack = Promise.resolve(acknowledgeWakeStop(notice.token));
		} catch (error) {
			ack = Promise.reject(error);
		}
		if (!pending.settled) {
			pending.timer = setTimeout(() => settlePendingStop(pending), WAKE_STOP_ACK_TIMEOUT_MS);
		}
		ack.then(
			() => settlePendingStop(pending),
			() => settlePendingStop(pending)
		);
	}

	if (listenWakeStop) {
		void listenWakeStop((payload) => handleWakeStop(payload))
			.then((stop) => {
				if (disposed) stop();
				else unlistenWake = stop;
			})
			.catch(() => {});
	}

	function cleanupFlags(): ConversationFlags {
		const last = desired ?? acknowledged;
		const clear: ConversationFlags = { speaking: false, confirmationPending: false };
		if (
			last &&
			last.playbackGeneration !== undefined &&
			last.playbackInstance !== undefined
		) {
			clear.playbackGeneration = last.playbackGeneration;
			clear.playbackInstance = last.playbackInstance;
		}
		return clear;
	}

	function cleanupReenablesWakeStop(flags: ConversationFlags) {
		return (
			pendingInvalidation !== null &&
			wakeStopContext !== null &&
			!flags.speaking &&
			!flags.confirmationPending &&
			matchesWakeStopIdentity(flags, wakeStopContext)
		);
	}

	return {
		update(flags: ConversationFlags) {
			if (disposed) return;
			if (wakeStopContext && flags.confirmationPending && !pendingInvalidation) {
				pendingInvalidation = { ...flags };
			}
			if (pendingStop && !heldIdle(flags)) {
				settlePendingStop(pendingStop);
			}
			if (flags.speaking || flags.confirmationPending) mayBeBusy = true;
			if (exhausted || !sameFlags(desired, flags)) {
				desired = { ...flags };
				retryIndex = 0;
				exhausted = false;
				cancelRetry();
			}
			scheduleReport();
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			cancelRetry();
			listener.dispose();
			unlistenWake?.();
			if (pendingStop) {
				const pending = pendingStop;
				pending.settled = true;
				if (pending.timer !== undefined) clearTimeout(pending.timer);
				pendingStop = null;
			}
			if (!mayBeBusy) return;
			const clear = () => {
				const flags = cleanupFlags();
				// Never publish old matching idle before a confirmation
				// invalidation was acknowledged; the host could otherwise
				// keep an old wake-stop ack or handoff alive.
				if (cleanupReenablesWakeStop(flags)) return;
				void (async () => {
					try {
						await report(flags);
					} catch {
						// Best-effort cleanup: no retry or stale timer after disposal.
					}
				})();
			};
			if (inFlight) void inFlight.then(clear);
			else clear();
		}
	};
}

async function listenDesktopModIntents(receive: (payload: unknown) => void) {
	const [{ listen }, { getCurrentWindow }] = await Promise.all([
		import('@tauri-apps/api/event'),
		import('@tauri-apps/api/window')
	]);
	const { label } = getCurrentWindow();
	return listen<unknown>('mod-host-intent', ({ payload }) => receive(payload), {
		target: { kind: 'WebviewWindow', label }
	});
}

async function listenDesktopWakeStops(receive: (payload: unknown) => void) {
	const [{ listen }, { getCurrentWindow }] = await Promise.all([
		import('@tauri-apps/api/event'),
		import('@tauri-apps/api/window')
	]);
	const { label } = getCurrentWindow();
	return listen<unknown>('mod-host-wake-stop', ({ payload }) => receive(payload), {
		target: { kind: 'WebviewWindow', label }
	});
}

export function connectDesktopModConversation(
	enabled: boolean,
	canSubmit: () => boolean,
	submit: ConversationTransport['submit'],
	options: { stopPlayback?: () => void; currentFlags?: () => ConversationFlags } = {}
) {
	if (enabled) void syncStoredWakeBargeIn(true);
	let resolveIntentRegistered: (() => void) | undefined;
	const intentRegistered = new Promise<void>((resolve) => {
		resolveIntentRegistered = resolve;
	});
	return connectModConversation({
		enabled,
		canSubmit,
		submit,
		currentFlags: options.currentFlags,
		stopPlayback: options.stopPlayback,
		listen: async (receive) => {
			try {
				return await listenDesktopModIntents(receive);
			} finally {
				resolveIntentRegistered?.();
			}
		},
		...(options.stopPlayback
			? {
					listenWakeStop: async (receive: (payload: unknown) => void) => {
						await intentRegistered;
						return listenDesktopWakeStops(receive);
					}
				}
			: {}),
		async acknowledgeWakeStop(token) {
			const { invoke } = await import('@tauri-apps/api/core');
			await invoke('mod_host_wake_stop_ack', { token });
		},
		async report(flags) {
			const { invoke } = await import('@tauri-apps/api/core');
			await invoke('mod_host_conversation_state', { ...flags });
		}
	});
}
