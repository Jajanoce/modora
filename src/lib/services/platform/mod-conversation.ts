export interface ConversationFlags {
	speaking: boolean;
	confirmationPending: boolean;
}

interface ConversationTransport {
	enabled: boolean;
	listen: (receive: (payload: unknown) => void) => Promise<() => void>;
	report: (flags: ConversationFlags) => Promise<void>;
	canSubmit: () => boolean;
	submit: (text: string) => void | Promise<void>;
}

function isIntent(value: unknown): value is { id: string; text: string } {
	if (!value || typeof value !== 'object') return false;
	const { id, text, modId, lease, confidence } = value as Record<string, unknown>;
	return typeof id === 'string' && id.length > 0 && typeof text === 'string'
		&& typeof modId === 'string' && modId.length > 0
		&& typeof lease === 'number' && Number.isInteger(lease) && lease > 0
		&& typeof confidence === 'number' && confidence >= 0 && confidence <= 1;
}

const RETRY_DELAYS_MS = [50, 100, 200, 400, 800];

function sameFlags(previous: ConversationFlags | undefined, next: ConversationFlags) {
	return previous?.speaking === next.speaking && previous.confirmationPending === next.confirmationPending;
}

export function connectModConversation({ enabled, listen, report, canSubmit, submit }: ConversationTransport) {
	if (!enabled) return { update: (_flags: ConversationFlags) => {}, dispose: () => {} };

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

	let desired: ConversationFlags | undefined;
	let acknowledged: ConversationFlags | undefined;
	let reporting = false;
	let retryIndex = 0;
	let retryTimer: ReturnType<typeof setTimeout> | undefined;
	let exhausted = false;

	function cancelRetry() {
		if (retryTimer === undefined) return;
		clearTimeout(retryTimer);
		retryTimer = undefined;
	}

	function scheduleReport() {
		if (disposed || reporting || retryTimer !== undefined || exhausted || !desired || sameFlags(acknowledged, desired)) return;
		reporting = true;
		queueMicrotask(() => void flush());
	}

	async function flush() {
		const flags = desired;
		try {
			if (disposed || !flags || sameFlags(acknowledged, flags)) return;
			await report(flags);
			acknowledged = flags;
			retryIndex = 0;
		} catch {
			// The host might have applied the request before the reply failed.
			acknowledged = undefined;
			if (disposed || desired !== flags) return;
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
			reporting = false;
			scheduleReport();
		}
	}

	return {
		update(flags: ConversationFlags) {
			if (disposed) return;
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
			unlisten?.();
		}
	};
}

export function connectDesktopModConversation(enabled: boolean, canSubmit: () => boolean, submit: ConversationTransport['submit']) {
	return connectModConversation({
		enabled,
		canSubmit,
		submit,
		async listen(receive) {
			const { listen } = await import('@tauri-apps/api/event');
			return listen<unknown>('mod-host-intent', ({ payload }) => receive(payload));
		},
		async report(flags) {
			const { invoke } = await import('@tauri-apps/api/core');
			await invoke('mod_host_conversation_state', { ...flags });
		}
	});
}
