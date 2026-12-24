<script lang="ts">
	import { Dialog } from 'bits-ui';
	import { vrmGalleryStore } from '$lib/stores/vrm-gallery.svelte';
	import { Icon } from '$lib/components/ui';
	import VrmUploader from '$lib/components/vrm/VrmUploader.svelte';
	import type { PersonaPageState } from './persona-page.svelte';

	let { page }: { page: PersonaPageState } = $props();
</script>

<Dialog.Root bind:open={page.uploadModalOpen}>
<!-- Model Gallery (inline) -->
<div class="model-gallery">
	<div class="gallery-grid">
		{#each vrmGalleryStore.models as model (model.id)}
			<button
				class="model-card"
				class:active={model.id === vrmGalleryStore.activeModelId}
				aria-pressed={model.id === vrmGalleryStore.activeModelId}
				onclick={() => vrmGalleryStore.setActiveModel(model.id)}
			>
				<div class="model-preview">
					{#if model.previewUrl}
						<img src={model.previewUrl} alt={model.name} />
					{:else}
						<Icon name="user" size={24} />
					{/if}
					{#if model.id === vrmGalleryStore.activeModelId}
						<div class="active-check">
							<Icon name="check" size={12} strokeWidth={3} />
						</div>
					{/if}
				</div>
				<span class="model-name">{model.name}<small>VRM</small></span>
			</button>
		{/each}
		<Dialog.Trigger class="model-card model-card-add" onclick={(event) => event.currentTarget.focus()}>
			<div class="model-preview add-thumb"><Icon name="plus" size={24} /></div>
			<span class="model-name add-name">Add Custom</span>
		</Dialog.Trigger>
	</div>
</div>

<Dialog.Portal>
 <Dialog.Overlay class="ui-dialog-backdrop" />
 <Dialog.Content class="ui-dialog upload-content z-character-dialog">
  <div class="upload-header">
   <Dialog.Title class="upload-title">Upload Custom Model</Dialog.Title>
   <Dialog.Close class="btn btn-ghost btn-icon" aria-label="Close model upload"><Icon name="x" size={16} /></Dialog.Close>
  </div>
  <Dialog.Description class="sr-only">Choose a VRM avatar file from your device.</Dialog.Description>
  <VrmUploader onUpload={page.handleUpload} />
 </Dialog.Content>
</Dialog.Portal>
</Dialog.Root>

<style>
	:global(.upload-content) { --dialog-width: 400px; }
	:global(.upload-title) { margin: 0; font-size: 16px; font-weight: 500; color: var(--text-primary); }
	/* Model Gallery: V3 selection cards; the shell owns the card frame, ink edge and radius. */
	.model-gallery { display: flex; flex-direction: column; }

	.gallery-grid {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 12px;
		padding-right: 3px;
		padding-bottom: 3px;
	}

	/* Dialog.Trigger renders the Add Custom card root outside this component's CSS scope. */
	.model-gallery :global(.model-card) {
		display: flex;
		flex-direction: column;
		align-items: stretch;
		gap: 8px;
		padding: 8px;
		background: var(--l3);
		color: var(--ink);
		cursor: pointer;
		text-align: left;
		transition: background 0.1s ease;
	}

	.model-gallery :global(.model-card):hover { background: var(--l4); }

	/* Beats the shell's signal-text active edge: the prototype uses the active edge role. */
	.model-gallery button.model-card.active { border-color: var(--act-edge); box-shadow: var(--sh-seg); }
	.model-gallery button.model-card.active .model-preview { background: var(--l1); }

	.model-preview {
		position: relative;
		width: 100%;
		height: 92px;
		background: var(--l1);
		overflow: hidden;
		display: flex;
		align-items: center;
		justify-content: center;
		color: var(--ink-3);
	}

	.model-preview img {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}

	.add-thumb { background: transparent; border: 1px dashed var(--in-edge); }

	.active-check {
		position: absolute;
		top: 6px;
		right: 6px;
		width: 22px;
		height: 22px;
		display: flex;
		align-items: center;
		justify-content: center;
		background: var(--color-signal);
		color: var(--color-on-signal);
	}

	.model-name {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
		font-size: 12.5px;
		font-weight: 600;
		color: var(--ink);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		max-width: 100%;
	}

	.model-name small {
		flex: none;
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 400;
		letter-spacing: .1em;
		color: var(--ink-3);
	}

	.model-card.active .model-name::after { content: '■' / ''; color: var(--color-signal-text); font-size: 10px; }
	.add-name { color: var(--ink-2); font-weight: 500; }

	/* Upload Modal */

	.upload-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 1rem 1.25rem;
		border-bottom: 1px solid var(--border-light);
	}

	:global(.upload-content .uploader) {
		margin: 1rem;
		aspect-ratio: auto;
		min-height: 200px;
	}

	/* Mobile */
	@media (max-width: 480px) {
		.gallery-grid {
			gap: 8px;
		}

		.model-gallery :global(.model-card) {
			padding: 6px;
		}

		.model-name {
			font-size: 11.5px;
		}
	}
</style>
