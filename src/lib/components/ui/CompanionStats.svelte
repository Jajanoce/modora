<script lang="ts">
	import { Popover } from 'bits-ui';
	import Icon from './Icon.svelte';
	import CompanionStateSummary from './CompanionStateSummary.svelte';
	import { characterStore } from '$lib/stores/character.svelte';
	import { displayStore } from '$lib/stores/display.svelte';
	import { photomodeStore } from '$lib/stores/photomode.svelte';
	import { localPath } from '$lib/config/links';
	let { onOpenSettings }: { onOpenSettings?: () => void } = $props();
	let open = $state(false);
	let content = $state<HTMLDivElement | null>(null);
	let trigger = $state<HTMLButtonElement | null>(null);
	let restoreTriggerFocus = false;
	const mood = $derived(characterStore.moodInfo);
	$effect(() => {
		void displayStore.chatDisplayMode;
		void photomodeStore.active;
		open = false;
	});
</script>

<Popover.Root bind:open>
	<Popover.Trigger bind:ref={trigger} class="companion-stats-trigger z-chip" aria-label="Companion stats" title="Companion stats">
		<span class="z-chip__indicator" aria-hidden="true"></span>
		<span class="mood-icon"><Icon name={mood.icon} size={15} /></span>
		<span class="trigger-name">{characterStore.state.name}</span>
		<Icon name={open ? 'chevron-down' : 'chevron-up'} size={12} />
	</Popover.Trigger>
	<Popover.Portal>
		<Popover.Content class="companion-stats-popover z-card" role="dialog" aria-label="Companion stats"
			side="top" align="start" sideOffset={10} collisionPadding={12} bind:ref={content}
			onEscapeKeydown={() => (restoreTriggerFocus = true)}
			onCloseAutoFocus={(event) => {
				if (restoreTriggerFocus) { event.preventDefault(); trigger?.focus({ preventScroll: true }); restoreTriggerFocus = false; }
			}}
			onOpenAutoFocus={(event) => { event.preventDefault(); content?.focus(); }}>
			<header class="stats-header z-card__heading">
				<div><h3>{characterStore.state.name}</h3><p>Companion state</p></div>
				<Popover.Close class="stats-close z-btn" aria-label="Close companion stats"><Icon name="x" size={16} /></Popover.Close>
			</header>
			<!-- svelte-ignore a11y_no_noninteractive_tabindex (This region must scroll with a keyboard on short screens.) -->
			<div class="stats-body z-card__body" tabindex="0" role="region" aria-label="Stats details"><CompanionStateSummary /></div>
			<footer><a href={localPath('app', '/settings/persona?view=state')}
				onclick={(event) => { open = false; if (onOpenSettings) { event.preventDefault(); onOpenSettings(); } }}>
				Character settings <Icon name="arrow-right" size={14} />
			</a></footer>
		</Popover.Content>
	</Popover.Portal>
</Popover.Root>

<style>
	:global(.companion-stats-trigger) { gap: 6px; min-width: 0; max-width: 100%; height: 34px; padding: 0 8px; }
	:global(.companion-stats-trigger:hover) { background: var(--z-paper); }
	:global(.companion-stats-trigger[data-state='open']) { background: var(--color-action); color: var(--color-on-action); }
	:global(.companion-stats-trigger[data-state='open'] .z-chip__indicator) { background: currentColor; }
	.trigger-name { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
	.mood-icon { display: flex; flex-shrink: 0; }
	:global(.companion-stats-trigger > svg) { flex-shrink: 0; }
	:global(.companion-stats-popover.z-card) { z-index: 1300; display: flex; flex-direction: column; width: min(344px, calc(100vw - 24px)); max-height: min(560px, 75dvh, var(--bits-popover-content-available-height)); padding: 0; border-width: 1px; border-color: var(--edge); backdrop-filter: none; -webkit-backdrop-filter: none; }
	.stats-header { flex-shrink: 0; align-items: flex-start; justify-content: space-between; gap: 10px; padding: 14px 14px 10px; border-bottom: 1px solid var(--hairline); }
	.stats-header > div { min-width: 0; }
	.stats-header h3 { margin: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: var(--ink); font: 700 16px/1.2 var(--font-ui); letter-spacing: -0.01em; text-transform: none; }
	.stats-header p { margin: 3px 0 0; color: var(--ink-3); font-family: var(--font-mono); font-size: 9.5px; letter-spacing: 0.14em; text-transform: uppercase; }
	:global(.companion-stats-popover .stats-close.z-btn) { flex: none; width: 34px; height: 34px; min-height: 34px; padding: 0; border: 1px solid var(--in-edge); border-radius: 0; background: transparent; color: var(--ink-3); box-shadow: none; }
	:global(.companion-stats-popover .stats-close.z-btn:hover) { background: var(--l3); color: var(--ink); }
	:global(.companion-stats-popover .stats-close.z-btn:active) { transform: none; }
	.stats-body { min-height: 0; overflow-y: auto; overscroll-behavior: contain; margin: 0; padding: 12px 14px 14px; }
	.stats-body:focus-visible { outline: var(--z-focus-width) solid var(--color-focus); outline-offset: var(--z-focus-offset); }
	footer { position: relative; z-index: 1; flex-shrink: 0; display: flex; justify-content: flex-end; padding: 10px 14px 13px; border-top: 1px solid var(--hairline); }
	footer a { display: inline-flex; align-items: center; gap: 6px; padding: 0; border: 0; background: transparent; color: var(--signal-text); font-family: var(--font-mono); font-size: 10.5px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; text-decoration: none; }
	footer a:hover { color: var(--ink); text-decoration: none; }

	/* Popover-only V3.2 stats sections; the persona Settings consumer keeps its styles. */
	:global(html:has(.app, .overlay-app) .companion-stats-popover .companion-state-summary) { display: flex; flex-direction: column; gap: 14px; }
	:global(html:has(.app, .overlay-app) .companion-stats-popover .companion-state-summary section) { padding: 0; border-top: 0; }
	:global(html:has(.app, .overlay-app) .companion-stats-popover .companion-state-summary section + section) { border-top: 0; }
	:global(html:has(.app, .overlay-app) .companion-stats-popover .companion-state-summary h4) { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 0 0 8px; color: var(--ink-3); font: 700 var(--fs-label)/1.3 var(--font-mono); letter-spacing: 0.14em; }
	:global(html:has(.app, .overlay-app) .companion-stats-popover .companion-state-summary .section-heading) { margin-bottom: 8px; }
	:global(html:has(.app, .overlay-app) .companion-stats-popover .companion-state-summary .section-heading h4) { margin: 0; }
	:global(html:has(.app, .overlay-app) .companion-stats-popover .companion-state-summary .section-description),
	:global(html:has(.app, .overlay-app) .companion-stats-popover .companion-state-summary .mood-cause) { margin: 0 0 10px; color: var(--ink-3); font-size: var(--fs-desc); line-height: 1.45; }
	:global(html:has(.app, .overlay-app) .companion-stats-popover .companion-state-summary .mood-summary) { align-items: flex-start; gap: 10px; margin: 0 0 10px; }
	:global(html:has(.app, .overlay-app) .companion-stats-popover .companion-state-summary .mood-symbol) { width: 30px; height: 30px; border: 1px solid var(--in-edge); border-radius: 0; background: var(--l3); box-shadow: none; color: var(--signal-text) !important; }
	:global(html:has(.app, .overlay-app) .companion-stats-popover .companion-state-summary .mood-symbol svg) { width: 18px; height: 18px; }
	:global(html:has(.app, .overlay-app) .companion-stats-popover .companion-state-summary .mood-summary strong) { display: block; color: var(--ink); font: 600 var(--fs-row)/1.35 var(--font-ui); }
	:global(html:has(.app, .overlay-app) .companion-stats-popover .companion-state-summary .mood-summary p) { margin: 1px 0 0; color: var(--ink-3); font-size: var(--fs-desc); line-height: 1.45; }
	:global(html:has(.app, .overlay-app) .companion-stats-popover .companion-state-summary .z-meter-cell) { border-color: var(--in-edge); }
	:global(html:has(.app, .overlay-app) .companion-stats-popover .companion-state-summary .stage-name) { display: inline-block; padding: 3px 7px; border: 1px solid var(--signal); border-radius: 0; background: var(--l3); box-shadow: none; color: var(--signal-text); font: 400 9.5px/1.3 var(--font-mono); letter-spacing: 0.1em; white-space: nowrap; }
	:global(html:has(.app, .overlay-app) .companion-stats-popover .companion-state-summary .metric) { grid-template-columns: 96px max-content minmax(0, 1fr); gap: 10px; }
	:global(html:has(.app, .overlay-app) .companion-stats-popover .companion-state-summary .metric dd) { color: var(--ink); font-family: var(--font-mono); font-size: 11px; }
	:global(html:has(.app, .overlay-app) .companion-stats-popover .companion-state-summary .activity) { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin: 0; }
	:global(html:has(.app, .overlay-app) .companion-stats-popover .companion-state-summary .activity > div) { display: flex; flex-direction: column; gap: 3px; padding: 10px 12px; border: 1px solid var(--in-edge); background: var(--l3); box-shadow: var(--sh-seg); }
	:global(html:has(.app, .overlay-app) .companion-stats-popover .companion-state-summary .activity dt) { color: var(--ink-3); font: 700 9.5px/1.3 var(--font-mono); letter-spacing: 0.14em; }
	:global(html:has(.app, .overlay-app) .companion-stats-popover .companion-state-summary .activity dd) { margin: 0; color: var(--ink); font: 600 var(--fs-row)/1.35 var(--font-ui); }
	@media (pointer: coarse) { :global(.companion-stats-trigger), :global(.companion-stats-popover .stats-close) { min-height: 44px; } :global(.companion-stats-popover .stats-close) { min-width: 44px; } }
</style>
