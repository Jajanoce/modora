<script lang="ts">
	import { Icon } from '$lib/components/ui';
	import { chatStore } from '$lib/stores/chat.svelte';
	import { chatDraftStore } from '$lib/stores/chat-draft.svelte';
	import { cancelActiveTurn } from '$lib/services/chat/companion-chat';
	import { unlockAudioContext } from '$lib/services/tts';
	import { type PreparedImage } from '$lib/services/storage/keepsakes';

	interface Props {
		onSend: (content: string, images?: PreparedImage[]) => void;
		onClose: () => void;
		disabled?: boolean;
	}

	let { onSend, onClose, disabled = false }: Props = $props();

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
	<div class="quick-chat-head">
		<span>Quick chat &middot; Modora</span>
		<button type="button" class="quick-chat-close" onclick={onClose} aria-label="Collapse quick chat" title="Collapse chat">
			<Icon name="x" size={15} />
		</button>
	</div>
	<div class="quick-chat-messages" bind:this={messagesEl} role="log" aria-label="Quick chat messages" aria-live="polite">
		{#if visibleMessages.length === 0}
			<p class="quick-chat-empty">Say something to Modora.</p>
		{:else}
			{#each visibleMessages as message (message.id)}
				<div class="quick-chat-message" class:me={message.role === 'user'} class:bot={message.role === 'assistant'}>
					<span class="quick-chat-who">{message.role === 'user' ? 'You' : 'Modora'}</span>
					{#if message.role === 'user'}
						<p class="quick-chat-bub">{message.content}</p>
					{:else}
						<div class="quick-chat-bub-wrap"><p class="quick-chat-bub">{message.content}</p></div>
					{/if}
				</div>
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
		border: 1px solid var(--z-ink);
		box-shadow: var(--sh-card);
	}

	:global(html.dark) .quick-chat-popover {
		border-color: var(--in-edge);
	}

	.quick-chat-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 10px; border-bottom: 1px solid var(--hairline); font-family: var(--font-mono); font-size: 10px; letter-spacing: 0.14em; color: var(--ink-2); text-transform: uppercase; }
	.quick-chat-close { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 34px; height: 34px; padding: 0; border: 1px solid transparent; background: transparent; color: var(--ink-3); box-shadow: none; cursor: pointer; }
	.quick-chat-close:hover { background: var(--l3); color: var(--ink); }
	.quick-chat-close:focus-visible { outline: var(--z-focus-width) solid var(--color-focus); outline-offset: var(--z-focus-offset); }

	.quick-chat-messages {
		display: flex;
		flex-direction: column;
		gap: 12px;
		padding: 12px;
		max-height: 240px;
		overflow-y: auto;
	}

	.quick-chat-empty {
		margin: 0;
		padding: 6px 0;
		font-size: 12px;
		color: var(--ink-3);
		text-align: center;
	}

	.quick-chat-message {
		display: flex;
		flex-direction: column;
		gap: 5px;
		margin: 0;
		max-width: 94%;
		min-width: 0;
	}

	.quick-chat-message.me {
		align-self: flex-end;
		align-items: flex-end;
	}

	.quick-chat-message.bot {
		align-self: flex-start;
		align-items: flex-start;
	}

	.quick-chat-who { font-family: var(--font-mono); font-size: 9.5px; line-height: 1.3; letter-spacing: 0.14em; color: var(--ink-3); text-transform: uppercase; }
	.quick-chat-bub { position: relative; margin: 0; padding: 10px 14px; font-size: 13.5px; line-height: 1.5; overflow-wrap: anywhere; white-space: pre-wrap; }
	.quick-chat-message.me .quick-chat-bub { margin: 0 var(--o-btn) var(--o-btn) 0; background: var(--signal); border: 1px solid var(--ink); box-shadow: var(--sh-btn); color: var(--on-signal); font-weight: 700; }
	.quick-chat-message.bot .quick-chat-bub-wrap { position: relative; isolation: isolate; margin: 0 var(--o-btn) var(--o-btn) 0; }
	.quick-chat-message.bot .quick-chat-bub-wrap::before,
	.quick-chat-message.bot .quick-chat-bub-wrap::after { content: ''; position: absolute; inset: 0; pointer-events: none; clip-path: polygon(0 0, calc(100% - 14px) 0, 100% 14px, 100% 100%, 0 100%); }
	.quick-chat-message.bot .quick-chat-bub-wrap::before { z-index: -2; background: var(--bubble-seam); transform: translate(calc(var(--o-btn) + 1px), calc(var(--o-btn) + 1px)); }
	.quick-chat-message.bot .quick-chat-bub-wrap::after { z-index: -1; background: var(--plate); transform: translate(var(--o-btn), var(--o-btn)); }
	.quick-chat-message.bot .quick-chat-bub { background: var(--l2); border: 1px solid var(--ink-2); clip-path: polygon(0 0, calc(100% - 14px) 0, 100% 14px, 100% 100%, 0 100%); padding-right: 20px; color: var(--ink); }
	.quick-chat-message.bot .quick-chat-bub::after { content: ''; position: absolute; top: -1px; right: -1px; width: 15px; height: 15px; border-left: 1px solid var(--ink-2); border-bottom: 1px solid var(--ink-2); background: linear-gradient(to top right, var(--l4) 50%, transparent 50%), linear-gradient(to top right, transparent calc(50% - 0.6px), var(--ink-2) calc(50% - 0.6px), var(--ink-2) calc(50% + 0.6px), transparent calc(50% + 0.6px)); }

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
		border: 1px solid var(--act-edge);
		background: var(--color-signal);
		color: var(--color-on-signal);
		box-shadow: var(--sh-seg);
		cursor: pointer;
	}

	.send-btn :global(svg) { width: 15px; height: 15px; }

	.send-btn:hover:not(:disabled) { background: var(--signal-hi); }

	.send-btn:disabled {
		opacity: 0.4;
		cursor: default;
	}

	.send-btn:focus-visible {
		outline: var(--z-focus-width) solid var(--color-focus);
		outline-offset: var(--z-focus-offset);
	}
</style>
