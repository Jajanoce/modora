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

	let pending: ConversationFlags | undefined;
	let sent: ConversationFlags | undefined;
	let reporting = false;
	async function flush() {
		while (!disposed && pending) {
			const flags = pending;
			pending = undefined;
			if (sent?.speaking === flags.speaking && sent.confirmationPending === flags.confirmationPending) continue;
			sent = flags;
			try { await report(flags); } catch { /* Desktop IPC is optional. */ }
		}
		reporting = false;
	}

	return {
		update(flags: ConversationFlags) {
			if (disposed) return;
			pending = { ...flags };
			if (!reporting) {
				reporting = true;
				queueMicrotask(() => void flush());
			}
		},
		dispose() {
			if (disposed) return;
			disposed = true;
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
