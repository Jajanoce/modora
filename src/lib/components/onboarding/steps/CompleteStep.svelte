<script lang="ts">
	import { Icon } from '$lib/components/ui';
	import { modulesStore } from '$lib/stores/modules.svelte';
	import { vrmGalleryStore } from '$lib/stores/vrm-gallery.svelte';

	interface Props {
		characterName: string;
		onComplete: () => void;
		onBack: () => void;
	}

	let { characterName, onComplete, onBack }: Props = $props();

	const activeModel = $derived(
		vrmGalleryStore.models.find((m) => m.id === vrmGalleryStore.activeModelId)
	);
</script>

<div class="ob-step complete-step">
	<div class="ob-hero">
		{#if activeModel?.previewUrl}
			<img class="ob-hero-avatar" src={activeModel.previewUrl} alt={activeModel.name} />
		{:else}
			<div class="ob-hero-avatar avatar-fallback">
				<Icon name="user" size={40} />
			</div>
		{/if}
		<div class="ob-hero-copy">
			<h2 class="ob-title">Meet {characterName}</h2>
			<p class="ob-subtitle">{modulesStore.isModuleEnabled('consciousness') ? 'Your companion is ready for a conversation.' : 'Your companion is set up. Connect a chat model in Settings when you are ready to talk.'}</p>
		</div>
	</div>

	<button class="btn btn-primary btn-lg btn-block" onclick={onComplete}>
		{modulesStore.isModuleEnabled('consciousness') ? 'Start chatting' : 'Open companion'}
		<Icon name="arrow-right" size={16} />
	</button>
	<div class="ob-actions">
		<button class="btn btn-ghost" onclick={onBack}>
			<Icon name="chevron-left" size={16} />
			Back
		</button>
	</div>
</div>
