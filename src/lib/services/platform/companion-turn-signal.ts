export const COMPANION_TURN_COMMAND = 'plugin:companion-turn|companion_turn_boundary';

export type CompanionTurnRequest = { action: 'challenge' } | { action: 'confirm'; proof: string } | { action: 'start'; credential: string } | { action: 'end'; credential: string; token: string };
export type CompanionTurnResponse = { action: 'challenge'; sequence: string; proof: string } | { action: 'confirm'; credential: string } | { action: 'start'; token: string } | { action: 'end' };
export type CompanionTurnInvoke = (command: string, args: { request: CompanionTurnRequest }) => Promise<unknown>;
export interface CompanionTurnLease { end(signal?: AbortSignal): Promise<void>; }
type PageEvent = { persisted?: boolean };
export interface CompanionPageTarget { addEventListener(type: 'pagehide' | 'pageshow', listener: (event: PageEvent) => void): void; removeEventListener(type: 'pagehide' | 'pageshow', listener: (event: PageEvent) => void): void; }
export interface CompanionTurnSignalOptions { loadInvoke: () => Promise<CompanionTurnInvoke>; pageTarget?: CompanionPageTarget; available?: () => boolean; }
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
const SIGNAL_DEADLINE_MS = 2000;
type Deadline = { promise: Promise<never>; readonly expired: boolean; clear(): void; cancel(): void };
function createDeadline(): Deadline {
	let timer: ReturnType<typeof setTimeout> | undefined, rejectDeadline!: (error: Error) => void, expired = false, done = false;
	const promise = new Promise<never>((_, reject) => { rejectDeadline = reject; timer = setTimeout(() => { if (!done) { done = expired = true; reject(new Error('signal deadline')); } }, SIGNAL_DEADLINE_MS); });
	promise.catch(() => {});
	const finish = () => { if (done) return false; done = true; if (timer !== undefined) clearTimeout(timer); return true; };
	return { promise, get expired() { return expired; }, clear() { finish(); }, cancel() { if (finish()) { expired = true; rejectDeadline(new Error('signal cancelled')); } } };
}
function wait<T>(work: Promise<T>, until: Deadline, signal?: AbortSignal): Promise<T> {
	if (!signal) return Promise.race([work, until.promise]);
	let onAbort: (() => void) | undefined;
	const aborted = new Promise<never>((_, reject) => { onAbort = () => reject(signal.reason); if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true }); });
	return Promise.race([work, until.promise, aborted]).finally(() => { if (onAbort) signal.removeEventListener('abort', onAbort); });
}

export function parseCompanionTurnResponse(value: unknown): CompanionTurnResponse | null {
	if (!isRecord(value)) return null;
	switch (value.action) {
		case 'challenge': return isText(value.sequence) && isText(value.proof) ? { action: 'challenge', sequence: value.sequence, proof: value.proof } : null;
		case 'confirm': return isText(value.credential) ? { action: 'confirm', credential: value.credential } : null;
		case 'start': return isText(value.token) ? { action: 'start', token: value.token } : null;
		case 'end': return { action: 'end' };
		default: return null;
	}
}
function unauthorized(error: unknown): boolean {
	return error === 'E_UNAUTHORIZED' || (error instanceof Error && error.message === 'E_UNAUTHORIZED');
}
function nativeDocument(): boolean {
	if (typeof window === 'undefined') return false;
	return (typeof __IS_DESKTOP__ !== 'undefined' && __IS_DESKTOP__) || '__TAURI_INTERNALS__' in window || '__TAURI__' in window;
}
async function defaultLoadInvoke(): Promise<CompanionTurnInvoke> {
	const native = await import('@tauri-apps/api/core');
	return (command, args) => native.invoke(command, args);
}
export function createCompanionTurnSignal(options: CompanionTurnSignalOptions) {
	const available = options.available ?? (() => true);
	let documentActive = true;
	let epoch = 1;
	let credential: string | null = null;
	let handshake: { epoch: number; promise: Promise<string | null>; deadline: Deadline } | null = null;
	let invoke: CompanionTurnInvoke | null = null;
	let loading: Promise<CompanionTurnInvoke> | null = null;
	let detach: (() => void) | null = null;
	let onInvalidate: (() => void) | null = null;
	const tokens = new Set<string>();

	async function loaded(until: Deadline, signal?: AbortSignal): Promise<CompanionTurnInvoke> {
		if (invoke) return invoke;
		if (!loading) loading = options.loadInvoke().then((value) => { invoke = value; return value; }, (error) => { throw error; });
		const pending = loading;
		try { const value = await wait(pending, until, signal); if (loading === pending) loading = null; return value; } catch (error) { if (loading === pending) loading = null; throw error; }
	}

	async function sendRaw(request: CompanionTurnRequest, captured: number, until: Deadline, signal?: AbortSignal, required?: string): Promise<{ raw: Promise<unknown> }> {
		if (!documentActive || captured !== epoch || (required !== undefined && credential !== required) || until.expired || signal?.aborted) throw new Error('wait cancelled');
		const callInvoke = await loaded(until, signal);
		if (!documentActive || captured !== epoch || (required !== undefined && credential !== required) || until.expired || signal?.aborted) throw new Error('wait cancelled');
		let raw: Promise<unknown>; try { raw = Promise.resolve(callInvoke(COMPANION_TURN_COMMAND, { request })); } catch (error) { raw = Promise.reject(error); }
		return { raw };
	}
	async function call(request: CompanionTurnRequest, captured: number, until: Deadline, signal?: AbortSignal, required?: string): Promise<unknown> {
		const { raw } = await sendRaw(request, captured, until, signal, required);
		return wait(raw, until, signal);
	}

	function retire() {
		epoch += 1; credential = null; tokens.clear();
		const pending = handshake; handshake = null; pending?.deadline.cancel();
		onInvalidate?.();
	}

	function credentialFor(target: number): Promise<string | null> {
		if (!documentActive || target !== epoch) return Promise.resolve(null);
		if (credential) return Promise.resolve(credential);
		if (handshake?.epoch === target) return handshake.promise;
		const deadline = createDeadline();
		const entry = { epoch: target, promise: Promise.resolve<string | null>(null), deadline };
		entry.promise = (async () => {
			try {
				const challenge = parseCompanionTurnResponse(await call({ action: 'challenge' }, target, deadline));
				if (deadline.expired || target !== epoch || challenge?.action !== 'challenge') return null;
				const confirmed = parseCompanionTurnResponse(await call({ action: 'confirm', proof: challenge.proof }, target, deadline));
				if (deadline.expired || target !== epoch || confirmed?.action !== 'confirm') return null;
				credential = confirmed.credential;
				return credential;
			} catch { return null; } finally { deadline.clear(); }
		})();
		handshake = entry;
		const clear = () => { if (handshake === entry) handshake = null; };
		void entry.promise.then(clear, clear);
		return entry.promise;
	}

	function endOnce(used: string, token: string, target: number, signal?: AbortSignal): Promise<void> {
		const deadline = createDeadline(); const invokeFn = invoke;
		if (!invokeFn || !documentActive || target !== epoch || credential !== used || deadline.expired) { deadline.clear(); return Promise.resolve(); }
		let raw: Promise<unknown>; try { raw = Promise.resolve(invokeFn(COMPANION_TURN_COMMAND, { request: { action: 'end', credential: used, token } })); } catch (error) { raw = Promise.reject(error); }
		return wait(raw, deadline, signal).then(() => undefined, () => undefined).finally(() => deadline.clear());
	}

	async function start(used: string, target: number, until: Deadline, signal?: AbortSignal) {
		let released = false, closed = false, settled = false, token: string | null = null;
		const close = (late: string) => { if (closed) return; closed = true; void endOnce(used, late, target); };
		try {
			const { raw } = await sendRaw({ action: 'start', credential: used }, target, until, signal, used);
			const observed = raw.then((value) => { const response = parseCompanionTurnResponse(value); const next = response?.action === 'start' ? response.token : null; settled = true; token = next; if (released && next) close(next); return next; }, (error) => { settled = true; if (released) return null; throw error; });
			const result = await wait(observed, until, signal);
			if (target !== epoch || !documentActive || credential !== used) return { token: null, unauthorized: false };
			if (until.expired || signal?.aborted) { released = true; if (result) close(result); return { token: null, unauthorized: false }; }
			return { token: result, unauthorized: false };
		} catch (error) {
			released = true; if (settled && token) close(token);
			return { token: null, unauthorized: target === epoch && !until.expired && !signal?.aborted && unauthorized(error) };
		}
	}

	async function runStartTurn(until: Deadline, signal?: AbortSignal): Promise<CompanionTurnLease | null> {
		if (!documentActive || !available()) return null;
		const target = epoch;
		let active = await wait(credentialFor(target), until, signal);
		if (!active || target !== epoch) return null;
		let result = await start(active, target, until, signal);
		if (target !== epoch) return null;
		if (!result.token && result.unauthorized) {
			if (credential === active) credential = null;
			active = await wait(credentialFor(target), until, signal);
			if (!active || target !== epoch) return null;
			result = await start(active, target, until, signal);
			if (target !== epoch) return null;
		}
		if (!result.token) return null;
		const token = result.token;
		tokens.add(token);
		let ended = false;
		return {
			async end(signal?: AbortSignal) {
				if (ended) return;
				ended = true;
				if (target !== epoch || credential !== active) return;
				await endOnce(active, token, target, signal);
				if (target === epoch && credential === active) tokens.delete(token);
			}
		};
	}
	async function startTurn(signal?: AbortSignal): Promise<CompanionTurnLease | null> {
		if (!documentActive || !available() || signal?.aborted) return null;
		const until = createDeadline();
		try { return await runStartTurn(until, signal); } catch { return null; } finally { until.clear(); }
	}

	function attachDocumentLifecycle(retireTurn?: () => void): () => void {
		if (!available()) return () => {};
		if (retireTurn) onInvalidate = retireTurn;
		if (detach) return detach;
		const pageTarget = options.pageTarget;
		const onPageHide = () => { documentActive = false; retire(); };
		const onPageShow = (event: PageEvent) => {
			if (!event.persisted) return;
			documentActive = true; retire(); void credentialFor(epoch);
		};
		pageTarget?.addEventListener('pagehide', onPageHide);
		pageTarget?.addEventListener('pageshow', onPageShow);
		detach = () => {
			pageTarget?.removeEventListener('pagehide', onPageHide);
			pageTarget?.removeEventListener('pageshow', onPageShow);
			detach = null;
		};
		if (documentActive) void credentialFor(epoch);
		return detach;
	}

	return { startTurn, attachDocumentLifecycle };
}

const defaultPageTarget = typeof window !== 'undefined' ? (window as unknown as CompanionPageTarget) : undefined;

export const companionTurnSignal = createCompanionTurnSignal({
	loadInvoke: defaultLoadInvoke,
	pageTarget: defaultPageTarget,
	available: nativeDocument
});
