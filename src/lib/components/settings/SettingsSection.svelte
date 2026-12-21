<script lang="ts">
	import type { Snippet } from 'svelte';
	let {
		title,
		description,
		children,
		actions,
		outlined = false,
		full = false
	}: {
		title: string;
		description?: string;
		children: Snippet;
		actions?: Snippet;
		outlined?: boolean;
		full?: boolean;
	} = $props();
</script>

<section class="settings-section" class:outlined data-span={full ? 'full' : undefined}>
	<header>
		<div>
			<h3>{title}</h3>
			{#if description}<p>{description}</p>{/if}
		</div>
		{@render actions?.()}
	</header>
	<div class="settings-group">{@render children()}</div>
</section>

<style>
	/* The V3 section presentation is the single source; sections only render in Settings. */
	.settings-section { flex-shrink: 0; min-width: 0; counter-increment: settings-card; }
	header { display: flex; align-items: center; flex-wrap: wrap; justify-content: space-between; gap: 12px; min-height: 28px; margin: 0 0 12px; padding-right: 5px; }
	h3 {
		display: flex; align-items: baseline; gap: 9px;
		margin: 0; color: var(--ink); font: 700 12px/1.3 var(--font-display);
		letter-spacing: .14em; text-transform: uppercase;
	}
	h3::before {
		content: counter(settings-card, decimal-leading-zero) / '';
		color: var(--color-signal-text); font-size: 11px; letter-spacing: .08em;
	}
	p { margin: 4px 0 0; color: var(--text-secondary); font-size: 13px; line-height: 1.45; }
	.settings-group {
		min-width: 0; border: var(--z-stroke-width) solid var(--edge); background: var(--l2);
		box-shadow: var(--sh-card); margin: 0 5px 5px 0; padding: 18px;
	}
</style>
