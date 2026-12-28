<script lang="ts">
	import { Icon } from '$lib/components/ui';
	import ModalFrame from '$lib/components/ui/ModalFrame.svelte';
	import { cloneVoice, type OmniVoiceConnection } from '$lib/services/tts/omnivoice-client';

	interface Props {
		connection: OmniVoiceConnection;
		onClose: () => void;
		/** Receives the new voice id, already prefixed with clone:. */
		onCloned: (voiceId: string) => void;
	}

	let { connection, onClose, onCloned }: Props = $props();

	let name = $state('');
	let refText = $state('');
	let refAudio = $state<File | null>(null);
	let loading = $state(false);
	let error = $state('');

	async function submit() {
		error = '';
		if (!name.trim() || !refAudio || !refText.trim()) {
			error = 'Please provide a voice name, reference audio, and reference text.';
			return;
		}
		loading = true;
		try {
			await cloneVoice(connection, { voiceId: name.trim(), refAudio, refText: refText.trim() });
			onCloned('clone:' + name.trim());
		} catch (err) {
			error = err instanceof Error ? err.message : 'Clone failed';
		} finally {
			loading = false;
		}
	}
</script>

<ModalFrame open={true} size="md" kicker="OmniVoice" title="Clone New Voice" panelClass="clone-modal" onCancel={onClose}>
	<div class="field-group">
		<label class="field-label" for="clone-audio">Reference Audio (3–10s)</label>
		<div class="input-row center">
			<label class="btn-secondary" for="clone-audio">
				<Icon name="upload" size={14} />
				<span>{refAudio?.name || 'Choose file...'}</span>
			</label>
			<input type="file" accept="audio/*" id="clone-audio" class="clone-file-input" onchange={(e) => (refAudio = e.currentTarget.files?.[0] ?? null)} />
			<span class="field-hint">{refAudio?.name || 'No file selected'}</span>
		</div>
	</div>

	<div class="field-group">
		<label class="field-label" for="clone-name">Voice Name</label>
		<input type="text" id="clone-name" class="sq-input" placeholder="e.g. my_voice" bind:value={name} />
	</div>

	<div class="field-group">
		<label class="field-label" for="clone-text">Reference Text</label>
		<textarea id="clone-text" class="sq-textarea" placeholder="Write the sentence you have recorded in the audio file" rows="4" bind:value={refText}></textarea>
	</div>

	{#if error}
		<p class="error-text" role="alert">{error}</p>
	{/if}

	{#snippet footer()}
		<button class="btn-secondary" type="button" onclick={onClose}>Cancel</button>
		<button class="btn-primary" type="button" onclick={submit} disabled={loading}>{loading ? 'Cloning...' : 'Clone Voice'}</button>
	{/snippet}
</ModalFrame>
