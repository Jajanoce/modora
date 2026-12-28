<script lang="ts">
	import { Icon } from '$lib/components/ui';
	import { vrmGalleryStore } from '$lib/stores/vrm-gallery.svelte';
	import VrmUploader from '$lib/components/vrm/VrmUploader.svelte';

	interface Props {
		onNext: () => void;
		onBack: () => void;
	}

	let { onNext, onBack }: Props = $props();

	let showUploader = $state(false);

	async function handleUpload(file: File) {
		await vrmGalleryStore.addModel(file);
		showUploader = false;
	}

	function selectModel(id: string) {
		vrmGalleryStore.setActiveModel(id);
	}
</script>

<div class="ob-step avatar-step">
	<div class="ob-head">
		<h2 class="ob-title">Choose your avatar</h2>
		<p class="ob-lead">Select a VRM model or upload your own.</p>
	</div>

	<div class="sel-cards">
		{#each vrmGalleryStore.models as model (model.id)}
			<button
				class="sel-card"
				class:active={model.id === vrmGalleryStore.activeModelId}
				aria-pressed={model.id === vrmGalleryStore.activeModelId}
				onclick={() => selectModel(model.id)}
			>
				<div class="thumb">
					{#if model.previewUrl}
						<img src={model.previewUrl} alt={model.name} />
					{:else}
						<Icon name="user" size={32} />
					{/if}
				</div>
				<span class="nm">{model.name} <small>{model.isDefault ? 'VRM · Default' : 'VRM'}</small></span>
			</button>
		{/each}

		<button class="sel-card add" onclick={() => showUploader = true}>
			<div class="thumb">
				<Icon name="upload" size={26} />
			</div>
			<span class="nm">Upload VRM</span>
		</button>
	</div>

	{#if showUploader}
		<!-- svelte-ignore a11y_click_events_have_key_events -->
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div class="ob-uploader-layer" onclick={(e) => { if (e.target === e.currentTarget) showUploader = false; }}>
			<div class="ob-uploader" role="group" aria-label="Upload VRM model">
				<div class="ou-head">
					<span>Upload VRM model</span>
					<button type="button" class="ou-close" aria-label="Close uploader" onclick={() => showUploader = false}>
						<Icon name="x" size={14} />
					</button>
				</div>
				<VrmUploader onUpload={handleUpload} />
			</div>
		</div>
	{/if}

	<div class="ob-actions">
		<button class="btn btn-secondary" onclick={onBack}>
			<Icon name="chevron-left" size={16} />
			Back
		</button>
		<div class="right">
			<button class="btn btn-primary" onclick={onNext}>
				Next
				<Icon name="chevron-right" size={16} />
			</button>
		</div>
	</div>
</div>

<style>
	.sel-card.active .nm::after { content: "■" / ""; color: var(--color-signal-text); font-size: 10px; margin-left: auto; }
</style>
