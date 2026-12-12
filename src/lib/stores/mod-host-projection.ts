import type { ModHostResult } from '../services/mod-host/client.ts';
import type { BubbleProjection } from '../services/mod-host/types.ts';
import { acceptRevision } from './mod-host-logic.ts';

/** Event published by the Rust host after every committed revision. */
export const MOD_HOST_REVISION_EVENT = 'mod-host-revision';

/** A projection read has to answer on its own; a stalled IPC call is abandoned. */
const DEFAULT_READ_TIMEOUT_MS = 5_000;

type Unsubscribe = () => void;

/**
 * Timer facility for the per-read deadline. The handle is opaque and is only
 * passed back to `clear`; the default uses `setTimeout`/`clearTimeout`.
 */
export interface ModHostProjectionTimers {
	set: (onTimeout: () => void, ms: number) => unknown;
	clear: (handle: unknown) => void;
}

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
	/** Bound on one read in milliseconds; a stalled read is abandoned (default 5000). */
	timeoutMs?: number;
	/** Timer facility for the read deadline (default `setTimeout`/`clearTimeout`). */
	timers?: ModHostProjectionTimers;
}

export interface ModHostProjectionController {
	/** Idempotent; registers the listener, the focus fallback and the startup read. */
	start: () => void;
	/** Terminal: unsubscribes everything and discards all later work. */
	stop: () => void;
}

export function createModHostProjection(deps: ModHostProjectionDeps): ModHostProjectionController {
	const timeoutMs = deps.timeoutMs ?? DEFAULT_READ_TIMEOUT_MS;
	const timers = deps.timers ?? {
		set: (onTimeout: () => void, ms: number) => setTimeout(onTimeout, ms),
		clear: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>)
	};
	let started = false;
	let closed = false;
	let accepted = -1; // highest committed revision accepted from the host
	let announced = -1; // highest revision announced by an invalidation event
	let held: BubbleProjection | null = null; // what the consumer holds; null is fail-open
	let running = false;
	let queued = false;
	let attempt = 0; // id of the newest read; any older read is expired
	let deadline: { handle: unknown } | undefined;
	let focusUnsubscribe: Unsubscribe | undefined;
	let eventUnsubscribe: Unsubscribe | undefined;

	function setHeld(projection: BubbleProjection | null): void {
		held = projection;
		deps.publish(projection);
	}

	/** Only this policy can hide the bubble; the rest cannot make it stale-dangerous. */
	function canSuppress(projection: BubbleProjection | null): boolean {
		return projection !== null
			&& projection.bubble.owner !== null
			&& projection.bubble.mode === 'hide-when-present';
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

	function adopt(value: BubbleProjection): void {
		accepted = value.revision;
		// A revision identifies one committed state, so an equal one changes nothing.
		if (held !== null && held.revision === value.revision) return;
		setHeld(value);
	}

	/**
	 * A read reply is only usable while it is still the newest attempt: an expired
	 * read is discarded forever, so it never publishes and never moves `accepted`.
	 */
	async function read(id: number): Promise<void> {
		try {
			const result = await deps.client.projection();
			if (closed || id !== attempt) return;
			if (result.status !== 'ok') {
				failOpen();
				return;
			}
			if (!acceptRevision(Math.max(accepted, announced), result.value.revision)) {
				failOpen();
				return;
			}
			adopt(result.value);
		} catch {
			// A synchronous throw and a rejected read are the same transient failure.
			if (!closed && id === attempt) failOpen();
		}
	}

	/** Releases the read slot and starts the coalesced follow-up read, if any. */
	function completeRead(): void {
		running = false;
		if (closed || !queued) return;
		queued = false;
		refresh();
	}

	function clearDeadline(): void {
		if (deadline === undefined) return;
		timers.clear(deadline.handle);
		deadline = undefined;
	}

	/**
	 * Abandons read `id` when its deadline elapses: bumping the attempt id turns any
	 * later answer into a late reply, the policy fails open, and the released slot
	 * lets a queued or later refresh start a new read.
	 */
	function expire(id: number): void {
		deadline = undefined; // the deadline itself fired, so there is nothing to clear
		if (closed || id !== attempt) return;
		attempt++;
		failOpen();
		completeRead();
	}

	/** One read at a time, bounded by `timeoutMs`; requests during it coalesce. */
	function refresh(): void {
		if (closed) return;
		if (running) {
			queued = true;
			return;
		}
		running = true;
		const id = ++attempt;
		deadline = { handle: timers.set(() => expire(id), timeoutMs) };
		void read(id).finally(() => {
			if (id !== attempt) return; // expired or superseded: its cleanup is not ours
			clearDeadline();
			completeRead();
		});
	}

	function invalidate(revision: number): void {
		// Only a strictly greater committed revision can change the policy.
		if (closed || !acceptRevision(Math.max(accepted, announced) + 1, revision)) return;
		announced = revision;
		// A held hide-when-present policy for an older revision can still hide the
		// bubble while this refresh is pending, so withdraw it now (plan §2: fail
		// open). A policy that cannot suppress has nothing to withdraw and stays, so
		// a covering read is the only republish.
		if (canSuppress(held)) setHeld(null);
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
			clearDeadline();
			focusUnsubscribe?.();
			focusUnsubscribe = undefined;
			eventUnsubscribe?.();
			eventUnsubscribe = undefined;
		}
	};
}
