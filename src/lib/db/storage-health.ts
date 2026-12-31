// Bounded, typed storage failures for IndexedDB access. Callers must show a
// visible error instead of hanging on an implicit Dexie open; nothing here
// deletes, clears, recreates or converts stored data.
export const STORAGE_UNAVAILABLE_TIMEOUT_MS = 5_000;

export const STORAGE_UNAVAILABLE_ERROR_MESSAGE =
	'Memory storage is unavailable on this device. Your saved data was not changed.';
export const STORAGE_LOAD_ERROR_MESSAGE =
	'Could not load memories from this device. Your saved data was not changed.';
export const STORAGE_SAVE_ERROR_MESSAGE =
	'Could not save to this device. Your saved data was not changed.';

export class StorageUnavailableError extends Error {
	constructor(message = STORAGE_UNAVAILABLE_ERROR_MESSAGE, options?: ErrorOptions) {
		super(message, options);
		this.name = 'StorageUnavailableError';
	}
}

export function isStorageUnavailableError(e: unknown): boolean {
	const seen = new Set<unknown>();
	while (e && typeof e === 'object' && !seen.has(e)) {
		seen.add(e);
		const err = e as { name?: unknown; cause?: unknown };
		if (err.name === 'StorageUnavailableError') return true;
		e = err.cause;
	}
	return false;
}

/** Race a storage operation against a bounded timeout; failures stay typed. */
export async function timeoutStorageOperation<T>(
	operation: Promise<T>,
	timeoutMs: number = STORAGE_UNAVAILABLE_TIMEOUT_MS
): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const source = Promise.resolve(operation);
	// A timeout may win; keep the late rejection from becoming unhandled.
	source.catch(() => {});
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new StorageUnavailableError()), timeoutMs);
	});
	try {
		return await Promise.race([source, timeout]);
	} catch (e) {
		if (e instanceof StorageUnavailableError) throw e;
		throw new StorageUnavailableError(STORAGE_UNAVAILABLE_ERROR_MESSAGE, { cause: e });
	} finally {
		if (timer !== undefined) clearTimeout(timer);
	}
}

/** Open IndexedDB explicitly, failing visibly on rejection or a hung open. */
export async function openStorageWithTimeout(
	open: () => Promise<unknown>,
	timeoutMs: number = STORAGE_UNAVAILABLE_TIMEOUT_MS
): Promise<void> {
	await timeoutStorageOperation(Promise.resolve().then(open), timeoutMs);
}
