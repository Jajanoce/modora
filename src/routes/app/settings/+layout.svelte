<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import './settings-page.css';
	import { page } from '$app/stores';
	import * as m from '$lib/paraglide/messages';
	import SettingsTones from '$lib/components/visual-identity/SettingsTones.svelte';
	import { localPath } from '$lib/config/links';
	import { modsDeveloperMode } from '$lib/stores/mods-developer-mode.svelte';
	import { mcpStore } from '$lib/stores/mcp.svelte';

	let { children } = $props();
	let query = $state('');
	let searchInput = $state<HTMLInputElement>();
	const navItems = $derived([
		{ href: localPath('app', '/settings/persona'), label: 'Character', keywords: 'avatar personality name companion mode system prompt instructions' },
		{ href: localPath('app', '/settings/display'), label: 'Display', keywords: 'appearance theme light dark chat typing screen awake layout' },
		{ href: localPath('app', '/settings/animations'), label: 'Animations', keywords: 'vrma emote gesture upload motion library idle thinking' },
		{ href: localPath('app', '/settings/llm'), label: 'LLM Model', keywords: 'ai provider api model language context vision image photo' },
		{ href: localPath('app', '/settings/tts'), label: 'TTS', keywords: 'speech voice audio omnivoice elevenlabs fish audio' },
		{ href: localPath('app', '/settings/stt'), label: 'STT', keywords: 'microphone transcription speech recognition timeout whisper' },
		{ href: localPath('app', '/settings/mcp'), label: 'MCP', keywords: 'servers tools integrations', hidden: mcpStore.capability === 'none' },
		{ href: localPath('app', '/settings/memory'), label: 'Memory', keywords: 'facts relationship memories graph' },
		{ href: localPath('app', '/settings/data'), label: 'Data', keywords: 'export import backup save' },
		{ href: localPath('app', '/settings/developer'), label: 'Developer', keywords: 'debug logs reset diagnostics' },
		{ href: localPath('app', '/settings/mods'), label: 'Mods', keywords: 'mods packages', hidden: !modsDeveloperMode.enabled }
	].map((item, index) => ({ ...item, ordinal: String(index + 1).padStart(2, '0') })));
	const filteredItems = $derived(navItems.filter(item => !item.hidden && `${item.label} ${item.keywords}`.toLowerCase().includes(query.trim().toLowerCase())));
	const currentPage = $derived(navItems.find(item => item.href === $page.url.pathname)?.label);
	const modScreenView = $derived(/^\/app\/settings\/mods\/[^/]+\/?$/.test($page.url.pathname));

	onMount(() => {
		if (mcpStore.capability === 'unknown') void mcpStore.detectCapability();
		return modsDeveloperMode.listen();
	});
	function handleKeydown(event: KeyboardEvent) {
		if (modScreenView || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
		const target = event.target as HTMLElement;
		if (target.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"], [role="listbox"]')) return;
		if (event.key === '/') { event.preventDefault(); searchInput?.focus(); }
		if (event.key === 'Escape') { event.preventDefault(); void goto(localPath('app')); }
	}
</script>

<svelte:window onkeydown={handleKeydown} />

{#if modScreenView}
	{@render children()}
{:else}
<div class="settings-layout">
	<aside class="sidebar">
		<SettingsTones surface="sidebar" />
		<div class="rail-top">
			<a href={localPath('app')} class="back-button z-btn z-btn--small">
				<span><span aria-hidden="true">←</span>{m.settings_back()}</span><kbd aria-hidden="true">esc</kbd>
			</a>
		</div>
		<div class="settings-search">
			<input bind:this={searchInput} bind:value={query} placeholder="Search settings" aria-label="Search settings"
				onkeydown={(event) => { if (event.key === 'Escape') { event.preventDefault(); query = ''; searchInput?.blur(); } }} />
			<kbd>/</kbd>
		</div>
		<div class="rail-heading" aria-hidden="true">Settings</div>
		<nav class="nav" aria-label="Settings">
			{#each filteredItems as item (item.href)}
				<a href={item.href} aria-label={item.label} title={item.label}
					aria-current={$page.url.pathname === item.href ? 'page' : undefined}
					class="nav-item">
					<span class="z-num" aria-hidden="true">{item.ordinal}</span>
					<span>{item.label}</span>
				</a>
			{:else}
				<p class="search-empty" role="status">No matching settings</p>
			{/each}
		</nav>
		<div class="rail-footer" aria-hidden="true">
			<span>C · SEÑAL / V3</span>
			<span class="rail-glyph">
				{#each Array(9) as _, index}<span class:lit={index === 2 || index === 6}></span>{/each}
			</span>
		</div>
	</aside>
	<main class="content">
		<SettingsTones surface="canvas" />
		<header class="settings-topbar" aria-label="Settings breadcrumb">
			<span class="settings-location">Settings{#if currentPage}{' '}<span aria-hidden="true">/</span>{' '}<strong>{currentPage}</strong>{/if}</span>
			<div class="rail-tools" aria-hidden="true">
				<span class="rail-tag">SEÑAL / V3</span>
			</div>
		</header>
		<div class="settings-content">{@render children()}</div>
	</main>
</div>
{/if}

<style>
	.settings-layout {
		display: flex; width: 100%; height: 100%; min-height: 0; overflow: hidden;
		background: var(--color-bg); transition: background .18s ease;
	}
	.sidebar {
		position: relative;
		isolation: isolate;
		width: var(--sidebar-w);
		flex: none;
		display: flex;
		flex-direction: column;
		overflow: hidden;
		user-select: none;
		background: var(--z-side);
		border-right: 1px solid var(--hairline);
		transition: background .18s ease;
	}
	.rail-top {
		display: flex; align-items: center; justify-content: space-between;
		height: 68px; padding: 0 22px 0 14px; flex: none;
		border-bottom: 1px solid var(--hairline);
	}
	.back-button {
		width: 100%; height: 36px; min-height: 34px; padding: 0 12px; gap: 12px;
		align-items: center; justify-content: space-between;
		border: 1px solid var(--btn-edge); color: var(--ink-2);
		font-size: 12px; font-weight: 400; text-decoration: none; white-space: nowrap;
	}
	.back-button > span { display: flex; align-items: center; gap: 6px; }
	.back-button:hover:not(:disabled) { background: var(--l4); color: var(--ink); text-decoration: none; }
	.rail-heading {
		padding: 14px 18px 8px;
		color: var(--ink-3);
		font: 10px/1.3 var(--font-display);
		font-weight: inherit;
		letter-spacing: .16em; text-transform: uppercase;
	}
	.settings-search {
		display: flex; align-items: center; justify-content: space-between;
		margin: 14px 16px 4px; padding: 0;
		border: 1px solid var(--in-edge); background: var(--l2);
		color: var(--ink-3); font-size: 12.5px;
		/* Keep the focus ring immediate despite the app-wide reduced-motion transition clamp. */
		transition: none;
	}
	.settings-search input {
		flex: 1; min-width: 0; width: 100%; border: 0; background: transparent; outline: none;
		padding: 8px 10px; font: 400 12.5px/1.3 var(--font-ui); color: var(--ink);
	}
	.settings-search:focus-within {
		border-color: var(--color-signal);
		outline: var(--z-focus-width) solid var(--color-focus);
		outline-offset: var(--z-focus-offset);
	}
	.settings-search input::placeholder { color: var(--ink-3); }
	.settings-search kbd { margin-right: 8px; }
	kbd {
		font: 600 10px/1 var(--font-display); color: var(--ink-2);
		padding: 3px 6px; background: var(--l3); border: 1px solid var(--in-edge);
	}
	/* Inset the scroller so keyboard rings and raised shadows aren't clipped. */
	.nav { display: flex; flex-direction: column; gap: 8px; overflow: auto; margin-top: -6px; padding: 6px 18px 6px 14px; }
	.nav-item {
		flex: none; display: flex; align-items: center; gap: 12px;
		min-height: 38px; padding: 9px 12px; border: 1px solid transparent;
		background: transparent; color: var(--ink-2);
		font: 500 13px/1.35 var(--font-ui); white-space: nowrap; text-decoration: none;
		transition: background .1s ease, color .1s ease;
	}
	.nav-item:not([aria-current]):hover { background: var(--l3); color: var(--ink); }
	.nav-item .z-num {
		width: 16px; min-width: 16px; flex: none; justify-content: start; padding: 0; border: 0; background: none;
		color: var(--ink-3); font-family: var(--font-display); font-size: 10px; font-weight: inherit;
		line-height: 1.3; letter-spacing: .06em;
	}
	.nav-item[aria-current='page'] {
		background: var(--color-signal);
		border-color: var(--act-edge);
		box-shadow: var(--sh-act);
		color: var(--color-on-signal);
		font-weight: 700;
	}
	.nav-item[aria-current='page'] .z-num { color: var(--color-on-signal); }
	.search-empty { font-size: 12px; color: var(--ink-3); padding: 8px 14px; }
	.rail-footer {
		margin-top: auto; padding: 16px 18px;
		display: flex; align-items: flex-end; justify-content: space-between;
		color: var(--ink-3); font: 400 9.5px/1.3 var(--font-display); letter-spacing: .14em;
		position: relative; z-index: 1;
	}
	.rail-glyph { display: grid; grid-template-columns: repeat(3, 4px); gap: 3px; }
	.rail-glyph span { width: 4px; height: 4px; background: var(--ink-3); opacity: .55; }
	.rail-glyph .lit { background: var(--color-signal); opacity: 1; }
	.content {
		position: relative; isolation: isolate; flex: 1; min-width: 0; min-height: 0;
		overflow: hidden; display: flex; flex-direction: column;
		background: var(--color-bg); transition: background .18s ease;
	}
	.settings-topbar {
		position: sticky; top: 0; z-index: 6; flex: none;
		display: flex; align-items: center; justify-content: space-between; gap: 16px;
		width: 100%; height: 68px; padding: 0 36px;
		border-bottom: 1px solid var(--hairline); background: var(--color-bg);
		transition: background .18s ease;
	}
	.settings-location {
		display: flex; align-items: center; gap: 8px; color: var(--ink-3);
		font: 400 10.5px/1.3 var(--font-display); letter-spacing: .16em; text-transform: uppercase;
	}
	.settings-location strong { color: var(--ink); font-weight: 700; }
	.rail-tools { display: flex; align-items: center; gap: 10px; }
	.rail-tag {
		font-family: var(--font-display); font-size: 9.5px; letter-spacing: .12em;
		color: var(--ink-3); border: 1px solid var(--in-edge); padding: 5px 8px; white-space: nowrap;
	}
	.settings-content {
		flex: 1; min-height: 0; min-width: 0; display: flex; flex-direction: column;
	}
	@media (max-width: 767px) {
		.settings-layout { flex-direction: column; }
		.sidebar { width: 100%; border-right: 0; border-bottom: 1px solid var(--hairline); overflow: hidden; }
		.rail-top { height: auto; padding: 10px 12px; }
		.settings-search { margin: 8px 12px 0; }
		.settings-search input { font-size: 16px; }
		.nav { flex-direction: row; scrollbar-width: none; }
		.nav-item { flex: none; min-height: 44px; }
		.rail-footer { display: none; }
		.settings-topbar { height: auto; padding: 12px 16px 10px; position: static; flex-wrap: wrap; }
	}
	@media (prefers-reduced-motion: reduce) {
		.settings-layout, .sidebar, .nav-item, .content, .settings-topbar { transition: none; }
	}
</style>
