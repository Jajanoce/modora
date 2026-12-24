<script lang="ts">
	let { corner = 'tr', radius = 92, innerRadius, hot = false }: {
		corner?: 'tl' | 'tr' | 'bl' | 'br';
		radius?: number;
		innerRadius?: number;
		hot?: boolean;
	} = $props();
</script>

<svg
	class="z-deco z-deco--{corner} z-quarter"
	class:z-quarter--hot={hot}
	width={radius}
	height={radius}
	viewBox="0 0 {radius} {radius}"
	aria-hidden="true"
	focusable="false"
>
	<circle class="z-quarter__fill" cx="0" cy="0" r={radius} />
	<circle class="z-quarter__ring" cx="0" cy="0" r={innerRadius ?? radius * 0.67} />
</svg>
