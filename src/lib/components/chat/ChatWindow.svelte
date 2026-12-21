<script lang="ts">
	import { browser } from '$app/environment';
	import { chatStore } from '$lib/stores/chat.svelte';
	import { displayStore, REVEAL_SPEED_MS } from '$lib/stores/display.svelte';
	import { Icon, ShimmerLabel } from '$lib/components/ui';
	import { renderMarkdown } from './render-markdown';
	import { wrapWordsInHtml } from './reveal-markup';
	import { phaseLabel, type ThinkingPhase } from '$lib/services/chat/chat-phase';
	import { type PreparedImage } from '$lib/services/storage/keepsakes';
	import { chatDraftStore } from '$lib/stores/chat-draft.svelte';
	import ChatInput from './ChatInput.svelte';
	import CopyButton from '$lib/components/ui/CopyButton.svelte';
	import ZChatLabel from '$lib/components/visual-identity/ZChatLabel.svelte';
	import ZRings from '$lib/components/visual-identity/ZRings.svelte';

	interface Props {
		open: boolean;
		isTyping?: boolean;
		phase?: ThinkingPhase;
		onSend: (content: string, images?: PreparedImage[]) => void;
		disabled?: boolean;
		visionCapable?: boolean;
	}

	let {
		open,
		isTyping = false,
		phase = 'thinking',
		onSend,
		disabled = false,
		visionCapable = true
	}: Props = $props();

	let messagesEl: HTMLDivElement | null = $state(null);
	let scrollRaf: number | null = null;

	// Auto-scroll whenever messages change or typing state changes.
	// requestAnimationFrame collapses rapid streaming chunks into one smooth scroll.
	$effect(() => {
		const _msgs = chatStore.messages.length;
		const _typing = isTyping;
		if (open && messagesEl) {
			if (scrollRaf) cancelAnimationFrame(scrollRaf);
			scrollRaf = requestAnimationFrame(() => {
				scrollRaf = null;
				messagesEl!.scrollTop = messagesEl!.scrollHeight;
			});
		}
		return () => {
			if (scrollRaf) {
				cancelAnimationFrame(scrollRaf);
				scrollRaf = null;
			}
		};
	});

	// The last assistant message id, highlighted while typing and revealed word
	// by word when it lands. Keyed each blocks keep the DOM stable, so the
	// reveal animation plays once and never replays on open/close.
	const lastAssistantId = $derived(
		[...chatStore.messages].reverse().find((m) => m.role === 'assistant')?.id ?? null
	);

	// System messages are kept for LLM context but not shown in the visible history
	const visibleMessages = $derived(chatStore.messages.filter((m) => m.role !== 'system'));

	const revealCadenceMs = $derived(REVEAL_SPEED_MS[displayStore.textRevealSpeed]);

	function handleClearHistory() {
		if (!browser) return;
		if (confirm('Delete all messages in this chat?')) {
			chatStore.clearMessages();
		}
	}
</script>

<div
	class="chat-window docked"
	inert={!open}
	aria-hidden={!open}
	aria-label="Chat window"
	role="region"
	class:open
	class:pin-left={displayStore.sidebarPosition === 'left'}
>
	<ZRings corner="br" count={3} step={40} alpha={0.12} />
	<ZRings corner="tl" count={2} step={34} alpha={0.12} />
	<div class="window-header">
		<ZChatLabel kind="title" />
		<button
			class="clear-btn"
			onclick={handleClearHistory}
			aria-label="Clear chat history"
			title="Clear chat history"
			disabled={visibleMessages.length === 0}
		>
			<Icon name="trash" size={14} />
		</button>
	</div>

	<div class="messages" bind:this={messagesEl}>
		{#if visibleMessages.length === 0 && !isTyping}
			<p class="empty-hint">No messages yet.</p>
		{:else}
			{#each visibleMessages as msg (msg.id)}
				{@const isLastAssistant = msg.id === lastAssistantId}
				<!-- While she's typing, the shimmer bubble below stands in for the
				     streaming message; rendering partial content would restart the
				     reveal animation on every delta -->
				{#if !(isLastAssistant && isTyping)}
					<div
						class="message"
						class:user={msg.role === 'user'}
						class:assistant={msg.role === 'assistant'}
					>
						{#if msg.role === 'user' || msg.role === 'assistant'}
							<ZChatLabel kind={msg.role} />
						{/if}
						<div class="bubble z-chat-bubble" class:z-chat-bubble--user={msg.role === 'user'}
							class:z-chat-bubble--modora={msg.role === 'assistant'}>
							{#if msg.role === 'assistant'}<span class="z-flap" aria-hidden="true"></span>{/if}
							{#if isLastAssistant && revealCadenceMs > 0 && msg.content}
								<p style="--reveal-cadence: {revealCadenceMs}ms">
									{@html wrapWordsInHtml(renderMarkdown(msg.content)).html}
								</p>
							{:else}
								<p>{@html renderMarkdown(msg.content)}</p>
							{/if}
						</div>
						{#if msg.content}<CopyButton text={msg.content} label="Copy message" />{/if}
					</div>
				{/if}
			{/each}
			{#if isTyping}
				<div class="message assistant">
					<ZChatLabel kind="assistant" />
					<div class="bubble z-chat-bubble z-chat-bubble--modora">
						<span class="z-flap" aria-hidden="true"></span>
						<ShimmerLabel label={phaseLabel(phase)} />
					</div>
				</div>
			{/if}
		{/if}
	</div>

	<div class="input-dock">
		<ChatInput {onSend} {disabled} {visionCapable} />
	</div>

	{#if open && chatDraftStore.dropActive}
		<div class="drop-overlay">
			<Icon name="camera" size={22} />
			<span>Drop a photo to show her</span>
		</div>
	{/if}
</div>

<style>
	.chat-window {
		position: absolute;
		display: flex;
		flex-direction: column;
		gap: 12px;
		padding: 16px var(--chat-gutter, 20px) 18px;
		background: var(--z-chat-panel);
		border-inline-start: 2px solid var(--z-ink);
		z-index: 45;
		pointer-events: none;
		opacity: 0;
		transform: translateY(6px) scale(0.985);
		transition:
			opacity 0.22s ease,
			transform 0.22s cubic-bezier(0.16, 1, 0.3, 1);
		overflow: hidden;
		min-width: 0;
		min-height: 0;
	}

	.chat-window.open {
		opacity: 1;
		transform: translateY(0) scale(1);
		pointer-events: auto;
	}

	.window-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-shrink: 0;
		user-select: none;
		-webkit-user-select: none;
	}

	.clear-btn {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 32px;
		height: 32px;
		background: transparent;
		border: none;
		border-radius: 0;
		color: var(--text-tertiary);
		cursor: pointer;
	}
	.clear-btn:hover:not(:disabled) {
		color: var(--text-primary);
		background: var(--bg-tertiary);
	}
	.clear-btn:focus-visible {
		outline: 3px solid var(--color-focus);
		outline-offset: 3px;
	}

	.clear-btn:disabled {
		opacity: 0.4;
		cursor: default;
	}

	.clear-btn:hover:disabled {
		background: transparent;
		color: var(--text-tertiary);
	}

	.messages {
		flex: 1;
		overflow-y: auto;
		/* Room for bubble shadows on both sides, without shifting the bubbles. */
		margin-inline: -5px;
		padding: 0 5px 5px;
		display: flex;
		flex-direction: column;
		gap: 14px;
	}

	.message {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 0.125rem;
	}

	.message.user {
		align-items: flex-end;
	}

	.message.assistant {
		justify-content: flex-start;
	}

	.bubble {
		max-width: 86%;
		/* keep the reply's line breaks (lists, short paragraphs) */
		white-space: pre-line;
		user-select: text;
		-webkit-user-select: text;
	}

	.user .bubble {
		max-width: 80%;
	}

	.user .bubble :global(::selection) {
		background: var(--text-primary);
		color: var(--bg-primary);
	}

	.bubble p {
		margin: 0;
	}

	.bubble :global(strong) {
		font-weight: 600;
	}

	.bubble :global(em) {
		font-style: italic;
	}

	.bubble :global(code) {
		font-family: var(--font-mono);
		font-size: 0.875em;
		padding: 0.125rem 0.375rem;
		border-radius: var(--radius-sm);
		background: color-mix(in srgb, var(--text-primary), transparent 92%);
	}

	/* Word-by-word reveal for the latest reply */
	.bubble :global(.reveal-word) {
		opacity: 0;
		animation: word-in 0.24s ease-out forwards;
		animation-delay: calc(var(--word-index) * var(--reveal-cadence, 60ms));
	}

	@keyframes word-in {
		to {
			opacity: 1;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.bubble :global(.reveal-word) {
			animation: none;
			opacity: 1;
		}
	}

	.empty-hint {
		text-align: center;
		font-size: 0.8125rem;
		color: var(--text-tertiary);
		margin-top: 2rem;
	}

	.window-header, .messages, .input-dock { position: relative; }
	.input-dock { flex-shrink: 0; }

	/* Drag-to-show target while the window owns the input */
	.drop-overlay {
		position: absolute;
		inset: 6px;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 0.55rem;
		border-radius: calc(var(--radius-xl) - 4px);
		background: var(--accent-subtle);
		border: 2px dashed var(--accent);
		color: var(--accent-text);
		font-size: 0.95rem;
		font-weight: 600;
		z-index: 4;
		pointer-events: none;
	}

	.drop-overlay :global(svg) {
		animation: dropIcon 0.9s ease-in-out infinite;
	}

	@keyframes dropIcon {
		0%,
		100% {
			transform: translateY(0) rotate(0deg);
		}
		50% {
			transform: translateY(-4px) rotate(-6deg);
		}
	}

	.chat-window.docked {
		position: absolute;
		top: 0;
		right: 0;
		bottom: 0;
		width: var(--chat-dock-width);
		min-width: 0;
		min-height: 0;
	}
	.chat-window.docked.pin-left {
		left: 0;
		right: auto;
		border-inline-start: 0;
		border-inline-end: 2px solid var(--z-ink);
	}
	.messages {
		min-height: 0;
		overscroll-behavior: contain;
	}
	@media (width > 760px) {
		.chat-window.docked, .chat-window.docked.pin-left { border-inline: 0; }
		/* The title shares the top row with the window toolbar on the right. */
		.window-header { justify-content: flex-start; gap: 8px; }
		/* Pinned left, the column sits under the top-left toolbar: its 1rem inset and
		   32px buttons, plus a 36px gap before the title (84px in all). */
		.chat-window.docked.pin-left { --chat-toolbar-clearance: calc(1rem + 32px + 36px); padding-top: var(--chat-toolbar-clearance); }
		:global(.layout-full) :is(.messages, .window-header),
		:global(.layout-full) .chat-window > :global(.z-rings) { display: none; }
		:global(.layout-full) .chat-window.docked {
			top: auto;
			inset-inline: 0;
			width: 100%;
			background: transparent;
			padding-top: 16px;
		}
		:global(.layout-full) .chat-window.docked .input-dock {
			width: 100%;
			max-width: 600px;
			margin-inline: auto;
		}
	}

	/* Stacked view uses the same composer-only presentation as full screen. */
	@media (max-width: 760px) {
		:is(.messages, .window-header), .chat-window > :global(.z-rings) { display: none; }
		.chat-window.docked, .chat-window.docked.pin-left {
			top: auto;
			inset-inline: 0;
			width: 100%;
			border: 0;
			background: transparent;
			padding: 16px var(--chat-gutter) calc(18px + env(safe-area-inset-bottom, 0px));
		}
	}
	@media (pointer: coarse) {
		.clear-btn {
			width: 44px;
			height: 44px;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.chat-window { transition: none; }
		.drop-overlay :global(svg) { animation: none; }
	}
</style>
