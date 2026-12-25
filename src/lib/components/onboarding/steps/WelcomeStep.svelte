<script lang="ts">
	interface Props {
		onNext: () => void;
	}

	let { onNext }: Props = $props();
</script>

<div class="ob-step ob-step--center welcome-step">
	<div class="logo-container">
		<img src="/brand-assets/logo.svg" alt="Modora" class="logo logo-day" />
		<img src="/brand-assets/logo-dark.svg" alt="" aria-hidden="true" class="logo logo-night" />
	</div>

	<p class="ob-subtitle">A few gentle steps to bring your companion to life.</p>

	<button class="btn btn-primary btn-lg btn-block" onclick={onNext}>
		Get started
	</button>
	</div>

<style>
	.welcome-step {
		padding-top: 2rem;
	}

	.logo-container {
		display: flex;
		justify-content: center;
	}

	.logo {
		height: 88px;
		width: auto;
		max-width: 100%;
		object-fit: contain;
	}

	/* Day lockup on light backgrounds, night lockup on dark ones */
	.logo-night {
		display: none;
	}

	:global(html.dark) .logo-day {
		display: none;
	}

	:global(html.dark) .logo-night {
		display: block;
	}
</style>
