<script lang="ts">
	import { vrmStore } from '$lib/stores/vrm.svelte';
	import { displayStore, REVEAL_SPEED_MS } from '$lib/stores/display.svelte';
	import { StreamingText } from '$lib/components/ui';
	import { phaseLabel, type ThinkingPhase } from '$lib/services/chat/chat-phase';
	import { pop, fadeFast } from '$lib/utils/motion';
	import ZChatLabel from '$lib/components/visual-identity/ZChatLabel.svelte';

	interface Props {
		message: string;
		isTyping?: boolean;
		phase?: ThinkingPhase;
		onHide?: () => void;
		/** Read-only projection (ADR-001): while true the bubble renders nothing at
		 *  all, so it never becomes a blank bubble or reserves layout. Local state
		 *  (visible, click-to-hide, docked) is kept, so it reappears as it was. */
		suppressed?: boolean;
		/** Docked dialog mode: the window moves around in overlay mode, so the
		 *  bubble anchors above the bottom controls instead of chasing the head */
		docked?: boolean;
		/** Full-avatar streaming: render incremental clean text without replaying
		 *  the reveal/fade animation on every chunk. */
		streaming?: boolean;
		/** Full-avatar stack row: enter only, never linger on exit as a transient third box. */
		stacked?: boolean;
	}

	let {
		message,
		isTyping = false,
		phase = 'thinking',
		onHide,
		docked = false,
		streaming = false,
		stacked = false,
		suppressed = false
	}: Props = $props();

	const revealSpeedMs = $derived(REVEAL_SPEED_MS[displayStore.textRevealSpeed]);

	// Get screen position from VRM store for 3D tracking
	const screenPos = $derived(vrmStore.headScreenPosition);

	// Calculate bubble position (offset to the right of head)
	// Typing indicator appears closer to model, message bubble has more offset
	const bubbleStyle = $derived(() => {
		if (docked) return '';
		if (!screenPos) {
			// Fallback to fixed position if no tracking available
			return isTyping ? 'top: 25%; right: 25%;' : 'top: 22%; right: 15%;';
		}

		if (isTyping) {
			// Typing indicator: closer to the head
			const x = Math.min(Math.max(screenPos.x - 2, 5), 75);
			const y = Math.min(Math.max(screenPos.y - 6, 5), 60);
			return `top: ${y}%; left: ${x}%;`;
		} else {
			// Message: current position with more offset
			const x = Math.min(Math.max(screenPos.x + 3, 5), 80);
			const y = Math.min(Math.max(screenPos.y - 8, 5), 65);
			return `top: ${y}%; left: ${x}%;`;
		}
	});

	let visible = $state(true);

	// Reset visibility when new message/typing starts
	$effect(() => {
		if (message || isTyping) {
			visible = true;
		}
	});

	function handleClick() {
		visible = false;
		onHide?.();
	}
</script>

{#snippet bubbleContent()}
	{#if !docked}<ZChatLabel kind="assistant" />{/if}
	<!-- svelte-ignore a11y_click_events_have_key_events -->
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div class="speech-bubble" class:z-chat-bubble={!docked} class:z-chat-bubble--modora={!docked} onclick={handleClick}>
		{#if !docked}
			<span class="z-bubble-seam" aria-hidden="true"></span>
			<span class="z-bubble-plate" aria-hidden="true"></span>
			<span class="z-flap" aria-hidden="true"></span>
		{/if}
		<!-- Streaming updates the same text node so partial text appears
		     cleanly without restarting a reveal animation per chunk. -->
		{#if streaming}
			<div class="speech-bubble-content live">
				<p class="message live">{message}</p>
			</div>
		{:else}
			<!-- Keyed so consecutive replies fade in instead of hard-swapping text -->
			{#key isTyping ? '::typing' : message}
				<div class="speech-bubble-content" in:fadeFast={{ duration: 180 }}>
					{#if isTyping}
						<div class="thinking-row">
							<span class="z-typing-dots" role="status" aria-label={phaseLabel(phase)}>
								<span></span><span></span><span></span>
							</span>
						</div>
					{:else}
						<p class="message"><StreamingText text={message} speedMs={revealSpeedMs} /></p>
					{/if}
				</div>
			{/key}
		{/if}
		<div class="bubble-tail" class:bubble-tail-down={docked}></div>
	</div>
{/snippet}

{#if visible && (message || isTyping) && !suppressed}
	{#if stacked}
		<div
			class="speech-bubble-container stacked"
			in:pop={{ duration: 220, y: 6 }}
			role="status"
			aria-live="polite"
			style={bubbleStyle()}
		>
			{@render bubbleContent()}
		</div>
	{:else}
		<div
			class="speech-bubble-container"
			class:docked
			transition:pop={{ duration: 220, y: 6, base: docked ? 'translateX(-50%)' : '' }}
			role="status"
			aria-live="polite"
			style={bubbleStyle()}
		>
			{@render bubbleContent()}
		</div>
	{/if}
{/if}

<style>
	.speech-bubble-container {
		position: fixed;
		z-index: 50;
		pointer-events: none;
		/* Position set dynamically via style attribute */
		transition: top 0.1s ease-out, left 0.1s ease-out;
	}

	.speech-bubble {
		position: relative;
		max-width: 280px;
		min-width: 60px;
		max-height: 120px;
		pointer-events: auto;
		cursor: pointer;
		transition: transform 0.15s ease-out, box-shadow 0.15s ease-out;
	}

	.speech-bubble:hover {
		transform: scale(1.02) translateY(-1px);
	}
	.docked .speech-bubble {
		overflow: hidden;
		background: var(--bg-secondary);
		border-radius: var(--radius-lg);
		box-shadow: var(--shadow-md);
	}
	.docked .speech-bubble:hover { box-shadow: var(--shadow-lg); }

	/* Keep the original scroll area; the shared recipe sets the insets. */
	.z-chat-bubble { max-height: none; padding: 0; }
	.z-chat-bubble .speech-bubble-content { padding: 10px 20px 10px 14px; }
	.z-chat-bubble .message { font: inherit; color: inherit; }
	.z-chat-bubble .bubble-tail { display: none; }

	@media (prefers-reduced-motion: reduce) {
		.speech-bubble-container:not(.docked), .z-chat-bubble { transition: none; }
		.z-chat-bubble:hover { transform: none; }
	}

	.speech-bubble-content {
		max-height: 120px;
		overflow-y: auto;
		padding: 0.75rem 1rem;
	}

	/* The global scrollbar rule styles the thumb; inset the track from the corners. */
	.speech-bubble-content::-webkit-scrollbar-track {
		margin: 4px 0;
	}

	.bubble-tail {
		position: absolute;
		left: -8px;
		top: 50%;
		transform: translateY(-50%);
		width: 0;
		height: 0;
		border-top: 8px solid transparent;
		border-bottom: 8px solid transparent;
		border-right: 10px solid var(--bg-secondary);
	}

	/* Docked dialog: centered above the overlay's bottom controls, tail down */
	.speech-bubble-container.docked {
		left: 50%;
		right: auto;
		top: auto;
		bottom: 108px;
		transform: translateX(-50%);
		transition: none;
		width: max-content;
		max-width: min(86%, 340px);
	}

	.docked .speech-bubble {
		max-width: 100%;
		max-height: 150px;
	}

	.docked .speech-bubble-content {
		max-height: 150px;
	}

	.bubble-tail-down {
		left: 50%;
		top: auto;
		bottom: -8px;
		transform: translateX(-50%);
		border-top: 10px solid var(--bg-secondary);
		border-left: 8px solid transparent;
		border-right: 8px solid transparent;
		border-bottom: none;
	}

	.message {
		margin: 0;
		font-size: 0.8125rem;
		line-height: 1.5;
		word-wrap: break-word;
		color: var(--text-primary);
	}

	.message.live { white-space: pre-wrap; }

	.thinking-row {
		display: flex;
		align-items: center;
		padding: 0.125rem 0;
	}

	@media (max-width: 760px) {
		/* Keep the tracked vertical position, but leave room to read the reply. */
		.speech-bubble-container:not(.docked):not(.stacked) {
			left: var(--companion-gutter, 12px) !important;
			right: auto !important;
			max-width: min(440px, calc(100% - 48px));
		}
	}

	@media (max-width: 640px) {
		.speech-bubble {
			max-width: 220px;
		}
	}
</style>
