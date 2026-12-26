<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { localPath } from '$lib/config/links';
	import { createModHostClient } from '$lib/services/mod-host/client';
	import { modHostErrorMessageKey } from '$lib/services/mod-host/errors';
	import type { ModHostSnapshot } from '$lib/services/mod-host/types';
	import { createModUiBridge } from '$lib/services/mod-host/ui-bridge';
	import { createModUiBridgeDeps } from '$lib/services/mod-host/ui-bridge-deps';
	import { modUiUrl } from '$lib/services/mod-host/ui-url';
	import * as m from '$lib/paraglide/messages';

	const client = createModHostClient();
	const modsHref = localPath('app', '/settings/mods');
	const modId = $derived(page.params.id ?? '');
	let snapshot = $state.raw<ModHostSnapshot | null>(null);
	let loading = $state(true);
	let loadError = $state('');
	let iframe = $state.raw<HTMLIFrameElement | null>(null);
	let frameKey = $state(0);

	const mod = $derived(snapshot?.mods.find((item) => item.id === modId) ?? null);
	const frameSrc = $derived.by(() => {
		const current = mod;
		if (!current || current.kind !== 'screens' || !current.active) return null;
		if (typeof current.uiEntry !== 'string' || current.uiEntry.length === 0) return null;
		return modUiUrl(current.id, current.version, current.uiEntry);
	});
	const stateMessage = $derived.by(() => {
		if (loadError) return loadError;
		if (!mod) return m.mod_host_error_not_found();
		if (mod.kind !== 'screens') return m.mod_host_error_not_screen();
		if (!mod.active) return m.mod_host_screen_inactive();
		if (typeof mod.uiEntry !== 'string' || mod.uiEntry.length === 0 || !frameSrc) {
			return m.mod_host_error_not_screen();
		}
		return '';
	});

	onMount(() => {
		let cancelled = false;
		void (async () => {
			const result = await client.list();
			if (cancelled) return;
			if (result.status === 'ok') snapshot = result.value;
			else if (result.status === 'error') loadError = m[modHostErrorMessageKey(result.code)]();
			else loadError = 'The Mod Host is unavailable.';
			loading = false;
		})();
		return () => { cancelled = true; };
	});

	$effect(() => {
		if (!frameSrc) return;
		const bridge = createModUiBridge({
			modId,
			getFrameWindow: () => iframe?.contentWindow ?? null,
			deps: createModUiBridgeDeps({
				close: () => { void goto(modsHref); },
				reload: () => { frameKey += 1; },
			}),
		});
		return () => bridge.dispose();
	});
</script>

<div class="mod-screen">
	<header class="mod-view-bar">
		<a class="z-btn z-btn--small mod-bar-back" href={modsHref}>← Mods</a>
		{#if mod}
			<h1 class="mod-bar-title">{mod.id}</h1>
			<span class="mod-bar-version">v{mod.version}</span>
		{:else if !loading && modId}
			<span class="mod-bar-title">{modId}</span>
		{/if}
		<button type="button" class="z-btn z-btn--small mod-bar-reload" disabled={!frameSrc}
			onclick={() => { frameKey += 1; }}>Reload</button>
	</header>
	{#if loading}
		<p class="mod-state" role="status">{m.mod_host_screen_loading()}</p>
	{:else if frameSrc}
		{@const src = frameSrc}
		{@const title = `${mod?.id ?? modId} screen`}
		{#key frameKey}
			<iframe class="mod-frame" bind:this={iframe} {src} {title} sandbox="allow-scripts"></iframe>
		{/key}
	{:else}
		<div class="mod-state" role="status">
			<p>{stateMessage}</p>
			<a class="z-btn z-btn--small" href={modsHref}>Back to Mods</a>
		</div>
	{/if}
</div>

<style>
	.mod-screen {
		display: flex; flex-direction: column; width: 100%; height: 100%; min-width: 0; min-height: 0;
		background: var(--color-bg); color: var(--ink);
	}
	.mod-view-bar {
		flex: none; display: flex; align-items: center; gap: 12px; min-height: 40px;
		padding: 4px 12px; border-bottom: 1px solid var(--hairline); background: var(--l1);
	}
	.mod-bar-back { flex: none; text-decoration: none; }
	.mod-bar-title {
		margin: 0; color: var(--ink); font: 700 13px/1.3 var(--font-display);
		letter-spacing: .02em; overflow-wrap: anywhere;
	}
	.mod-bar-version {
		flex: none; padding: 2px 6px; border: 1px solid var(--in-edge); background: var(--l3);
		color: var(--ink-2); font: 700 9.5px/1.3 var(--font-display); letter-spacing: .1em;
		text-transform: uppercase; white-space: nowrap;
	}
	.mod-bar-reload { flex: none; margin-left: auto; }
	.mod-frame {
		flex: 1 1 auto; display: block; width: 100%; height: 100%; min-height: 0;
		margin: 0; padding: 0; border: 0; box-shadow: none; background: transparent;
	}
	.mod-state {
		flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center;
		gap: 12px; margin: 0; padding: 24px; text-align: center; color: var(--ink-2);
	}
	.mod-state p { margin: 0; }
	.mod-state .z-btn { text-decoration: none; }
</style>
