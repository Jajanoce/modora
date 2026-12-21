<script lang="ts">
	import { Icon } from '$lib/components/ui';
	import { overlayStore } from '$lib/stores/overlay.svelte';

	const isExpanded = $derived(overlayStore.chatExpanded);

	function handleClick() {
		overlayStore.toggleChat();
	}
</script>

<button
	class="z-btn floating-chat-icon"
	class:z-btn--ink={isExpanded}
	onclick={handleClick}
	aria-label={isExpanded ? 'Collapse chat' : 'Open chat'}
	title={isExpanded ? 'Collapse chat' : 'Open chat'}
>
	<span class="icon-inner">
		{#if isExpanded}
			<Icon name="x" size={20} />
		{:else}
			<Icon name="message-circle" size={20} />
		{/if}
	</span>
</button>

<style>
	.floating-chat-icon {
		width: 36px;
		height: 36px;
		padding: 0;
	}

	.floating-chat-icon:hover:not(.z-btn--ink) {
		background: var(--z-hi);
	}

	.icon-inner {
		display: flex;
		align-items: center;
		justify-content: center;
	}
	@media (pointer: coarse) { button { min-width: 44px; min-height: 44px; } }
</style>
