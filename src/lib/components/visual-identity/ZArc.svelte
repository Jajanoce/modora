<script lang="ts">
	import { ARC_COMPACT_STROKE, ARC_STROKE, ARC_VIEWBOX_SIZE, arcSegments } from './geometry.ts';

	let { value, active, compact = false }: { value: number; active: boolean; compact?: boolean } = $props();
	const segments = $derived(arcSegments(value, active));
</script>

<svg width={ARC_VIEWBOX_SIZE} height={ARC_VIEWBOX_SIZE} viewBox="0 0 {ARC_VIEWBOX_SIZE} {ARC_VIEWBOX_SIZE}" aria-hidden="true" focusable="false"
	fill="none" stroke-width={compact ? ARC_COMPACT_STROKE : ARC_STROKE}>
	{#each segments as { path, state } (path)}
		<path d={path} data-state={state} />
	{/each}
</svg>

<style>
	svg { display: block; max-width: 100%; height: auto; pointer-events: none; }
	path { stroke: var(--color-signal); }
	path[data-state="muted"], path[data-state="off"] { stroke: var(--color-text); }
	path[data-state="muted"] { stroke-opacity: 0.40; }
	path[data-state="off"] { stroke-opacity: 0.16; }
</style>
