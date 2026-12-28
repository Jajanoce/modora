// Browser-persisted manual-edit standby state for mod-applied companion
// profiles. The key hangs off the existing settings namespace so Clear All
// Data removes it with the rest of the modora-* keys, without adding a new
// storage inventory entry.
import { STORAGE_INVENTORY } from '$lib/db/storage-inventory';
import { createProfileStandbyController } from '../services/mod-host/profile-standby.ts';

export const PROFILE_STANDBY_STORAGE_KEY = `${STORAGE_INVENTORY.localStorage.settings}:mod-host-profile-standby`;

function browserStorage(): Storage | null {
	try {
		if (typeof window === 'undefined' || typeof localStorage === 'undefined') return null;
		return localStorage;
	} catch {
		return null;
	}
}

export const profileStandby = createProfileStandbyController({
	storage: browserStorage(),
	storageKey: PROFILE_STANDBY_STORAGE_KEY,
});
