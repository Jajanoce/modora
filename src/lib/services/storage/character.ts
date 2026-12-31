import { db, runStorage, type DBCharacterState } from '$lib/db';
import type { CharacterState } from '$lib/types/character';
import { createDefaultCharacterState } from '$lib/engine/character-defaults';
import { mergeCharacterStates } from './character-merge';
import { storageStatus } from '$lib/stores/storage-status.svelte';

async function readStorage<T>(operation: () => Promise<T>): Promise<T> {
	try {
		return await runStorage(operation);
	} catch (e) {
		storageStatus.reportStorageFailure(e, 'load');
		throw e;
	}
}

async function writeStorage<T>(operation: () => Promise<T>): Promise<T> {
	try {
		return await runStorage(operation);
	} catch (e) {
		storageStatus.reportStorageFailure(e, 'save');
		throw e;
	}
}

/**
 * Get the single character state from IndexedDB.
 * Returns the first (and only) record, or creates a default if none exists.
 */
export function getCharacterState(): Promise<CharacterState> {
	return readStorage(async () => {
		const state = await db.characterStates.toCollection().first();

		if (state) {
			return deserializeCharacterState(state);
		}

		// Return default state (not saved until explicitly saved)
		return createDefaultCharacterState() as CharacterState;
	});
}

/**
 * Save the character state to IndexedDB (single record model).
 * Merges into the existing record rather than blindly overwriting it, so a
 * window holding a stale snapshot can't erase progress another window already
 * persisted. The rw transaction makes read-merge-write atomic across windows.
 */
export function saveCharacterState(state: CharacterState): Promise<number> {
	return writeStorage(() =>
		db.transaction('rw', db.characterStates, async () => {
			const existing = await db.characterStates.toCollection().first();

			if (existing && existing.id !== undefined) {
				const merged = mergeCharacterStates(deserializeCharacterState(existing), state);
				await db.characterStates.put({ ...serializeCharacterState(merged), id: existing.id });
				return existing.id;
			}

			// Create new record
			const id = await db.characterStates.add(serializeCharacterState(state));
			return id as number;
		})
	);
}

/**
 * Delete all character state data (used for reset).
 */
export function deleteCharacterState(): Promise<void> {
	return writeStorage(() => db.characterStates.clear());
}

// Serialize dates for storage
function serializeCharacterState(state: CharacterState): Omit<DBCharacterState, 'id'> {
	return {
		...state,
		lastInteraction: state.lastInteraction ? new Date(state.lastInteraction) : null,
		lastDecayAt: state.lastDecayAt ? new Date(state.lastDecayAt) : null,
		firstMet: new Date(state.firstMet),
		createdAt: new Date(state.createdAt),
		updatedAt: new Date()
	};
}

// Deserialize dates from storage
function deserializeCharacterState(state: DBCharacterState): CharacterState {
	return {
		...state,
		lastInteraction: state.lastInteraction ? new Date(state.lastInteraction) : null,
		lastDecayAt: state.lastDecayAt ? new Date(state.lastDecayAt) : null,
		firstMet: new Date(state.firstMet),
		createdAt: new Date(state.createdAt),
		updatedAt: new Date(state.updatedAt)
	} as CharacterState;
}
