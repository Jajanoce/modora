import { isTauri } from '$lib/services/platform/platform';
import { readStoredWakeBargeIn, setWakeBargeIn } from '$lib/services/platform/wake-barge-in';

let enabled = $state(false);
let revision = 0;

export const wakeBargeIn = {
	get enabled() {
		return enabled;
	},
	listen() {
		if (typeof window === 'undefined') return () => {};
		const load = () => {
			revision++;
			enabled = readStoredWakeBargeIn();
		};
		load();
		window.addEventListener('storage', load);
		return () => window.removeEventListener('storage', load);
	},
	async setEnabled(next: boolean) {
		const ticket = ++revision;
		const effective = await setWakeBargeIn(next === true, isTauri(), undefined, undefined, enabled);
		if (ticket === revision) enabled = effective;
		return enabled;
	}
};
