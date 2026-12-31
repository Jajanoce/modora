<script lang="ts">
	import { OPEN_SETTINGS_EVENT, resolveSettingsTarget } from '$lib/services/platform/settings-nav';
	import { page } from '$app/state';
	import '@fontsource-variable/inter';
	import '../app.css';
	import { onMount } from 'svelte';
	import { applyColorMode, getColorMode } from '$lib/utils/color-mode';
	import { isTauri } from '$lib/services/platform';
	import { browser } from '$app/environment';
	import { goto } from '$app/navigation';
	import { modulesStore } from '$lib/stores/modules.svelte';
	import { moduleRegistry } from '$lib/services/modules';
	import { migrateLegacyElevenLabsVoice } from '$lib/services/tts/legacy-voice-migration';
	import { scheduleAudioContextPrewarm, shouldPrewarmAudioContext } from '$lib/services/tts';
	import StorageNotice from '$lib/components/storage/StorageNotice.svelte';

	let { children } = $props();

	function syncTheme() {
		applyColorMode(getColorMode());
	}

	$effect(() => {
		if (browser) syncTheme();
	});

	// With speech enabled, build and resume the shared TTS AudioContext on the
	// companion screen so the first resume() does not initialize
	// GStreamer/PipeWire inside the first Send click. Settings (where the TTS
	// switch lives) and the hidden overlay WebView never touch Web Audio:
	// prewarming there froze the toggle for seconds on WebKitGTK/PipeWire.
	$effect(() => {
		if (!browser || !modulesStore.isModuleEnabled('speech')) return;
		if (!shouldPrewarmAudioContext(page.url.pathname)) return;
		return scheduleAudioContextPrewarm();
	});

	if (browser) {
		for (const mod of moduleRegistry) {
			modulesStore.registerModule(mod);
		}
		migrateLegacyElevenLabsVoice();

		// React to system theme changes in real-time when using "system" mode
		window
			.matchMedia('(prefers-color-scheme: dark)')
			.addEventListener('change', () => syncTheme());
	}

	onMount(() => {
		const onStorage = (event: StorageEvent) => { if (event.key === 'colorMode' || event.key === null) syncTheme(); };
		window.addEventListener('storage', onStorage);
		let disposed = false;
		let unlisten: (() => void) | undefined;
		if (isTauri()) void import('@tauri-apps/api/window').then(async ({ getCurrentWindow }) => {
			const current = getCurrentWindow();
			if (current.label !== 'main') return;
			const stopCharacter = await current.listen('modora-open-character-settings', () => { void goto('/app/settings/persona?view=state'); });
			const stopSettings = await current.listen<{ path?: string } | undefined>(OPEN_SETTINGS_EVENT, (event) => { void goto(resolveSettingsTarget(event.payload)); });
			const stop = () => { stopCharacter(); stopSettings(); };
			if (disposed) stop(); else unlisten = stop;
		}).catch(error => console.error('Could not listen for overlay navigation', error));
		return () => { disposed = true; unlisten?.(); window.removeEventListener('storage', onStorage); };
	});
</script>

<svelte:head>
	<title>Modora</title>
</svelte:head>

{@render children()}
<StorageNotice />
