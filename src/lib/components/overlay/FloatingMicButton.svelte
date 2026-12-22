<script lang="ts">
	import { Icon } from '$lib/components/ui';
	import { sttStore } from '$lib/stores/stt.svelte';

	interface Props {
		onTranscript: (text: string) => void;
	}

	let { onTranscript }: Props = $props();

	const isListening = $derived(sttStore.isListening);
	const isTranscribing = $derived(sttStore.isTranscribing);

	function handleClick() {
		if (isTranscribing) return;

		if (isListening) {
			sttStore.stopListening();
		} else if (sttStore.isSupported()) {
			sttStore.startListening(onTranscript);
		} else {
			sttStore.showUnsupportedError();
		}
	}
</script>

{#if isListening}
	<div class="recording-container">
		<div class="listening-pill">
			<span class="listening-dot"></span>
			<span class="listening-text">Listening</span>
		</div>
		<button
			class="z-btn z-btn--signal floating-mic-btn recording"
			onclick={handleClick}
			aria-label="Stop recording"
			title="Stop recording"
		>
			<span class="icon-inner">
				<Icon name="stop" size={18} />
			</span>
			<span class="pulse-ring"></span>
		</button>
	</div>
{:else if isTranscribing}
	<div class="recording-container">
		<div class="listening-pill transcribing-pill">
			<span class="listening-text">Transcribing...</span>
		</div>
		<button
			class="z-btn floating-mic-btn transcribing"
			disabled
			aria-label="Transcribing"
		>
			<span class="icon-inner">
				<Icon name="loader" size={20} />
			</span>
		</button>
	</div>
{:else}
	<button
		class="z-btn floating-mic-btn"
		onclick={handleClick}
		aria-label="Quick voice input"
		title="Quick voice input"
	>
		<span class="icon-inner">
			<Icon name="mic" size={20} />
		</span>
	</button>
{/if}

<style>
	.floating-mic-btn {
		width: 30px;
		height: 30px;
		padding: 0;
		position: relative;
		border: 1px solid var(--in-edge);
		background: var(--l3);
		color: var(--ink-2);
		box-shadow: none;
	}

	.floating-mic-btn :global(svg) {
		width: 16px;
		height: 16px;
	}

	.floating-mic-btn:hover:not(:disabled, .recording) { background: var(--l4); color: var(--ink); }
	.floating-mic-btn.recording {
		background: var(--color-signal);
		border-color: var(--color-signal);
		color: var(--color-on-signal);
	}
	.floating-mic-btn.recording:hover { background: var(--accent-hover); border-color: var(--accent-hover); }

	.floating-mic-btn.transcribing {
		background: var(--l3);
		color: var(--ink-2);
		cursor: wait;
	}

	.floating-mic-btn.transcribing .icon-inner {
		animation: spin 1s linear infinite;
	}

	@keyframes spin {
		from { transform: rotate(0deg); }
		to { transform: rotate(360deg); }
	}

	.icon-inner {
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.pulse-ring {
		position: absolute;
		inset: -4px;
		border-radius: 50%;
		border: 2px solid var(--accent);
		opacity: 0.4;
		pointer-events: none;
		animation: pulse-ring-anim 1.5s ease-out infinite;
	}

	@keyframes pulse-ring-anim {
		0% {
			transform: scale(1);
			opacity: 0.4;
		}
		100% {
			transform: scale(1.4);
			opacity: 0;
		}
	}

	.recording-container {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.5rem;
		position: relative;
	}

	.listening-pill {
		padding: 0.25rem 0.75rem;
		display: flex;
		align-items: center;
		gap: 0.375rem;
		font: 800 11px/1.3 var(--font-display);
		letter-spacing: 0.02em;
		white-space: nowrap;
		background: var(--z-paper);
		border: var(--z-stroke-width) solid var(--z-ink);
		color: var(--color-signal-text);
		box-shadow: 2px 2px 0 var(--z-shadow);
		animation: pill-appear 0.25s ease-out;
	}

	.transcribing-pill {
		color: var(--color-text-muted);
	}

	.listening-dot {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: currentColor;
		animation: dot-blink 1.2s ease-in-out infinite;
	}

	@keyframes dot-blink {
		0%, 100% { opacity: 1; }
		50% { opacity: 0.3; }
	}

	@keyframes pill-appear {
		from {
			opacity: 0;
			transform: translateY(4px) scale(0.9);
		}
		to {
			opacity: 1;
			transform: translateY(0) scale(1);
		}
	}
	@media (pointer: coarse) { button { min-width: 44px; min-height: 44px; } }
	@media (prefers-reduced-motion: reduce) {
		.pulse-ring, .listening-pill, .listening-dot, .floating-mic-btn.transcribing .icon-inner { animation: none; }
	}
</style>
