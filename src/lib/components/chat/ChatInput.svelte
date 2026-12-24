<script lang="ts">
	import { Icon } from '$lib/components/ui';
	import { sttStore } from '$lib/stores/stt.svelte';
	import { modulesStore } from '$lib/stores/modules.svelte';
	import { chatDraftStore } from '$lib/stores/chat-draft.svelte';
	import { chatStore } from '$lib/stores/chat.svelte';
	import { cancelActiveTurn } from '$lib/services/chat/companion-chat';
	import { queueFiles, showVisionHint } from './attach-files';
	import { unlockAudioContext } from '$lib/services/tts';
	import { type PreparedImage } from '$lib/services/storage/keepsakes';
	import CompanionStats from '$lib/components/ui/CompanionStats.svelte';
	import AudioVisualizer from './AudioVisualizer.svelte';
	import { pop, fadeFast } from '$lib/utils/motion';

	interface Props {
		onSend: (content: string, images?: PreparedImage[]) => void;
		disabled?: boolean;
		visionCapable?: boolean;
		/** Overlay window: image-showing is disabled (no native file dialog / drop). */
		overlay?: boolean;
	}

	let { onSend, disabled = false, visionCapable = true, overlay = false }: Props = $props();

	let textareaRef = $state<HTMLTextAreaElement | null>(null);
	let fileInput = $state<HTMLInputElement | null>(null);

	const isListening = $derived(sttStore.isListening);
	const isTranscribing = $derived(sttStore.isTranscribing);
	const audioLevel = $derived(sttStore.audioLevel);
	const displayTranscript = $derived(sttStore.displayTranscript);

	const hasContent = $derived(
		chatDraftStore.draft.trim().length > 0 ||
			displayTranscript.trim().length > 0 ||
			chatDraftStore.pending.length > 0
	);

	function openPicker() {
		if (overlay) return;
		if (!visionCapable) {
			showVisionHint();
			return;
		}
		fileInput?.click();
	}

	async function handlePicked(files: FileList | null) {
		await queueFiles(files, visionCapable);
		if (fileInput) fileInput.value = '';
	}

	// Single send path: text plus any queued images
	function doSend() {
		if (disabled) return;
		const { text, images } = chatDraftStore.takeAll();
		if (!text && images.length === 0) return;
		// Inside the gesture, before any await: iOS Safari refuses later. Only unlock
		// when speech is enabled; the startup prewarm already paid the first
		// WebKitGTK/PipeWire resume cost when speech is on, so this is a cheap
		// check unless a browser's autoplay policy left the context suspended.
		if (modulesStore.isModuleEnabled('speech')) unlockAudioContext();
		// Keep focus through the pending reply, including a touch on Send.
		textareaRef?.focus({ preventScroll: true });
		onSend(text, images);
		if (textareaRef) textareaRef.scrollLeft = 0;
	}

	function handleSubmit(e: SubmitEvent) {
		e.preventDefault();
		doSend();
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
			e.preventDefault();
			doSend();
		}
	}

	function handleMicClick() {
		if (isTranscribing) return;
		if (isListening) {
			sttStore.stopListening();
			return;
		}
		if (!sttStore.isSupported()) {
			sttStore.showUnsupportedError();
			return;
		}
		// STT creates its own AudioContext only once it actually starts listening;
		// the shared TTS context is irrelevant here and must not be touched.
		sttStore.startListening((text) => {
			onSend(text);
		});
	}
</script>

<div class="chat-input" class:stacked={!overlay}>
	{#if chatDraftStore.pending.length > 0}
		<div class="pending-row" out:fadeFast={{ duration: 150 }}>
			{#each chatDraftStore.pending as p (p.image.id)}
				<div
					class="pending-chip"
					in:pop={{ duration: 200, y: 6, scale: 0.9 }}
					out:fadeFast={{ duration: 120 }}
				>
					<img src={p.url} alt="To show her" />
					<button
						type="button"
						class="remove-chip"
						aria-label="Remove image"
						onclick={() => chatDraftStore.removePending(p.image.id)}
					>
						<Icon name="x" size={12} />
					</button>
				</div>
			{/each}
		</div>
	{/if}
	<form class="chat-form" onsubmit={handleSubmit}>
		{#if !overlay}
			<input
				bind:this={fileInput}
				type="file"
				accept="image/*"
				multiple
				style="display:none"
				onchange={(e) => handlePicked(e.currentTarget.files)}
			/>
		{/if}
		<div class="input-wrapper" class:recording={isListening} class:transcribing={isTranscribing}>
			{#if isTranscribing}
				<div class="transcribing-label">Transcribing...</div>
				<button type="button" class="mic-btn recording" disabled aria-label="Transcribing">
					<Icon name="loader" size={20} />
				</button>
			{:else if isListening}
				<AudioVisualizer {audioLevel} transcript={displayTranscript} />
				<button
					type="button"
					class="mic-btn recording"
					onclick={() => sttStore.stopListening()}
					aria-label="Stop recording"
					title="Stop recording"
				>
					<Icon name="stop" size={16} />
				</button>
			{:else}
				<!-- Main composers wrap; the compact desktop overlay stays on one line. -->
				<textarea
					bind:this={textareaRef}
					bind:value={chatDraftStore.draft}
					onkeydown={handleKeydown}
					aria-label="Message"
					aria-busy={disabled}
					placeholder="Type a message..."
					rows={overlay ? 1 : 2}
					wrap={overlay ? 'off' : 'soft'}
					readonly={disabled}></textarea>
				{#if !overlay}<div class="stats-slot"><CompanionStats /></div>{/if}
				{#if !overlay}
					<button
						type="button"
						class="mic-btn attach-btn"
						class:vision-off={!visionCapable}
						onclick={openPicker}
						{disabled}
						aria-label="Attach an image"
						title={visionCapable ? 'Attach an image' : 'This model cannot see images'}
					>
						<Icon name="paperclip" size={20} />
					</button>
				{/if}

				<button
					type="button"
					class="mic-btn voice-btn"
					onclick={handleMicClick}
					{disabled}
					aria-label="Voice input"
					title="Voice input"
				>
					<Icon name="mic" size={20} />
				</button>
				{#if chatStore.isLoading}
					<button
						type="button"
						class="mic-btn send-btn"
						onclick={cancelActiveTurn}
						aria-label="Stop reply"
						title="Stop reply"
					>
						<Icon name="stop" size={16} />
					</button>
				{:else}
					<button
						type="submit"
						class="mic-btn send-btn"
						disabled={disabled || !hasContent}
						aria-label="Send message"
						title="Send message"
					>
						<Icon name="send" size={20} />
					</button>
				{/if}
			{/if}
		</div>
	</form>
</div>

<style>
	/* Fill the composer row while allowing it to shrink beside the avatar. */
	.chat-input {
		flex: 1;
		min-width: 0;
	}

	.chat-form {
		flex: 1;
		min-width: 0;
	}

	.pending-row {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		margin-bottom: 0.5rem;
		padding: 0 0.5rem;
	}

	.pending-chip {
		position: relative;
		width: 56px;
		height: 56px;
		cursor: pointer;
		transition: transform 0.25s cubic-bezier(0.34, 1.56, 0.64, 1);
	}

	.pending-chip:hover {
		transform: translateY(-2px);
		z-index: 2;
	}

	.pending-chip img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		border-radius: var(--radius-md);
		border: 1px solid var(--border-light);
		box-shadow: var(--shadow-sm);
		transition:
			box-shadow 0.2s ease,
			border-color 0.2s ease;
	}

	.pending-chip:hover img {
		border-color: var(--accent);
		box-shadow: none;
	}

	.remove-chip {
		position: absolute;
		top: -5px;
		right: -5px;
		width: 19px;
		height: 19px;
		border: 2px solid var(--bg-primary);
		border-radius: var(--control-radius, var(--radius-md));
		background: var(--color-error-fill);
		color: var(--color-error-contrast);
		display: flex;
		align-items: center;
		justify-content: center;
		cursor: pointer;
		padding: 0;
		box-shadow: var(--shadow-sm);
		opacity: 0;
		transform: scale(0.4);
		transition:
			opacity 0.16s ease,
			transform 0.22s cubic-bezier(0.34, 1.56, 0.64, 1);
	}

	.pending-chip:hover .remove-chip {
		opacity: 1;
		transform: scale(1);
	}

	.remove-chip:hover {
		transform: scale(1.2);
	}

	/* Gray input surface, shared by both variants. Fixed height so swapping
	   between typing, listening, and transcribing never resizes the pill */
	.input-wrapper {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		background: var(--bg-primary);
		border: var(--chat-frame-width, 1px) solid var(--chat-frame-color, var(--border-subtle));
		backdrop-filter: none;
		-webkit-backdrop-filter: none;
		border-radius: var(--chat-frame-radius, var(--radius-lg));
		padding: 0.5rem;
		/* 44px buttons + 0.5rem padding either side: the pill's original stature */
		height: 60px;
		box-shadow: var(--shadow-xs);
		transition: box-shadow 0.2s;
	}

	.input-wrapper:focus-within {
		outline: var(--z-focus-width) solid var(--color-focus);
		outline-offset: var(--z-focus-offset);
	}

	.input-wrapper.recording {
		box-shadow: 0 0 0 3px var(--accent-muted);
	}

	.input-wrapper.transcribing {
		box-shadow:
			0 0 0 3px var(--accent-muted),
			var(--shadow-md);
	}

	/* ZInput (§4.13): field surface, hard shadow and a roomy inset so the draft,
	   mood selector and tool icons stay clear of the square frame's inner edges. */
	.stacked .input-wrapper {
		border-radius: var(--chat-frame-radius, var(--radius-xl));
		border: var(--chat-frame-width, 1px) solid var(--chat-frame-color, var(--border-subtle));
		background: var(--z-hi);
		box-shadow: 3px 3px 0 var(--z-shadow);
		height: auto;
		min-height: 116px;
		min-width: 0;
		gap: 0.25rem 0.5rem;
		padding: 14px;
		backdrop-filter: none;
		-webkit-backdrop-filter: none;
	}
	.stacked .input-wrapper:not(.recording):not(.transcribing) {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto auto auto;
		grid-template-areas: 'message message message message' 'stats attach voice send';
	}
	.stats-slot {
		grid-area: stats;
		min-width: 0;
	}
	.stacked .attach-btn {
		grid-area: attach;
		justify-self: start;
	}
	.stacked .voice-btn {
		grid-area: voice;
	}
	.stacked .send-btn {
		grid-area: send;
	}
	/* Voice states own the frame: a dashed signal border reads in both themes,
	   even where the idle frame is already signal. */
	.stacked .input-wrapper.recording,
	.stacked .input-wrapper.transcribing {
		border-color: var(--color-signal);
		border-style: dashed;
	}
	/* State = word + dot: the existing Listening/Transcribing words get the dot. */
	.stacked .transcribing-label::before,
	.stacked .input-wrapper.recording :global(.transcript)::before {
		content: '';
		display: inline-block;
		width: 8px;
		height: 8px;
		margin-inline-end: 6px;
		border-radius: 50%;
		background: var(--color-signal-text);
	}

	.stacked .pending-row {
		margin-bottom: 0.35rem;
		padding: 0 0.25rem;
	}

	/* S15/T9m: floating V3 composer for Companion Immersive and Avatar completo only.
	   Docked 50/50, 70/30 and the overlay keep their own composer recipes. */
	:global(.bottom-chat-bar:not(.overlay)) .stacked .input-wrapper,
	:global(.layout-full) :global(.chat-window) .stacked .input-wrapper,
	:global(.main-content.docked-chat:not(.layout-full)) .stacked .input-wrapper {
		border: 1px solid var(--color-signal);
		border-radius: 0;
		background: var(--l1);
		box-shadow: var(--sh-card);
		min-height: 0;
		padding: 0 8px 8px 10px;
		gap: 6px 8px;
	}
	:global(.bottom-chat-bar:not(.overlay)) .stacked .input-wrapper.recording,
	:global(.bottom-chat-bar:not(.overlay)) .stacked .input-wrapper.transcribing,
	:global(.layout-full) :global(.chat-window) .stacked .input-wrapper.recording,
	:global(.layout-full) :global(.chat-window) .stacked .input-wrapper.transcribing,
	:global(.main-content.docked-chat:not(.layout-full)) .stacked .input-wrapper.recording,
	:global(.main-content.docked-chat:not(.layout-full)) .stacked .input-wrapper.transcribing {
		border-color: var(--color-signal);
		border-style: dashed;
	}
	:global(.bottom-chat-bar:not(.overlay)) .stacked textarea,
	:global(.layout-full) :global(.chat-window) .stacked textarea,
	:global(.main-content.docked-chat:not(.layout-full)) .stacked textarea {
		padding: 12px 6px 4px 4px;
	}
	:global(.bottom-chat-bar:not(.overlay)) .stacked :is(.attach-btn, .voice-btn),
	:global(.layout-full) :global(.chat-window) .stacked :is(.attach-btn, .voice-btn),
	:global(.main-content.docked-chat:not(.layout-full)) .stacked :is(.attach-btn, .voice-btn) {
		width: 28px;
		height: 28px;
		border: 1px solid var(--in-edge);
		background: transparent;
		color: var(--ink-2);
		box-shadow: none;
	}
	:global(.bottom-chat-bar:not(.overlay)) .stacked :is(.attach-btn, .voice-btn):hover:not(:disabled),
	:global(.layout-full) :global(.chat-window) .stacked :is(.attach-btn, .voice-btn):hover:not(:disabled),
	:global(.main-content.docked-chat:not(.layout-full)) .stacked :is(.attach-btn, .voice-btn):hover:not(:disabled) {
		background: var(--l3);
		color: var(--ink);
	}
	:global(.bottom-chat-bar:not(.overlay)) .stacked :is(.attach-btn, .voice-btn):active:not(:disabled),
	:global(.layout-full) :global(.chat-window) .stacked :is(.attach-btn, .voice-btn):active:not(:disabled),
	:global(.main-content.docked-chat:not(.layout-full)) .stacked :is(.attach-btn, .voice-btn):active:not(:disabled) {
		box-shadow: none;
		transform: none;
	}
	:global(.bottom-chat-bar:not(.overlay)) .stacked .mic-btn.send-btn,
	:global(.layout-full) :global(.chat-window) .stacked .mic-btn.send-btn,
	:global(.main-content.docked-chat:not(.layout-full)) .stacked .mic-btn.send-btn {
		width: 34px;
		height: 28px;
		border: 1px solid var(--color-signal);
		background: var(--color-signal);
		color: var(--color-on-signal);
		box-shadow: none;
		isolation: auto;
	}
	:global(.bottom-chat-bar:not(.overlay)) .stacked .send-btn::before,
	:global(.layout-full) :global(.chat-window) .stacked .send-btn::before,
	:global(.main-content.docked-chat:not(.layout-full)) .stacked .send-btn::before {
		display: none;
	}
	:global(.bottom-chat-bar:not(.overlay)) .stacked .mic-btn.send-btn:is(:hover, :active):not(:disabled),
	:global(.layout-full) :global(.chat-window) .stacked .mic-btn.send-btn:is(:hover, :active):not(:disabled),
	:global(.main-content.docked-chat:not(.layout-full)) .stacked .mic-btn.send-btn:is(:hover, :active):not(:disabled) {
		background: var(--accent-hover);
		color: var(--color-on-signal);
	}
	:global(.bottom-chat-bar:not(.overlay)) .stacked :global(.companion-stats-trigger),
	:global(.layout-full) :global(.chat-window) .stacked :global(.companion-stats-trigger),
	:global(.main-content.docked-chat:not(.layout-full)) .stacked :global(.companion-stats-trigger) {
		height: 26px;
		min-height: 26px;
		padding: 0 8px;
		border: 1px solid var(--in-edge);
		border-radius: 0;
		background: transparent;
		box-shadow: none;
		color: var(--ink-2);
		font: 700 10.5px/1 var(--font-display);
		letter-spacing: 0.04em;
		gap: 8px;
	}
	:global(.bottom-chat-bar:not(.overlay)) .stacked :global(.companion-stats-trigger:hover),
	:global(.layout-full) :global(.chat-window) .stacked :global(.companion-stats-trigger:hover),
	:global(.main-content.docked-chat:not(.layout-full)) .stacked :global(.companion-stats-trigger:hover) {
		background: var(--l3);
		color: var(--ink);
	}
	:global(.bottom-chat-bar:not(.overlay)) .stacked :global(.companion-stats-trigger .z-chip__indicator),
	:global(.layout-full) :global(.chat-window) .stacked :global(.companion-stats-trigger .z-chip__indicator),
	:global(.main-content.docked-chat:not(.layout-full)) .stacked :global(.companion-stats-trigger .z-chip__indicator) {
		width: 8px;
		height: 8px;
		border: 1px solid var(--ink-2);
	}
	:global(.bottom-chat-bar:not(.overlay)) .stacked :global(.companion-stats-trigger > svg),
	:global(.layout-full) :global(.chat-window) .stacked :global(.companion-stats-trigger > svg),
	:global(.main-content.docked-chat:not(.layout-full)) .stacked :global(.companion-stats-trigger > svg) {
		width: 11px;
		height: 11px;
	}

	/* V32-5: Docked 50/50 and 70/30 share the V3.2 composer recipe. Contrast
	   substitutions are scoped here: prototype ink-3 placeholder fails 4.5:1 on
	   L1, Day signal border fails 3:1 on L1, and Night in-edge borders fail 3:1
	   on L1/L3. The enabled vision-off affordance stays at 1.0 opacity. */
	:global(.main-content.docked-chat:not(.layout-full)) .stacked .input-wrapper {
		width: calc(100% - 16px);
		max-width: 752px;
		margin: 0 auto 5px;
	}
	:global(html:not(.dark)) :global(.main-content.docked-chat:not(.layout-full)) .stacked .input-wrapper {
		border-color: var(--color-key-signal-edge);
	}
	:global(.main-content.docked-chat:not(.layout-full)) .stacked .mic-btn.send-btn {
		border-color: var(--act-edge);
		box-shadow: var(--sh-seg);
	}
	:global(.main-content.docked-chat:not(.layout-full)) .stacked .mic-btn.send-btn:is(:hover, :active):not(:disabled) {
		background: var(--signal-hi);
		color: var(--color-on-signal);
	}
	:global(.main-content.docked-chat:not(.layout-full)) .stacked :is(.attach-btn, .voice-btn):active:not(:disabled),
	:global(.main-content.docked-chat:not(.layout-full)) .stacked .mic-btn.send-btn:active:not(:disabled) {
		transform: translate(2px, 2px);
	}
	:global(.main-content.docked-chat:not(.layout-full)) .stacked .send-btn:disabled {
		cursor: not-allowed;
	}
	:global(html.dark) :global(.main-content.docked-chat:not(.layout-full)) .stacked :is(.attach-btn, .voice-btn),
	:global(html.dark) :global(.main-content.docked-chat:not(.layout-full)) .stacked :global(.companion-stats-trigger) {
		border-color: var(--ink-3);
	}
	:global(html.dark) :global(.main-content.docked-chat:not(.layout-full)) .stacked :is(.attach-btn, .voice-btn):hover:not(:disabled),
	:global(html.dark) :global(.main-content.docked-chat:not(.layout-full)) .stacked :global(.companion-stats-trigger:hover) {
		border-color: var(--ink-2);
	}
	:global(.main-content.docked-chat:not(.layout-full)) .stacked :global(.companion-stats-trigger[data-state='open']),
	:global(.main-content.docked-chat:not(.layout-full)) .stacked :global(.companion-stats-trigger[data-state='open']:hover) {
		background: var(--color-action);
		color: var(--color-on-action);
	}
	:global(.main-content.docked-chat:not(.layout-full)) .stacked .attach-btn.vision-off {
		opacity: 1;
		color: var(--ink-3);
	}

	.transcribing-label {
		flex: 1;
		padding: 0.625rem 0.5rem;
		font-size: 0.9rem;
		color: var(--text-tertiary);
		font-style: italic;
	}

	textarea {
		flex: 1;
		min-width: 0;
		padding: 0.625rem 0.5rem;
		border: none;
		background: transparent;
		color: var(--text-primary);
		font-size: 1rem;
		resize: none;
		outline: none;
		font-family: inherit;
		line-height: 1.5;
		height: calc(1.5em + 1rem);
		white-space: nowrap;
		overflow-x: auto;
		overflow-y: hidden;
		scrollbar-width: none;
	}

	textarea::-webkit-scrollbar {
		display: none;
	}

	.stacked textarea {
		grid-area: message;
		width: 100%;
		font: 400 16px/1.5 var(--font-ui);
		padding: 0.375rem 0.5rem;
		height: 64px;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		overflow-y: auto;
		scrollbar-width: thin;
	}

	textarea::placeholder {
		color: var(--text-tertiary);
	}

	textarea[readonly] {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.mic-btn {
		width: 44px;
		height: 44px;
		border: none;
		border-radius: var(--control-radius, var(--radius-md));
		cursor: pointer;
		display: flex;
		align-items: center;
		justify-content: center;
		transition:
			background 0.2s,
			color 0.2s,
			box-shadow 0.2s,
			transform 0.15s;
		flex-shrink: 0;
		position: relative;
		background: transparent;
		color: var(--text-tertiary);
	}

	.stacked .mic-btn {
		width: 34px;
		height: 34px;
		border-radius: 0;
	}
	/* Attach and voice take the plain ZBtn tone; send is the signal key. */
	.stacked :is(.attach-btn, .voice-btn) {
		border: 2px solid var(--z-ink);
		background: var(--z-paper);
		color: var(--color-text);
		box-shadow: 2px 2px 0 var(--z-shadow);
	}
	.stacked :is(.attach-btn, .voice-btn):active:not(:disabled) {
		box-shadow: 1px 1px 0 var(--z-shadow);
		transform: translate(1px, 1px);
	}
	.stacked .mic-btn.send-btn {
		width: 54px;
		background: transparent;
		color: var(--color-on-signal);
		isolation: isolate;
	}
	.stacked .send-btn::before {
		content: '';
		position: absolute;
		inset: 0;
		z-index: -1;
		background: var(--send-paint, var(--color-signal));
		/* Clip the paint, not the focusable button or its external outline. */
		clip-path: polygon(0 0, 100% 0, 100% 100%, 14px 100%, 0 calc(100% - 14px));
	}
	.stacked .mic-btn.send-btn:is(:hover, :active):not(:disabled) {
		background: transparent;
		--send-paint: var(--accent-hover);
	}

	.stacked .pending-chip {
		width: 44px;
		height: 44px;
	}

	.mic-btn:hover:not(:disabled) {
		color: var(--text-primary);
		background: var(--bg-tertiary);
	}

	.mic-btn:active:not(:disabled) {
		transform: scale(0.94);
	}

	.mic-btn.vision-off {
		opacity: 0.45;
	}

	.mic-btn.recording {
		background: var(--accent);
		color: var(--accent-contrast);
		animation: recording-pulse 1.6s ease-in-out infinite;
	}

	.mic-btn.recording:hover {
		background: var(--accent-hover);
	}

	.mic-btn.recording:disabled {
		opacity: 0.7;
		cursor: wait;
		animation: none;
	}

	@keyframes recording-pulse {
		0%,
		100% {
			box-shadow: 0 0 0 0 var(--accent-muted);
		}
		50% {
			box-shadow: 0 0 0 6px transparent;
		}
	}

	.send-btn {
		background: var(--accent);
		color: var(--accent-contrast);
	}
	.send-btn:hover:not(:disabled) {
		background: var(--accent-hover);
		color: var(--accent-contrast);
	}
	.send-btn:disabled {
		opacity: 0.4;
		cursor: default;
	}
	.pending-chip:focus-within .remove-chip {
		opacity: 1;
		transform: scale(1);
	}
	@media (pointer: coarse) {
		.remove-chip {
			opacity: 1;
			transform: scale(1);
		}

		.stacked .mic-btn {
			width: 44px;
			height: 44px;
		}
		.stacked .mic-btn.send-btn {
			width: 54px;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.mic-btn.recording {
			animation: none;
		}
	}
</style>
