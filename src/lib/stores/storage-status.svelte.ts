import { get, writable } from 'svelte/store';
import {
	STORAGE_LOAD_ERROR_MESSAGE,
	STORAGE_SAVE_ERROR_MESSAGE
} from '$lib/db/storage-health';
import { isQuotaError, STORAGE_FULL_MESSAGE } from '$lib/services/storage/quota';

export interface StorageStatusState {
	notice: string | null;
	retrying: boolean;
}

/**
 * One visible channel for storage load/save failures. The app-level notice
 * renders this; nothing here deletes, clears, recreates or converts data.
 */
function createStorageStatusStore() {
	const state = writable<StorageStatusState>({ notice: null, retrying: false });

	function reportStorageFailure(e: unknown, action: 'load' | 'save' = 'load') {
		const notice = isQuotaError(e)
			? STORAGE_FULL_MESSAGE
			: action === 'save'
				? STORAGE_SAVE_ERROR_MESSAGE
				: STORAGE_LOAD_ERROR_MESSAGE;
		state.update((current) => ({ ...current, notice }));
	}

	function clearStorageFailure() {
		state.update((current) => ({ ...current, notice: null }));
	}

	async function retryStorage(): Promise<void> {
		state.update((current) => ({ ...current, retrying: true }));
		try {
			const { ensureDatabaseOpen } = await import('$lib/db');
			await ensureDatabaseOpen();
			clearStorageFailure();
		} catch (e) {
			reportStorageFailure(e, 'load');
		} finally {
			state.update((current) => ({ ...current, retrying: false }));
		}
	}

	return {
		subscribe: state.subscribe,
		get notice() {
			return get(state).notice;
		},
		get retrying() {
			return get(state).retrying;
		},
		reportStorageFailure,
		clearStorageFailure,
		retryStorage
	};
}

export const storageStatus = createStorageStatusStore();
