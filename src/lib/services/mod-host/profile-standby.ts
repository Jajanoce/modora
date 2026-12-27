export interface ModUiStandbyState {
	active: boolean;
	standby: boolean;
	manualOverride: boolean;
	revision: number;
	updatedAt: number;
}

export interface ProfileStandbyChange {
	source: 'apply' | 'manual' | 'sync';
	activeChanged: boolean;
	standbyChanged: boolean;
}

export interface ProfileStandbyStorage {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
}

export interface ProfileStandbyController {
	snapshot(): ModUiStandbyState;
	fingerprint(): string | null;
	applying(): boolean;
	subscribe(listener: (change: ProfileStandbyChange) => void): () => void;
	markApplied(fingerprint: string): void;
	recordManualEdit(source?: string): void;
	syncFingerprint(fingerprint: string): boolean;
	apply<T>(write: () => Promise<T> | T, fingerprint: () => string): Promise<T>;
}

const DEFAULT_STATE: ModUiStandbyState = {
	active: false,
	standby: false,
	manualOverride: false,
	revision: 0,
	updatedAt: 0,
};

const MAX_FINGERPRINT_LENGTH = 128;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function sanitizeStandbyState(value: unknown): ModUiStandbyState | null {
	if (!isRecord(value)) return null;
	const { active, standby, manualOverride, revision, updatedAt } = value;
	if (typeof active !== 'boolean' || typeof standby !== 'boolean' || typeof manualOverride !== 'boolean') {
		return null;
	}
	if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) return null;
	if (typeof updatedAt !== 'number' || !Number.isFinite(updatedAt) || updatedAt < 0) return null;
	return { active, standby, manualOverride, revision, updatedAt };
}

function parsePersisted(raw: string | null): { state: ModUiStandbyState; fingerprint: string | null } {
	if (!raw) return { state: { ...DEFAULT_STATE }, fingerprint: null };
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return { state: { ...DEFAULT_STATE }, fingerprint: null };
	}
	if (!isRecord(parsed)) return { state: { ...DEFAULT_STATE }, fingerprint: null };
	const standby = parsed.standby === true;
	const active = parsed.active === true && !standby;
	const manualOverride = standby || parsed.manualOverride === true;
	const revision =
		typeof parsed.revision === 'number' && Number.isSafeInteger(parsed.revision) && parsed.revision >= 0
			? parsed.revision
			: 0;
	const updatedAt =
		typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt) && parsed.updatedAt >= 0
			? parsed.updatedAt
			: 0;
	const fingerprint =
		typeof parsed.fingerprint === 'string' && parsed.fingerprint.length <= MAX_FINGERPRINT_LENGTH
			? parsed.fingerprint
			: null;
	return {
		state: { active, standby, manualOverride, revision, updatedAt },
		fingerprint,
	};
}

export function createProfileStandbyController(options: {
	storage?: ProfileStandbyStorage | null;
	storageKey?: string;
	now?: () => number;
} = {}): ProfileStandbyController {
	const storage = options.storage ?? null;
	const storageKey = options.storageKey ?? 'profile-standby';
	const now = options.now ?? (() => Date.now());
	const loaded = (() => {
		if (!storage) return { state: { ...DEFAULT_STATE }, fingerprint: null as string | null };
		try {
			return parsePersisted(storage.getItem(storageKey));
		} catch {
			return { state: { ...DEFAULT_STATE }, fingerprint: null as string | null };
		}
	})();
	let state: ModUiStandbyState = loaded.state;
	let currentFingerprint: string | null = loaded.fingerprint;
	let applyingCount = 0;
	const listeners = new Set<(change: ProfileStandbyChange) => void>();

	function persist() {
		if (!storage) return;
		try {
			storage.setItem(storageKey, JSON.stringify({ ...state, fingerprint: currentFingerprint }));
		} catch {
			// Persistence is best effort; the in-memory state remains authoritative.
		}
	}

	function notify(change: ProfileStandbyChange) {
		for (const listener of [...listeners]) {
			try {
				listener(change);
			} catch {
				// A faulty subscriber must not break the state machine.
			}
		}
	}

	function nextRevision(previous: number): number {
		return Number.isSafeInteger(previous) && previous >= 0 ? previous + 1 : 1;
	}

	function markApplied(fingerprint: string): void {
		const previous = state;
		state = {
			active: true,
			standby: false,
			manualOverride: false,
			revision: nextRevision(previous.revision),
			updatedAt: now(),
		};
		currentFingerprint = fingerprint.length <= MAX_FINGERPRINT_LENGTH ? fingerprint : fingerprint.slice(0, MAX_FINGERPRINT_LENGTH);
		persist();
		notify({
			source: 'apply',
			activeChanged: previous.active !== state.active,
			standbyChanged: previous.standby !== state.standby,
		});
	}

	function recordManualEdit(_source = 'manual'): void {
		if (applyingCount > 0) return;
		const previous = state;
		const standby = previous.standby || previous.active;
		state = {
			active: previous.active ? false : previous.active,
			standby,
			manualOverride: standby,
			revision: nextRevision(previous.revision),
			updatedAt: now(),
		};
		currentFingerprint = null;
		persist();
		notify({
			source: 'manual',
			activeChanged: previous.active !== state.active,
			standbyChanged: previous.standby !== state.standby,
		});
	}

	function syncFingerprint(fingerprint: string): boolean {
		if (applyingCount > 0) return false;
		if (state.active) {
			if (currentFingerprint !== null && currentFingerprint !== fingerprint) {
				const previous = state;
				state = {
					active: false,
					standby: true,
					manualOverride: true,
					revision: nextRevision(previous.revision),
					updatedAt: now(),
				};
				currentFingerprint = fingerprint;
				persist();
				notify({
					source: 'sync',
					activeChanged: true,
					standbyChanged: previous.standby !== state.standby,
				});
				return true;
			}
			if (currentFingerprint === null) {
				currentFingerprint = fingerprint;
				persist();
			}
			return false;
		}
		if (currentFingerprint !== fingerprint) {
			currentFingerprint = fingerprint;
			persist();
		}
		return false;
	}

	async function apply<T>(write: () => Promise<T> | T, fingerprint: () => string): Promise<T> {
		applyingCount++;
		try {
			const result = await write();
			const next = fingerprint();
			markApplied(next);
			return result;
		} finally {
			applyingCount = Math.max(0, applyingCount - 1);
		}
	}

	return {
		snapshot() {
			return { ...state };
		},
		fingerprint() {
			return currentFingerprint;
		},
		applying() {
			return applyingCount > 0;
		},
		subscribe(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		markApplied,
		recordManualEdit,
		syncFingerprint,
		apply,
	};
}
