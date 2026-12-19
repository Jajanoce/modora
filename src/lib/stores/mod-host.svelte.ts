import { createModHostClient } from '../services/mod-host/client.ts';
import type { BubbleProjection } from '../services/mod-host/types.ts';
import { isTauri } from '../services/platform/platform.ts';
import { parseRevisionPayload } from './mod-host-logic.ts';
import { createModHostProjection, MOD_HOST_REVISION_EVENT } from './mod-host-projection.ts';

/**
 * Per-window projection store (app and overlay each hold their own). It only reads
 * the projection; no snapshot or admin call is reachable from here (ADR-001).
 */
function createModHostStore() {
	// Raw state: the projection is replaced wholesale and never mutated in place.
	let projection = $state.raw<BubbleProjection | null>(null);
	let stop: (() => void) | null = null;

	return {
		/** Null while unavailable (web build, error, safe mode); suppression fails open. */
		get projection() {
			return projection;
		},
		/** Mount-time wiring; returns a stop function and is safe to call twice. */
		start(): () => void {
			if (stop) return stop;
			const controller = createModHostProjection({
				client: createModHostClient(),
				async listen(onRevision) {
					if (!isTauri()) return () => {};
					const { listen } = await import('@tauri-apps/api/event');
					return listen<{ revision: number }>(MOD_HOST_REVISION_EVENT, (event) => {
						const revision = parseRevisionPayload(event.payload);
						if (revision !== null) onRevision(revision);
					});
				},
				onFocus(refresh) {
					if (typeof window === 'undefined') return () => {};
					window.addEventListener('focus', refresh);
					return () => window.removeEventListener('focus', refresh);
				},
				publish(value) {
					projection = value;
				}
			});
			controller.start();
			const teardown = () => {
				if (stop !== teardown) return;
				stop = null;
				controller.stop();
				projection = null;
			};
			stop = teardown;
			return teardown;
		}
	};
}

export const modHostStore = createModHostStore();
