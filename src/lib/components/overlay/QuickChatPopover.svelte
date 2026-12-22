<script lang="ts">
	import { Icon } from '$lib/components/ui';
	import { chatStore } from '$lib/stores/chat.svelte';
	import { chatDraftStore } from '$lib/stores/chat-draft.svelte';
	import { cancelActiveTurn } from '$lib/services/chat/companion-chat';
	import { unlockAudioContext } from '$lib/services/tts';
	import { type PreparedImage } from '$lib/services/storage/keepsakes';

	interface Props {
		onSend: (content: string, images?: PreparedImage[]) => void;
		disabled?: boolean;
	}

	let { onSend, disabled = false }: Props = $props();

	let inputRef = $state<HTMLInputElement | null>(null);
	let messagesEl = $state<HTMLDivElement | null>(null);
	let composing = $state(false);

	const visibleMessages = $derived(
		chatStore.messages.filter((message) => message.role !== 'system' && message.content.trim().length > 0)
	);
	const hasContent = $derived(chatDraftStore.draft.trim().length > 0);

	// Keep the newest message in view, matching the docked chat history.
	$effect(() => {
		const count = visibleMessages.length;
		const last = visibleMessages[count - 1]?.content;
		if (!messagesEl || !count || !last) return;
		messagesEl.scrollTop = messagesEl.scrollHeight;
	});

	function doSend() {
		if (disabled) return;
		unlockAudioContext();
		const { text, images } = chatDraftStore.takeAll();
		if (!text && images.length === 0) return;
		inputRef?.focus({ preventScroll: true });
		onSend(text, images);
	}

	function handleSubmit(e: SubmitEvent) {
		e.preventDefault();
		if (composing) return;
		doSend();
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229 && !composing) {
			e.preventDefault();
			doSend();
		}
	}
</script>

<div class="quick-chat-popover">
	<div class="quick-chat-messages" bind:this={messagesEl} role="log" aria-label="Quick chat messages" aria-live="polite">
		{#if visibleMessages.length === 0}
			<p class="quick-chat-empty">Say something to Modora.</p>
		{:else}
			{#each visibleMessages as message (message.id)}
				<p
					class="quick-chat-message"
					class:me={message.role === 'user'}
					class:bot={message.role === 'assistant'}
				>{message.content}</p>
			{/each}
		{/if}
	</div>
	<form class="quick-chat-form" autocomplete="off" onsubmit={handleSubmit}>
		<div class="input-wrapper">
			<input
				bind:this={inputRef}
				bind:value={chatDraftStore.draft}
				onkeydown={handleKeydown}
				oncompositionstart={() => (composing = true)}
				oncompositionend={() => (composing = false)}
				type="text"
				aria-label="Message"
				placeholder="Quick message..."
				aria-busy={disabled}
				readonly={disabled}
			/>
		</div>
		{#if chatStore.isLoading}
			<button
				type="button"
				class="send-btn"
				onclick={cancelActiveTurn}
				aria-label="Stop reply"
				title="Stop reply"
			>
				<Icon name="stop" size={16} />
			</button>
		{:else}
			<button
				type="submit"
				class="send-btn"
				disabled={disabled || !hasContent}
				aria-label="Send message"
				title="Send message"
			>
				<Icon name="send" size={20} />
			</button>
		{/if}
	</form>
</div>

<style>
	.quick-chat-popover {
		display: flex;
		flex-direction: column;
		width: 100%;
		background: var(--l2);
		border: 1px solid var(--edge);
		box-shadow: var(--sh-card);
	}

	.quick-chat-messages {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 12px;
		max-height: 230px;
		overflow-y: auto;
	}

	.quick-chat-empty {
		margin: 0;
		font-size: 12px;
		color: var(--ink-3);
		text-align: center;
	}

	.quick-chat-message {
		margin: 0;
		padding: 8px 11px;
		max-width: 88%;
		background: var(--l3);
		border: 1px solid var(--in-edge);
		color: var(--ink);
		font-size: 13px;
		line-height: 1.5;
		overflow-wrap: anywhere;
		white-space: pre-wrap;
	}

	.quick-chat-message.me {
		align-self: flex-end;
		color: var(--ink-2);
	}

	.quick-chat-message.bot {
		align-self: flex-start;
		border-color: var(--color-signal);
	}

	.quick-chat-form {
		display: flex;
		gap: 8px;
		padding: 8px;
		border-top: 1px solid var(--hairline);
	}

	/* 1px ink frame keeps the focused field and border legible in both themes
	   (matches the existing overlay composer contrast contract). */
	.input-wrapper {
		display: flex;
		align-items: center;
		flex: 1;
		min-width: 0;
		height: 34px;
		background: var(--l3);
		border: 1px solid var(--z-ink);
	}

	.input-wrapper:focus-within {
		outline: var(--z-focus-width) solid var(--color-focus);
		outline-offset: var(--z-focus-offset);
	}

	.input-wrapper input {
		flex: 1;
		min-width: 0;
		height: 100%;
		padding: 0 10px;
		border: none;
		background: transparent;
		color: var(--ink);
		font-family: inherit;
		font-size: 13px;
		outline: none;
	}

	.input-wrapper input::placeholder {
		color: var(--ink-3);
	}

	.input-wrapper input[readonly] {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.send-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex: none;
		width: 34px;
		height: 34px;
		padding: 0;
		border: 1px solid var(--color-signal);
		background: var(--color-signal);
		color: var(--color-on-signal);
		box-shadow: none;
		cursor: pointer;
	}

	.send-btn:hover:not(:disabled) {
		background: var(--accent-hover);
		border-color: var(--accent-hover);
	}

	.send-btn:disabled {
		opacity: 0.4;
		cursor: default;
	}

	.send-btn:focus-visible {
		outline: var(--z-focus-width) solid var(--color-focus);
		outline-offset: var(--z-focus-offset);
	}
</style>
