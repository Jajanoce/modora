<script lang="ts">
	import { Icon } from '$lib/components/ui';
	import type { AppMode } from '$lib/types/character';

	interface Props {
		mode: AppMode;
		onModeChange: (mode: AppMode) => void;
		onNext: () => void;
		onBack: () => void;
	}

	let { mode, onModeChange, onNext, onBack }: Props = $props();

	const modes: Array<{ value: AppMode; title: string; description: string }> = [
		{ value: 'dating_sim', title: 'Dating sim', description: 'A relationship that grows over time: moods, events, and eight stages.' },
		{ value: 'companion', title: 'Companion', description: 'A friendly assistant for conversation and everyday help.' }
	];
</script>

<div class="ob-step mode-step">
	<h2 class="ob-title" tabindex="-1">Choose your mode</h2>
	<p class="ob-lead">You can change this anytime in settings.</p>
	<div class="ob-mode-cards">
		{#each modes as option (option.value)}
			<button type="button" class="ob-mode" class:active={mode === option.value} aria-pressed={mode === option.value} onclick={() => onModeChange(option.value)}>
				<span class="om-top"><span>{option.title}</span><span class="om-check"><Icon name="check" size={11} strokeWidth={2.6} /></span></span>
				<span class="om-desc">{option.description}</span>
			</button>
		{/each}
	</div>
	<div class="ob-actions">
		<button class="btn btn-secondary" onclick={onBack}><Icon name="chevron-left" size={16} /> Back</button>
		<div class="right">
			<button class="btn btn-primary" onclick={onNext}>Next <Icon name="chevron-right" size={16} /></button>
		</div>
	</div>
</div>
