<script lang="ts">
	let { surface }: { surface: 'sidebar' | 'canvas' } = $props();
	const geometry = {
		sidebar: {
			width: 236, height: 300, cx: 0, cy: 300, tone: 'sb',
			fills: [262, 196, 134, 76], rings: [196, 134, 76],
			arc: 'M 0 118 A 182 182 0 0 1 128 300', opacity: '.55', x: 124, y: 296, markHeight: 4
		},
		canvas: {
			width: 780, height: 780, cx: 740, cy: 740, tone: 'cv',
			fills: [600, 470, 350, 235, 125], rings: [600, 470, 350, 235],
			arc: 'M 715 451 A 290 290 0 0 0 451 715', opacity: '.6', x: 447, y: 711, markHeight: 8
		}
	};
	const motif = $derived(geometry[surface]);
</script>

<svg class="settings-tones settings-tones--{surface}" width={motif.width} height={motif.height}
	viewBox="0 0 {motif.width} {motif.height}" aria-hidden="true" focusable="false">
	{#each motif.fills as r, i (r)}
		<circle cx={motif.cx} cy={motif.cy} {r} fill="var(--{motif.tone}{i + 1})" />
	{/each}
	{#each motif.rings as r (r)}
		<circle cx={motif.cx} cy={motif.cy} {r} fill="none" stroke="var(--{motif.tone}-line)" stroke-width="1" />
	{/each}
	<path d={motif.arc} fill="none" stroke="var(--color-signal)" stroke-opacity={motif.opacity} stroke-width="1.5" />
	<rect x={motif.x} y={motif.y} width="8" height={motif.markHeight} fill="var(--color-signal)" fill-opacity=".7" />
</svg>

<style>
	.settings-tones { position: absolute; bottom: 0; z-index: -1; pointer-events: none; }
	.settings-tones--sidebar { left: 0; }
	.settings-tones--canvas { right: 0; }
</style>
