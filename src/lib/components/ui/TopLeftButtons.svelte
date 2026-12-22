<script lang="ts">
	import { Icon } from '$lib/components/ui';
	import { photomodeStore } from '$lib/stores/photomode.svelte';

	interface Props {
		onOpenMemoryGraph?: () => void;
		onBoardClick?: () => void;
	}

	let { onOpenMemoryGraph, onBoardClick }: Props = $props();
</script>

<div class="top-left-buttons">
	<button class="toolbar-icon" onclick={() => photomodeStore.enter()} aria-label="Open photo mode">
		<Icon name="camera" size={16} />
	</button>
	{#if onOpenMemoryGraph}
		<button class="toolbar-icon" onclick={onOpenMemoryGraph} aria-label="Open memory graph">
			<Icon name="brain" size={16} />
		</button>
	{/if}
	{#if onBoardClick}
		<button class="toolbar-icon" onclick={(event) => { event.currentTarget.focus(); onBoardClick?.(); }} aria-label="Photoboard" title="Things you've shown her">
			<Icon name="image" size={16} />
		</button>
	{/if}
</div>

<style>
	.top-left-buttons {
		display: flex;
		align-items: flex-start;
		gap: 8px;
		padding-right: 3px;
		pointer-events: auto;
	}
</style>
