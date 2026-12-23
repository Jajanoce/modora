<script lang="ts">
	import { Icon } from '$lib/components/ui';

	interface Props {
		onNext: () => void;
	}

	let { onNext }: Props = $props();
</script>

<div class="ob-step welcome-step">
	<div class="ob-hero">
		<div class="ob-hero-logo">
			<img src="/brand-assets/logo.svg" alt="Modora" class="ob-logo-day" />
			<img src="/brand-assets/logo-dark.svg" alt="" aria-hidden="true" class="ob-logo-night" />
		</div>
		<div class="ob-hero-copy">
			<div class="brand"><i></i><span>MODORA</span></div>
			<h3>A few gentle steps to bring your companion to life.</h3>
		</div>
	</div>
	<div class="ob-actions">
		<span></span>
		<div class="right">
			<button class="btn btn-primary" onclick={onNext}><span>Get started</span><Icon name="arrow-right" size={14} /></button>
		</div>
	</div>
</div>
