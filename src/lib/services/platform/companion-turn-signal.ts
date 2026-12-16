export const COMPANION_TURN_COMMAND = 'plugin:companion-turn|companion_turn_boundary';

export type CompanionTurnRequest = { action: 'challenge' } | { action: 'confirm'; proof: string } | { action: 'start'; credential: string } | { action: 'end'; credential: string; token: string };
export type CompanionTurnResponse = { action: 'challenge'; sequence: string; proof: string } | { action: 'confirm'; credential: string } | { action: 'start'; token: string } | { action: 'end' };
export type CompanionTurnInvoke = (command: string, args: { request: CompanionTurnRequest }) => Promise<unknown>;
export interface CompanionTurnLease { end(): Promise<void>; }
type PageEvent = { persisted?: boolean };
export interface CompanionPageTarget { addEventListener(type: 'pagehide' | 'pageshow', listener: (event: PageEvent) => void): void; removeEventListener(type: 'pagehide' | 'pageshow', listener: (event: PageEvent) => void): void; }
export interface CompanionTurnSignalOptions { loadInvoke: () => Promise<CompanionTurnInvoke>; pageTarget?: CompanionPageTarget; available?: () => boolean; }
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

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
	let handshake: { epoch: number; promise: Promise<string | null> } | null = null;
	let invoke: CompanionTurnInvoke | null = null;
	let loading: Promise<CompanionTurnInvoke> | null = null;
	let detach: (() => void) | null = null;
	let onInvalidate: (() => void) | null = null;
	const tokens = new Set<string>();

	async function loaded(): Promise<CompanionTurnInvoke> {
		if (invoke) return invoke;
		if (!loading) loading = options.loadInvoke().then((value) => { invoke = value; loading = null; return value; }, (error) => { loading = null; throw error; });
		return loading;
	}

	async function call(request: CompanionTurnRequest, captured: number): Promise<unknown> {
		if (!documentActive || captured !== epoch) throw new Error('document suspended');
		const callInvoke = await loaded();
		if (!documentActive || captured !== epoch) throw new Error('document suspended');
		return callInvoke(COMPANION_TURN_COMMAND, { request });
	}

	function retire() {
		epoch += 1; credential = null; tokens.clear(); handshake = null;
		onInvalidate?.();
	}

	function credentialFor(target: number): Promise<string | null> {
		if (!documentActive || target !== epoch) return Promise.resolve(null);
		if (credential) return Promise.resolve(credential);
		if (handshake?.epoch === target) return handshake.promise;
		const entry = { epoch: target, promise: Promise.resolve<string | null>(null) };
		entry.promise = (async () => {
			try {
				const challenge = parseCompanionTurnResponse(await call({ action: 'challenge' }, target));
				if (target !== epoch || challenge?.action !== 'challenge') return null;
				const confirmed = parseCompanionTurnResponse(await call({ action: 'confirm', proof: challenge.proof }, target));
				if (target !== epoch || confirmed?.action !== 'confirm') return null;
				credential = confirmed.credential;
				return credential;
			} catch { return null; }
		})();
		handshake = entry;
		const clear = () => { if (handshake === entry) handshake = null; };
		void entry.promise.then(clear, clear);
		return entry.promise;
	}

	async function start(used: string, target: number) {
		try {
			const response = parseCompanionTurnResponse(await call({ action: 'start', credential: used }, target));
			return { token: response?.action === 'start' ? response.token : null, unauthorized: false };
		} catch (error) {
			return { token: null, unauthorized: target === epoch && unauthorized(error) };
		}
	}

	async function startTurn(): Promise<CompanionTurnLease | null> {
		if (!documentActive || !available()) return null;
		const target = epoch;
		let active = await credentialFor(target);
		if (!active || target !== epoch) return null;
		let result = await start(active, target);
		if (target !== epoch) return null;
		if (!result.token && result.unauthorized) {
			if (credential === active) credential = null;
			active = await credentialFor(target);
			if (!active || target !== epoch) return null;
			result = await start(active, target);
			if (target !== epoch) return null;
		}
		if (!result.token) return null;
		const token = result.token;
		tokens.add(token);
		let ended = false;
		return {
			async end() {
				if (ended) return;
				ended = true;
				if (target !== epoch || credential !== active) return;
				try { parseCompanionTurnResponse(await call({ action: 'end', credential: active, token }, target)); } catch {}
				if (target === epoch && credential === active) tokens.delete(token);
			}
		};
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
