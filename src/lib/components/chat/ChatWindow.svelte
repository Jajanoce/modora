<script lang="ts">
	import { chatStore } from '$lib/stores/chat.svelte';
	import { displayStore, REVEAL_SPEED_MS } from '$lib/stores/display.svelte';
	import { Icon } from '$lib/components/ui';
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
	</div>

	<div class="messages" bind:this={messagesEl}>
		<div class="messages-inner">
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
							{#if msg.role === 'assistant'}
								<span class="z-bubble-seam" aria-hidden="true"></span>
								<span class="z-bubble-plate" aria-hidden="true"></span>
								<span class="z-flap" aria-hidden="true"></span>
							{/if}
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
				<div class="message assistant typing">
					<ZChatLabel kind="assistant" />
					<div class="bubble z-chat-bubble z-chat-bubble--modora">
						<span class="z-bubble-seam" aria-hidden="true"></span>
						<span class="z-bubble-plate" aria-hidden="true"></span>
						<span class="z-flap" aria-hidden="true"></span>
						<span class="z-typing-dots" role="status" aria-label={phaseLabel(phase)}>
							<span></span><span></span><span></span>
						</span>
					</div>
				</div>
			{/if}
		{/if}
		</div>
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
		gap: 0;
		padding: 0;
		background: var(--z-chat-panel);
		border-inline-start: 2px solid var(--z-ink);
		z-index: 45;
		pointer-events: none;
		visibility: hidden;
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
		visibility: visible;
		opacity: 1;
		transform: translateY(0) scale(1);
		pointer-events: auto;
	}

	/* S19: the title row shares the 14px top + 28px height of the top-right buttons. */
	.window-header {
		--chat-header-inset: 18px;
		display: flex;
		align-items: flex-start;
		justify-content: flex-start;
		flex: 0 0 auto;
		box-sizing: border-box;
		height: 56px;
		padding: 14px 18px 0 var(--chat-header-inset);
		overflow: hidden;
		background: transparent;
		border: 0;
		user-select: none;
		-webkit-user-select: none;
	}

	.window-header :global(span) {
		display: inline-flex;
		align-items: center;
		height: 28px;
		line-height: 28px;
		font-weight: 400;
		font-size: 11px;
		letter-spacing: 0.16em;
		color: var(--ink-2);
		white-space: nowrap;
	}

	.messages {
		flex: 1;
		overflow-y: auto;
		padding: 20px 24px 18px;
		scrollbar-gutter: stable both-edges;
		display: flex;
		flex-direction: column;
		gap: 14px;
	}

	.messages-inner {
		flex: 1;
		width: 100%;
		max-width: 740px;
		margin: 0 auto;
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
		font-size: 12px;
		color: var(--text-tertiary);
		margin: 0;
		padding: 14px 0;
	}

	.window-header, .messages, .input-dock { position: relative; }
	.input-dock {
		flex-shrink: 0;
		padding: 14px 16px 16px;
	}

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
	/* S15/T9m: Avatar completo keeps the floating composer width formula at every
	   width; the full-width panel owns the 24px side gutters. */
	:global(.layout-full) .chat-window.docked .input-dock {
		width: 100%;
		max-width: 600px;
		margin-inline: auto;
		padding: 0;
	}
	@media (width > 760px) {
		.chat-window.docked, .chat-window.docked.pin-left { border-inline: 0; }
		/* Pinned left, mirror the same 18px inset from the divider on the panel's edge. */
		.chat-window.docked.pin-left .window-header {
			justify-content: flex-end;
			padding-right: var(--chat-header-inset);
		}
		:global(.layout-full) :is(.messages, .window-header),
		:global(.layout-full) .chat-window > :global(.z-rings) { display: none; }
		:global(.layout-full) .chat-window.docked {
			top: auto;
			inset-inline: 0;
			width: 100%;
			background: transparent;
			padding: 16px 16px 18px;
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
		.chat-window.docked .input-dock { padding: 0; }
		/* V32-5: Docked narrow keeps the composer-only fallback with cp-foot padding. */
		:global(.main-content:not(.layout-full)) .chat-window.docked { padding: 0; }
		:global(.main-content:not(.layout-full)) .chat-window.docked .input-dock {
			padding: 8px 8px calc(10px + env(safe-area-inset-bottom, 0px));
		}
		:global(.main-content:not(.layout-full)) .chat-window.docked :global(.input-wrapper) {
			width: calc(100% - 17px);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.chat-window { transition: none; }
		.drop-overlay :global(svg) { animation: none; }
	}
</style>
