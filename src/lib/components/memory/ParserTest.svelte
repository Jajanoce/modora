<script lang="ts">
	import { Button } from '$lib/components/ui';
	import { parseResponse, extractPotentialFacts } from '$lib/ai/response-parser';
	import { characterStore } from '$lib/stores/character.svelte';

	let message = $state('I enjoy hiking.');
	const firstSample =
		'That sounds fun!\n```json\n{"mood_change":{"emotion":"happy","intensity_delta":5},"new_memory":"The user enjoys hiking."}\n```';
	let response = $state(firstSample);
	let result = $state('');
	const samples = [
		{ label: 'Memory and mood', text: firstSample },
		{ label: 'Plain dialogue', text: 'Tell me more about your day.' },
		{ label: 'Malformed state', text: 'Hello!\n```json\n{"mood_change":\n```' }
	];
	function parse() {
		try {
			const parsed = parseResponse(response, characterStore.name);
			result = JSON.stringify(
				{ ...parsed, potentialFacts: extractPotentialFacts(parsed.dialogue, message) },
				null,
				2
			);
		} catch {
			result = 'This sample could not be parsed.';
		}
	}
</script>

<div class="parser-test">
	<p class="hint">
		Try sample responses without changing your memories or character. Nothing here calls an AI
		provider.
	</p>
	<div class="samples">
		{#each samples as sample}<Button
				variant="secondary"
				size="sm"
				onclick={() => {
					response = sample.text;
					result = '';
				}}>{sample.label}</Button
			>{/each}
	</div>
	<label
		>User message<textarea class="settings-field" bind:value={message} maxlength={2000} rows={2}
		></textarea></label
	>
	<label
		>Raw model response<textarea
			class="settings-field"
			bind:value={response}
			maxlength={20000}
			rows={7}></textarea></label
	>
	<Button onclick={parse}>Parse sample</Button>
	{#if result}<pre aria-label="Parser result">{result}</pre>{/if}
</div>

<style>
	.parser-test { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
	.hint { margin: 0; color: var(--ink-3); font-size: 12.5px; line-height: 1.5; }
	.samples { display: flex; flex-wrap: wrap; gap: 8px; }
	.parser-test label { display: flex; flex-direction: column; gap: 7px; margin: 0; color: var(--ink-3); font: 400 10px/1.3 var(--font-display); letter-spacing: 0.15em; text-transform: uppercase; }
	.parser-test > :global(.btn) { align-self: flex-start; }
	.parser-test pre {
		margin: 0; padding: 12px; white-space: pre-wrap; overflow-wrap: anywhere; overflow: auto; max-height: 320px;
		border: 1px solid var(--hairline); border-left: 3px solid var(--color-signal); border-radius: 0;
		background: var(--l1); color: var(--ink); font: 400 11.5px/1.5 var(--font-display);
	}
</style>
