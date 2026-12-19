// Every place Modora persists data on the device. Store modules import their
// names from here so "Clear All Data" can't miss a new one (the test scans src
// for storage names defined anywhere else).
export const STORAGE_INVENTORY = {
	indexedDb: 'modora-db',
	localforage: {
		vrm: { name: 'modora-vrm', storeName: 'models' },
		keepsakes: { name: 'modora-keepsakes', storeName: 'images' },
		backgrounds: { name: 'modora-backgrounds', storeName: 'images' },
		animations: { name: 'modora-animations', storeName: 'files' }
	},
	localStorage: {
		settings: 'modora-settings',
		modsDeveloperMode: 'modora-mods-developer-mode',
		wakeBargeIn: 'modora-wake-barge-in',
		mcp: 'modora-mcp-v1',
		display: 'modora-display',
		animations: 'modora-animations',
		overlayPosition: 'modora-overlay-position',
		overlaySize: 'modora-overlay-size',
		overlayLocked: 'modora-overlay-locked',
		imagePrivacyAck: 'modora-image-privacy-ack',
		imageSearchTool: 'modora-image-search-tool-v1',
		legacyPersonaCards: 'modora-persona-cards',
		legacyPersonaActiveId: 'modora-persona-active-id',
		// Read before hydration by src/app.html, which can't import this
		colorMode: 'colorMode'
	},
	localStorageModulePrefix: 'modora-module-',
	broadcast: {
		character: 'modora-character-state',
		reminders: 'modora-reminders',
		memory: 'modora-memory',
		images: 'modora-images'
	}
} as const;

export interface ClearTargets {
	localforage: { name: string; storeName: string }[];
	localStorage: string[];
}

// Everything under the modora- prefix goes, so stray keys from older builds do too.
export function listClearTargets(localStorageKeys: Iterable<string>): ClearTargets {
	return {
		localforage: Object.values(STORAGE_INVENTORY.localforage),
		localStorage: [...localStorageKeys].filter(
			(key) => key.startsWith('modora-') || key === STORAGE_INVENTORY.localStorage.colorMode
		)
	};
}
