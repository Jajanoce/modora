<script lang="ts">
	import type { Snippet } from 'svelte';
	let {
		title,
		description,
		children,
		actions,
		outlined = false
	}: {
		title: string;
		description?: string;
		children: Snippet;
		actions?: Snippet;
		outlined?: boolean;
	} = $props();
</script>

<section class="settings-section" class:outlined>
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
	.settings-section { flex-shrink: 0; min-width: 0; }
	header { display: flex; align-items: center; flex-wrap: wrap; justify-content: space-between; gap: 12px; margin: 0 16px 12px; }
	h3 { margin: 0; color: var(--text-secondary); font-size: 14px; font-weight: 500; }
	p { margin: 4px 0 0; color: var(--text-secondary); font-size: 13px; line-height: 1.45; }
	.settings-group { min-width: 0; padding: 16px; border: 1px solid var(--border-subtle); border-radius: var(--radius-lg); background: var(--bg-primary); box-shadow: none; }
	.outlined header { margin-left: 0; }
	.outlined .settings-group { background: var(--bg-secondary); }
	@media (max-width: 640px) { header { margin-left: 12px; } .settings-group { padding: 12px; } }

	/* Only the Settings shell opts into the V3 section presentation. */
	:global(.settings-layout) .settings-section { counter-increment: settings-card; }
	:global(.settings-layout) header { min-height: 28px; margin: 0 0 12px; padding-right: 5px; }
	:global(.settings-layout) h3 {
		display: flex; align-items: baseline; gap: 9px;
		color: var(--ink); font: 700 12px/1.3 var(--font-display);
		letter-spacing: .14em; text-transform: uppercase;
	}
	:global(.settings-layout) h3::before {
		content: counter(settings-card, decimal-leading-zero) / '';
		color: var(--color-signal-text); font-size: 11px; letter-spacing: .08em;
	}
	:global(.settings-layout) .settings-section .settings-group {
		border: var(--z-stroke-width) solid var(--edge); background: var(--l2);
		box-shadow: var(--sh-card); margin: 0 5px 5px 0; padding: 18px;
	}
</style>
