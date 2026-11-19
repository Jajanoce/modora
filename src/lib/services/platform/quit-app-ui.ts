import { characterStore } from '$lib/stores/character.svelte';
import { quitApp } from './quit-app';

/** Quits the desktop app from a UI control, flushing the character state first. */
export function quitAppFromUi(): Promise<boolean> {
	return quitApp({
		flush: () => characterStore.save(true),
		invoke: async (command) => {
			const { invoke } = await import('@tauri-apps/api/core');
			return invoke(command);
		}
	});
}
