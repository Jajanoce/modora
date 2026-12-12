import type { ModHostResult } from '../services/mod-host/client.ts';
import type { BubbleProjection } from '../services/mod-host/types.ts';
import { acceptRevision } from './mod-host-logic.ts';

/** Event published by the Rust host after every committed revision. */
export const MOD_HOST_REVISION_EVENT = 'mod-host-revision';

type Unsubscribe = () => void;

/** The only client surface the projection may use (ADR-001: projected read only). */
export interface ModHostProjectionClient {
	projection: () => Promise<ModHostResult<BubbleProjection>>;
}

export interface ModHostProjectionDeps {
	client: ModHostProjectionClient;
	/** Subscribes to MOD_HOST_REVISION_EVENT; resolves to an unsubscribe function. */
	listen: (onRevision: (revision: number) => void) => Promise<Unsubscribe>;
	/** Window-focus fallback for a lost event; returns an unsubscribe function. */
	onFocus: (refresh: () => void) => Unsubscribe;
	publish: (projection: BubbleProjection | null) => void;
}

export interface ModHostProjectionController {
	/** Idempotent; registers the listener, the focus fallback and the startup read. */
	start: () => void;
	/** Terminal: unsubscribes everything and discards all later work. */
	stop: () => void;
}

export function createModHostProjection(deps: ModHostProjectionDeps): ModHostProjectionController {
	let started = false;
	let closed = false;
	let accepted = -1; // highest committed revision accepted from the host
	let announced = -1; // highest revision announced by an invalidation event
	let held: BubbleProjection | null = null; // what the consumer holds; null is fail-open
	let running = false;
	let queued = false;
	let focusUnsubscribe: Unsubscribe | undefined;
	let eventUnsubscribe: Unsubscribe | undefined;

	function setHeld(projection: BubbleProjection | null): void {
		held = projection;
		deps.publish(projection);
	}

	/**
	 * Fail-open (plan §2): when a read cannot confirm the policy at or above every
	 * announced revision, expose null so shouldSuppress() stays false and the
	 * native bubble renders. A projection already held at or above every announced
	 * revision cannot be disproven by a failed read, so it is kept.
	 */
	function failOpen(): void {
		if (held === null || held.revision >= announced) return;
		setHeld(null);
	}

	function settle(value: BubbleProjection): void {
		accepted = value.revision;
		// A revision identifies one committed state, so an equal one changes nothing.
		if (held !== null && held.revision === value.revision) return;
		setHeld(value);
	}

	async function read(): Promise<void> {
		try {
			const result = await deps.client.projection();
			if (closed) return;
			if (result.status !== 'ok') {
				failOpen();
				return;
			}
			if (!acceptRevision(Math.max(accepted, announced), result.value.revision)) {
				failOpen();
				return;
			}
			settle(result.value);
		} catch {
			// A synchronous throw and a rejected read are the same transient failure.
			if (!closed) failOpen();
		}
	}

	/** One read at a time; requests during a read collapse into one follow-up read. */
	function refresh(): void {
		if (closed) return;
		if (running) {
			queued = true;
			return;
		}
		running = true;
		void read().finally(() => {
			running = false;
			if (closed || !queued) return;
			queued = false;
			refresh();
		});
	}

	function invalidate(revision: number): void {
		// Only a strictly greater committed revision can change the policy.
		if (closed || !acceptRevision(Math.max(accepted, announced) + 1, revision)) return;
		announced = revision;
		refresh();
	}

	async function subscribe(): Promise<void> {
		try {
			const unsubscribe = await deps.listen(invalidate);
			if (closed) {
				unsubscribe();
				return;
			}
			eventUnsubscribe = unsubscribe;
			// A commit can land between the startup read and registration, so re-read.
			refresh();
		} catch {
			// Events stay best-effort; startup and focus reads still work.
		}
	}

	return {
		start() {
			if (started || closed) return;
			started = true;
			focusUnsubscribe = deps.onFocus(refresh);
			void subscribe();
			refresh();
		},
		stop() {
			if (closed) return;
			closed = true;
			queued = false;
			focusUnsubscribe?.();
			focusUnsubscribe = undefined;
			eventUnsubscribe?.();
			eventUnsubscribe = undefined;
		}
	};
}
