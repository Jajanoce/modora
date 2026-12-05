import { isProcessView } from './process.ts';
import type { ProcessView } from './types.ts';

type Listen = (event: string, listener: (event: { payload: unknown }) => void) => Promise<() => void>;

/** Subscribes to host process changes; resolves to a no-op outside Tauri. */
export async function subscribeModHostProcess(onChange: (id: string, process: ProcessView) => void, injectedListen?: Listen) {
	let listen = injectedListen;
	if (!listen) {
		if (typeof window === 'undefined') return () => {};
		const native = await import('@tauri-apps/api/core');
		if (!native.isTauri()) return () => {};
		listen = (await import('@tauri-apps/api/event')).listen as Listen;
	}
	return listen('mod-host-process', ({ payload }) => {
		if (typeof payload !== 'object' || payload === null) return;
		const { id, process } = payload as { id?: unknown; process?: unknown };
		if (typeof id === 'string' && isProcessView(process)) onChange(id, process);
	});
}
