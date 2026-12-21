<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import './settings-page.css';
	import { page } from '$app/stores';
	import { Icon } from '$lib/components/ui';
	import ZQuarter from '$lib/components/visual-identity/ZQuarter.svelte';
	import { localPath } from '$lib/config/links';
	import { modsDeveloperMode } from '$lib/stores/mods-developer-mode.svelte';
	import { mcpStore } from '$lib/stores/mcp.svelte';

	let { children } = $props();
	let query = $state('');
	let searchInput: HTMLInputElement;
	const navItems = $derived([
		{ href: localPath('app', '/settings/persona'), label: 'Character', icon: 'persona', keywords: 'avatar personality name companion mode system prompt instructions' },
		{ href: localPath('app', '/settings/display'), label: 'Display', icon: 'monitor', keywords: 'appearance theme light dark chat typing screen awake layout' },
		{ href: localPath('app', '/settings/animations'), label: 'Animations', icon: 'play', keywords: 'vrma emote gesture upload motion library idle thinking' },
		{ href: localPath('app', '/settings/llm'), label: 'LLM Model', icon: 'brain', keywords: 'ai provider api model language context vision image photo' },
		{ href: localPath('app', '/settings/tts'), label: 'TTS', icon: 'volume', keywords: 'speech voice audio omnivoice elevenlabs fish audio' },
		{ href: localPath('app', '/settings/stt'), label: 'STT', icon: 'mic', keywords: 'microphone transcription speech recognition timeout whisper' },
		...(mcpStore.capability === 'none' ? [] : [{ href: localPath('app', '/settings/mcp'), label: 'MCP', icon: 'modules', keywords: 'servers tools integrations' }]),
		{ href: localPath('app', '/settings/memory'), label: 'Memory', icon: 'brain', keywords: 'facts relationship memories graph' },
		{ href: localPath('app', '/settings/data'), label: 'Data', icon: 'database', keywords: 'export import backup save' },
		...(modsDeveloperMode.enabled ? [{ href: localPath('app', '/settings/mods'), label: 'Mods', icon: 'modules', keywords: 'mods packages' }] : []),
		{ href: localPath('app', '/settings/developer'), label: 'Developer', icon: 'code', keywords: 'debug logs reset diagnostics' }
	]);
	const filteredItems = $derived(navItems.filter(item => `${item.label} ${item.keywords}`.toLowerCase().includes(query.trim().toLowerCase())));
	const currentPage = $derived(navItems.find(item => item.href === $page.url.pathname)?.label ?? 'Settings');

	onMount(() => {
		if (mcpStore.capability === 'unknown') void mcpStore.detectCapability();
		return modsDeveloperMode.listen();
	});
	function handleKeydown(event: KeyboardEvent) {
		if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
		const target = event.target as HTMLElement;
		if (target.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"], [role="listbox"]')) return;
		if (event.key === '/') { event.preventDefault(); searchInput?.focus(); }
		if (event.key === 'Escape') { event.preventDefault(); void goto(localPath('app')); }
	}
</script>

<svelte:window onkeydown={handleKeydown} />

<div class="settings-layout">
	<aside class="sidebar">
		<ZQuarter corner="bl" radius={150} innerRadius={104} />
		<a class="sidebar-brand" href={localPath('app')} aria-label="Modora home">
			<Icon name="chevron-left" size={16} />
			<span>Modora</span>
		</a>
		<div class="settings-search">
			<Icon name="search" size={16} />
			<input bind:this={searchInput} bind:value={query} placeholder="Search settings" aria-label="Search settings"
				onkeydown={(event) => { if (event.key === 'Escape') { event.preventDefault(); query = ''; searchInput.blur(); } }} />
			<kbd>/</kbd>
		</div>
		<div class="rail-heading" aria-hidden="true">Settings</div>
		<nav class="nav" aria-label="Settings">
			{#each filteredItems as item}
				<a href={item.href} aria-label={item.label} title={item.label}
					aria-current={$page.url.pathname === item.href ? 'page' : undefined}
					class="nav-item">
					<span class="z-num" aria-hidden="true">
						{String(navItems.indexOf(item) + 1).padStart(2, '0')}
					</span>
					<span>{item.label}</span>
				</a>
			{:else}
				<p class="search-empty" role="status">No matching settings</p>
			{/each}
		</nav>
	</aside>
	<main class="content">
		<header class="settings-topbar" aria-label="Settings breadcrumb">
			<span class="settings-location">Settings / <strong>{currentPage}</strong></span>
			<a href={localPath('app')} class="back-button z-btn z-btn--small" aria-label="Back">
				<span aria-hidden="true">←</span><span>Back to companion</span><kbd>esc</kbd>
			</a>
		</header>
		<div class="settings-content">{@render children()}</div>
	</main>
</div>

<style>
	.settings-layout { display: flex; height: 100%; min-height: 0; overflow: hidden; background: var(--color-bg); }
	.sidebar {
		position: relative;
		isolation: isolate;
		width: 208px;
		flex: none;
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 16px 12px;
		background: var(--z-side);
		border-right: var(--z-stroke-width) solid var(--z-ink);
	}
	.sidebar :global(.z-quarter) { z-index: -1; }
	.sidebar-brand {
		display: flex; align-items: center; gap: 8px; align-self: flex-start;
		padding: 4px; color: var(--color-text); font-size: 14px; font-weight: 600; text-decoration: none;
	}
	.rail-heading {
		padding-inline: 6px;
		color: var(--color-text-muted);
		font: 800 11px/1.3 var(--font-display);
		text-transform: uppercase;
	}
	.settings-search {
		display: flex; align-items: center; gap: 8px;
		padding: 4px 8px; min-height: 32px;
		border: var(--z-stroke-width) solid var(--z-ink);
		background: var(--z-hi); color: var(--color-text-muted);
	}
	.settings-search input { min-width: 0; width: 100%; border: 0; background: transparent; font: 500 13px/1.3 var(--font-display); color: var(--color-text); outline: none; }
	.settings-search:focus-within {
		outline: var(--z-focus-width) solid var(--color-focus);
		outline-offset: var(--z-focus-offset);
	}
	.settings-search input::placeholder { color: var(--color-text-muted); }
	kbd { font: 600 11px/1.3 var(--font-display); color: var(--color-text-muted); }
	/* Inset the scroller so keyboard rings and raised shadows aren't clipped. */
	.nav { display: flex; flex-direction: column; gap: 8px; overflow: auto; margin: -6px; padding: 6px; }
	.nav-item {
		flex: none; display: flex; align-items: center; gap: 8px;
		min-height: 34px; padding: 3px 6px; border: var(--z-stroke-width) solid transparent;
		color: var(--color-text); font: 500 14px/1.3 var(--font-ui);
		white-space: nowrap; text-decoration: none;
	}
	.nav-item:not([aria-current]):hover { background: var(--z-hi); }
	.nav-item[aria-current='page'] .z-num {
		background: var(--color-signal);
		color: var(--color-on-signal);
	}
	.nav-item[aria-current='page'] {
		background: var(--color-signal);
		border-color: var(--z-ink);
		box-shadow: var(--z-shadow-raised);
		color: var(--color-on-signal);
		font-weight: 700;
	}
	.search-empty { font-size: 13px; color: var(--color-text-muted); padding: 8px 6px; }
	.content { flex: 1; min-width: 0; min-height: 0; overflow: hidden; display: flex; flex-direction: column; }
	.settings-topbar {
		flex: none; display: flex; align-items: center; justify-content: space-between;
		gap: 12px; padding: 12px 22px 0;
	}
	.settings-location { color: var(--color-text-muted); font-size: 13px; }
	.back-button { gap: 8px; text-decoration: none; white-space: nowrap; }
	.settings-content {
		flex: 1; min-height: 0; min-width: 0; display: flex; flex-direction: column;
		padding: 20px 22px 36px;
	}
	@media (max-width: 767px) {
		.settings-layout { flex-direction: column; }
		.sidebar { width: 100%; padding: 8px 12px; border-right: 0; border-bottom: var(--z-stroke-width) solid var(--z-ink); overflow: hidden; }
		.sidebar-brand { min-height: 32px; }
		.settings-search { position: absolute; top: 8px; right: 12px; width: min(210px, 58vw); }
		.settings-search input { font-size: 16px; }
		.nav { flex-direction: row; scrollbar-width: none; }
		.nav-item { min-height: 44px; }
		.back-button { display: none; }
		.settings-topbar { padding-inline: 16px; }
		.settings-content { padding: 8px 16px calc(16px + env(safe-area-inset-bottom, 0px)); }
	}
</style>
