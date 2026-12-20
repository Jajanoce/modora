<script lang="ts">
	import { arcSegments } from './geometry.ts';

	let { value, active, compact = false }: { value: number; active: boolean; compact?: boolean } = $props();
	const segments = $derived(arcSegments(value, active));
</script>

<svg width="200" height="200" viewBox="0 0 200 200" aria-hidden="true" focusable="false"
	fill="none" stroke-width={compact ? 14 : 16}>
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
