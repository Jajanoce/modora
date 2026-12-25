import type { ModHostResult } from '../services/mod-host/client.ts';
import type { CompanionView } from '../services/mod-host/types.ts';
import { acceptRevision } from './mod-host-logic.ts';
/** Event published by the Rust host when the effective companion revision advances. */
export const MOD_HOST_COMPANION_REVISION_EVENT = 'mod-host-companion-revision';
type Unsubscribe = () => void;
export interface CompanionProjectionDeps {
	client: { companionView: () => Promise<ModHostResult<CompanionView>> };
	listen: (onRevision: (revision: number) => void) => Promise<Unsubscribe>;
	onFocus: (refresh: () => void) => Unsubscribe;
	publish: (view: CompanionView | null) => void;
	timeoutMs?: number;
	timers?: { set: (onTimeout: () => void, ms: number) => unknown; clear: (handle: unknown) => void };
}
export interface CompanionProjectionController { start: () => void; stop: () => void; }
export function createCompanionProjection(deps: CompanionProjectionDeps): CompanionProjectionController {
	const timeoutMs = deps.timeoutMs ?? 5_000;
	const timers = deps.timers ?? {
		set: (onTimeout: () => void, ms: number) => setTimeout(onTimeout, ms),
		clear: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>)
	};
	let started = false, closed = false;
	let accepted = -1, announced = -1; // read / event revision floors
	let held: CompanionView | null = null; // null is base app behavior
	let running = false, queued = false, attempt = 0;
	let deadline: { handle: unknown } | undefined;
	let focusUnsubscribe: Unsubscribe | undefined, eventUnsubscribe: Unsubscribe | undefined;
	const knownRevision = () => Math.max(accepted, announced);
	const publish = (value: CompanionView | null) => { held = value; deps.publish(value); };
	/** Fail closed to base: never keep a stale profile across failure or invalidation. */
	const failToBase = () => { if (held !== null) publish(null); };
	const adopt = (value: CompanionView) => { accepted = value.revision; publish(value); };
	/** Newest attempt only; lower fails closed, equal is healthy no-op or base recovery. */
	async function read(id: number): Promise<void> {
		try {
			const result = await deps.client.companionView();
			if (closed || id !== attempt) return;
			if (result.status !== 'ok') return failToBase();
			const revision = result.value.revision;
			const known = knownRevision();
			if (!acceptRevision(known, revision)) return failToBase();
			// After a baseline, a jump over a missing revision is unconfirmed: withdraw, floor at the gap and re-read.
			if (known >= 0 && revision > known + 1) {
				announced = revision; failToBase(); refresh();
				return;
			}
			if (revision === known && held !== null) return;
			adopt(result.value);
		} catch {
			if (!closed && id === attempt) failToBase();
		}
	}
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
	/** Abandons the read at its deadline, fails to base and frees the slot. */
	function expire(id: number): void {
		deadline = undefined;
		if (closed || id !== attempt) return;
		attempt++;
		failToBase();
		completeRead();
	}
	/** One read at a time, bounded by timeoutMs; requests during it coalesce. */
	function refresh(): void {
		if (closed) return;
		if (running) { queued = true; return; }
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
		// Only a strictly greater valid revision can change the effective view.
		if (closed || !acceptRevision(knownRevision() + 1, revision)) return;
		announced = revision;
		failToBase(); // an announced invalidation makes the held profile stale at once
		refresh();
	}
	async function subscribe(): Promise<void> {
		try {
			const unsubscribe = await deps.listen(invalidate);
			if (closed) return unsubscribe();
			eventUnsubscribe = unsubscribe;
			refresh(); // a commit can land before registration, so re-read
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
			eventUnsubscribe?.();
			focusUnsubscribe = eventUnsubscribe = undefined;
		}
	};
}
