<script lang="ts">
	import { Popover } from 'bits-ui';
	import Icon from './Icon.svelte';
	import CompanionStateSummary from './CompanionStateSummary.svelte';
	import ZQuarter from '$lib/components/visual-identity/ZQuarter.svelte';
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
			<ZQuarter radius={64} innerRadius={42} hot />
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
	:global(.companion-stats-popover) { z-index: 1300; display: flex; flex-direction: column; width: min(360px, calc(100vw - 24px)); max-height: min(620px, var(--bits-popover-content-available-height)); padding: 10px; }
	.stats-header { flex-shrink: 0; justify-content: space-between; padding: 4px 6px 10px; border-bottom: 1px solid var(--z-ink); }
	.stats-header > div { min-width: 0; }
	h3 { margin: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font: 700 16px/1.2 var(--font-ui); text-transform: none; }
	.stats-header p { margin: 3px 0 0; }
	:global(.stats-close) { flex: none; width: 28px; height: 28px; padding: 0; }
	:global(.stats-close:hover) { background: var(--z-hi); }
	.stats-body { min-height: 0; overflow-y: auto; overscroll-behavior: contain; margin: 7px 0; padding: 0 6px; }
	.stats-body:focus-visible { outline: var(--z-focus-width) solid var(--color-focus); outline-offset: var(--z-focus-offset); }
	footer { position: relative; flex-shrink: 0; border-top: 1px solid var(--z-ink); }
	footer a { display: flex; align-items: center; justify-content: space-between; padding: 8px 6px; color: var(--color-text); text-decoration: none; font: 700 13px/1.3 var(--font-ui); }
	footer a:hover { text-decoration: underline; }
	@media (pointer: coarse) { :global(.companion-stats-trigger), :global(.stats-close) { min-height: 44px; } :global(.stats-close) { min-width: 44px; } }
</style>
