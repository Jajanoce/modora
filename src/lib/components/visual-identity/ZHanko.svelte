<span class="z-hanko" aria-hidden="true">
	<img src="/brand-assets/hanko-day-32.svg" width="52" height="52" alt="" />
	<img src="/brand-assets/hanko-night-32.svg" width="52" height="52" alt="" />
</span>

<style>
	.z-hanko {
		--hanko-size: 52px;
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
