<script lang="ts">
	import { Icon } from '$lib/components/ui';

	interface Props {
		onNext: () => void;
	}

	let { onNext }: Props = $props();
</script>

<div class="ob-step welcome-step">
	<div class="ob-hero ob-welcome">
		<img src="/brand-assets/logo.svg" alt="Modora" class="ob-banner logo-day" />
		<img src="/brand-assets/logo-dark.svg" alt="Modora" class="ob-banner logo-night" />
		<div class="ob-hero-copy">
			<h3>A few gentle steps to bring your companion to life.</h3>
		</div>
	</div>
	<div class="ob-actions ob-welcome-actions">
		<div class="right">
			<button class="btn btn-primary" onclick={onNext}><span>Get started</span><Icon name="arrow-right" size={14} /></button>
		</div>
	</div>
</div>
