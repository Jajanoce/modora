<script lang="ts">
	let { size = 52 }: { size?: 52 | 34 | 26 } = $props();
</script>

<span class="z-hanko" style:--hanko-size="{size}px" aria-hidden="true">
	<img src="/brand-assets/hanko-day-32.svg" width={size} height={size} alt="" />
	<img src="/brand-assets/hanko-night-32.svg" width={size} height={size} alt="" />
</span>

<style>
	.z-hanko {
		display: block;
		width: max-content;
		padding: calc(var(--hanko-size) / 8);
		background: var(--z-stage);
		border: 2px solid var(--z-ink);
		box-shadow: 3px 3px 0 var(--z-shadow);
		pointer-events: none;
	}

	img { width: var(--hanko-size); height: var(--hanko-size); }
	img + img, :global(html.dark) img:first-child { display: none; }
	:global(html.dark) img + img { display: block; }
</style>
