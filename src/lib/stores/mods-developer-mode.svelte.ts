import { STORAGE_INVENTORY } from '$lib/db/storage-inventory';

const storageName = STORAGE_INVENTORY.localStorage.modsDeveloperMode;
let enabled = $state(false);

export const modsDeveloperMode = {
	get enabled() { return enabled; },
	listen() {
		const load = () => {
			try { enabled = localStorage.getItem(storageName) === 'true'; }
			catch { enabled = false; }
		};
		load();
		window.addEventListener('storage', load);
		return () => window.removeEventListener('storage', load);
	},
	setEnabled(next: boolean) {
		try {
			if (next) localStorage.setItem(storageName, 'true');
			else localStorage.removeItem(storageName);
			enabled = next;
		} catch {
			enabled = false;
		}
	},
};
