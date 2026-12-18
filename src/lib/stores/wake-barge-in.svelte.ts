import { isTauri } from '$lib/services/platform/platform';
import { readStoredWakeBargeIn, setWakeBargeIn } from '$lib/services/platform/wake-barge-in';

let enabled = $state(false);
let warning = $state<'enable' | 'remove' | null>(null);
let revision = 0;

export const wakeBargeIn = {
	get enabled() {
		return enabled;
	},
	get warning() {
		return warning;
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
		warning = null;
		let nextWarning: 'enable' | 'remove' | null = null;
		const effective = await setWakeBargeIn(next === true, isTauri(), undefined, undefined, enabled, (kind) => {
			nextWarning = kind;
		});
		if (ticket === revision) {
			enabled = effective;
			warning = nextWarning;
		}
		return enabled;
	}
};
