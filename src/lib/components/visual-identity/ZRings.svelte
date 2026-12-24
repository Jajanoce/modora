<script lang="ts">
	import { ringGeometry } from './geometry.ts';

	let { corner = 'bl', count, step, alpha = 0.22 }: {
		corner?: 'tl' | 'tr' | 'bl' | 'br';
		count: number;
		step: number;
		alpha?: number;
	} = $props();
	const geometry = $derived(ringGeometry(count, step));
</script>

<svg
	class="z-deco z-deco--{corner} z-rings"
	width={geometry.size}
	height={geometry.size}
	viewBox="0 0 {geometry.size} {geometry.size}"
	stroke-opacity={alpha}
	aria-hidden="true"
	focusable="false"
>
	{#each geometry.radii as radius}
		<circle cx="0" cy="0" r={radius} />
	{/each}
</svg>
