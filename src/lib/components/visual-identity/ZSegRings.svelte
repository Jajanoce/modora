<script lang="ts">
	import { SEG_RING_SIZE, segmentedRings } from './geometry.ts';
</script>

<svg
	class="z-deco z-deco--tr z-seg-rings"
	width={SEG_RING_SIZE}
	height={SEG_RING_SIZE}
	viewBox="0 0 {SEG_RING_SIZE} {SEG_RING_SIZE}"
	fill="none"
	stroke="var(--z-ink)"
	stroke-opacity="0.30"
	aria-hidden="true"
	focusable="false"
>
	{#each segmentedRings() as { radius, stroke, arc, gap } (radius)}
		<circle cx="0" cy="0" r={radius} stroke-width={stroke} stroke-dasharray="{arc} {gap}" />
	{/each}
</svg>
