<script lang="ts">
	let { corner = 'bl', count, step, alpha = 0.22 }: {
		corner?: 'tl' | 'tr' | 'bl' | 'br';
		count: number;
		step: number;
		alpha?: number;
	} = $props();
	let size = $derived(count * step + 1); // Include the outer half of the 2px stroke.
</script>

<svg
	class="z-deco z-deco--{corner} z-rings"
	width={size}
	height={size}
	viewBox="0 0 {size} {size}"
	stroke-opacity={alpha}
	aria-hidden="true"
	focusable="false"
>
	{#each Array.from({ length: count }) as _, i (i)}
		<circle cx="0" cy="0" r={(i + 1) * step} />
	{/each}
</svg>
