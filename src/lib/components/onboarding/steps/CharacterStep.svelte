<script lang="ts">
	import { Icon } from '$lib/components/ui';

	interface Props {
		name: string;
		systemPrompt: string;
		onNameChange: (name: string) => void;
		onSystemPromptChange: (prompt: string) => void;
		onNext: () => void;
		onBack: () => void;
	}

	let { name, systemPrompt, onNameChange, onSystemPromptChange, onNext, onBack }: Props = $props();

	const isValid = $derived(name.trim().length > 0);
</script>

<div class="ob-step character-step">
	<h2 class="ob-title" tabindex="-1">Name your companion</h2>
	<p class="ob-lead">Give your AI companion a name and a personality.</p>

	<div class="field-group">
		<label for="name" class="field-label">Name</label>
		<input id="name" type="text" class="sq-input" value={name} oninput={(e) => onNameChange(e.currentTarget.value)}
			placeholder="Enter a name..." autocomplete="off" spellcheck="false" />
	</div>
	<details class="adv-details"><summary>Personalize their personality</summary>
		<div class="adv-body">
			<div class="field-group">
				<label for="personality" class="field-label">Core personality</label>
				<textarea id="personality" class="sq-textarea" value={systemPrompt} rows="5"
					oninput={(e) => onSystemPromptChange(e.currentTarget.value)}
					placeholder="Describe their personality, speaking style, background..."
				></textarea>
				<p class="field-hint">This shapes how your companion talks and behaves.</p>
			</div>
		</div>
	</details>
	<div class="ob-actions">
		<button class="btn btn-secondary" onclick={onBack}><Icon name="chevron-left" size={16} /> Back</button>
		<div class="right">
			<button class="btn btn-primary" onclick={onNext} disabled={!isValid}>Next <Icon name="chevron-right" size={16} /></button>
		</div>
	</div>
</div>
