<script lang="ts">
	import type { Scene, SceneChoice, EventType } from '$lib/types/events';
	import type { StateUpdates } from '$lib/types/character';
	import { Icon } from '$lib/components/ui';
	import { Dialog } from 'bits-ui';
	import { tick } from 'svelte';
	import { nextPhase, type ScenePhase } from './scene-flow';
	import { pop } from '$lib/utils/motion';

	interface Props {
		scene: Scene;
		/** She is still writing the scene; hold on a waiting state. */
		pending?: boolean;
		eventName: string;
		eventType?: EventType;
		companionName?: string;
		overlay?: boolean;
		onComplete: (choiceIndex?: number, stateChanges?: Partial<StateUpdates>) => void;
		onClose: () => void;
	}

	let { scene, pending = false, eventName, eventType, companionName = 'Companion', overlay = false, onComplete, onClose }: Props = $props();

	// Get icon based on event type
	const eventIcon = $derived.by(() => {
		switch (eventType) {
			case 'milestone': return 'sparkles';
			case 'anniversary': return 'calendar';
			case 'conditional': return 'heart';
			case 'scheduled': return 'clock';
			case 'random': return 'shuffle';
			default: return 'sparkles';
		}
	});

	let phase = $state<ScenePhase>('intro');
	let selectedChoice = $state<SceneChoice | null>(null);
	let selectedChoiceIndex = $state<number | null>(null);

	// Skip intro if not present (once the scene is final)
	$effect(() => {
		if (!pending && phase === 'intro' && scene && !scene.intro) {
			phase = 'dialogue';
		}
	});

	function advance() {
		if (pending) return;
		const next = nextPhase(phase, scene);
		if (next === null) return;
		if (next === 'complete') {
			completeScene();
		} else {
			phase = next;
		}
	}

	// Clicks anywhere on the card advance the narrative. Buttons (close,
	// continue, choices) handle themselves, and advance() ignores the choices phase.
	function handleContainerClick(e: MouseEvent) {
		if (e.target instanceof Element && e.target.closest('button')) return;
		advance();
	}

	// Each beat hands focus to its action: Continue, Finish, or the first choice.
	// While she is still writing, the card itself holds focus.
	let card = $state<HTMLElement | null>(null);
	$effect(() => {
		void phase;
		void pending;
		tick().then(() => (card?.querySelector<HTMLElement>('.phase-wrap button:not(:disabled)') ?? card)?.focus());
	});

	function handleChoice(index: number) {
		if (!scene?.choices) return;

		selectedChoice = scene.choices[index];
		selectedChoiceIndex = index;
		phase = 'response';
	}

	function completeScene() {
		if (selectedChoice) {
			onComplete(selectedChoiceIndex ?? undefined, selectedChoice.stateChanges);
		} else {
			onComplete();
		}
	}
</script>

<Dialog.Root open={true} onOpenChange={(open) => { if (!open) onClose(); }}>
<Dialog.Portal>
	{#if !overlay}<Dialog.Overlay class="ui-dialog-backdrop scene-backdrop" />{/if}
	<Dialog.Content interactOutsideBehavior="ignore" onOpenAutoFocus={(e) => e.preventDefault()}>
	{#snippet child({ props })}
	<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
	<div {...props} class="scene-container ui-dialog" bind:this={card} in:pop|global={{ duration: 240, y: 18, base: 'translateX(-50%)' }} onclick={handleContainerClick}>
		<div class="scene-header">
			<Dialog.Title>
				{#snippet child({ props })}
					<h2 {...props} class="event-title">
						<Icon name={eventIcon} size={14} />
						<span>{eventName}</span>
					</h2>
				{/snippet}
			</Dialog.Title>
			<button class="scene-close" onclick={onClose} aria-label="Close" title="Close">
				<Icon name="x" size={14} />
			</button>
		</div>

		<div class="scene-content">
			<!-- Each narrative phase fades in on its own beat -->
			{#key pending ? 'pending' : phase}
				<div class="phase-wrap" in:pop={{ duration: 260, y: 10 }}>
			{#if pending}
				<div class="scene-waiting" role="status" aria-label="{companionName} is writing">
					<div class="speaker-name">{companionName}</div>
					<div class="waiting-dots" aria-hidden="true"><span></span><span></span><span></span></div>
					<div class="scene-actions"><button class="btn btn-primary btn-sm" disabled>Continue</button></div>
				</div>
			{:else if phase === 'intro' && scene.intro}
				<div class="scene-intro">
					<p class="intro-text">{scene.intro}</p>
					<div class="scene-actions">
						<div class="hint">Click to continue</div>
						<button class="btn btn-primary btn-sm" onclick={advance}>Continue</button>
					</div>
				</div>
			{/if}

			<!-- Dialogue phase -->
			{#if phase === 'dialogue' && scene.dialogue}
				<div class="scene-dialogue">
					<div class="scene-quote">
						<div class="speaker-name">{companionName}</div>
						<p class="dialogue-text">"{scene.dialogue}"</p>
					</div>
					<div class="scene-actions">
						<div class="hint">Click to continue</div>
						{#if !scene.choices || scene.choices.length === 0}
							<button class="btn btn-primary btn-sm" onclick={advance}>Continue</button>
						{/if}
					</div>
				</div>
			{/if}

			<!-- Choices phase -->
			{#if phase === 'choices' && scene.choices}
				<div class="scene-choices">
					<div class="scene-quote">
						<div class="speaker-name">{companionName}</div>
						<p class="dialogue-text">"{scene.dialogue}"</p>
					</div>
					<div class="choice-grid" role="group" aria-label="Choices">
						{#each scene.choices as choice, index}
							<button type="button" class="choice-btn" onclick={() => handleChoice(index)}>
								<span class="choice-main"><span class="choice-number">{index + 1}</span><span class="choice-text">{choice.text}</span></span>
								<small class="choice-hint" aria-hidden="true">Choose</small>
							</button>
						{/each}
					</div>
				</div>
			{/if}

			<!-- Response phase (after choice) -->
			{#if phase === 'response' && selectedChoice}
				<div class="scene-response">
					<div class="your-choice">
						<span class="choice-label">You said:</span>
						<p class="choice-text">"{selectedChoice.text}"</p>
					</div>
					<div class="scene-quote">
						<div class="speaker-name">{companionName}</div>
						<p class="dialogue-text">"{selectedChoice.response}"</p>
					</div>
					<div class="scene-actions">
						<div class="hint">Click to continue</div>
						<button class="btn btn-primary btn-sm" onclick={advance}>Continue</button>
					</div>
				</div>
			{/if}

			<!-- Outro phase -->
			{#if phase === 'outro' && scene.outro}
				<div class="scene-outro">
					<p class="outro-text">{scene.outro}</p>
					<div class="scene-actions">
						<div class="hint">Click to continue</div>
						<button class="btn btn-primary btn-sm" onclick={advance}>Finish</button>
					</div>
				</div>
			{/if}
				</div>
			{/key}
		</div>
	</div>
	{/snippet}
	</Dialog.Content>
</Dialog.Portal>
</Dialog.Root>

<style>
	:global(html:has(.app, .overlay-app) .ui-dialog-backdrop.scene-backdrop) {
		background: linear-gradient(180deg, rgba(0, 0, 0, 0.25), rgba(0, 0, 0, 0.55));
		-webkit-backdrop-filter: none;
		backdrop-filter: none;
	}

	:global(html:has(.app, .overlay-app) .scene-container.ui-dialog) {
		top: auto;
		left: 50%;
		bottom: 24px;
		transform: translateX(-50%);
		width: min(640px, calc(100vw - 40px));
		max-height: calc(100dvh - 48px);
		margin: 0;
		padding: 18px;
		display: flex;
		flex-direction: column;
		gap: 14px;
		background: var(--l2);
		border: 1px solid var(--edge);
		border-radius: 0;
		box-shadow: var(--sh-card);
		-webkit-backdrop-filter: none;
		backdrop-filter: none;
	}

	/* Header */
	.scene-header { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; padding: 0; background: none; }
	.event-title { display: flex; align-items: center; gap: 8px; margin: 0; color: var(--ink); font-family: var(--font-mono); font-size: 12px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; }
	.scene-close { width: 34px; height: 34px; padding: 0; flex: none; display: inline-flex; align-items: center; justify-content: center; background: transparent; border: 1px solid transparent; color: var(--ink-3); cursor: pointer; transition: background 0.1s ease, color 0.1s ease; }
	.scene-close:hover { background: var(--l3); color: var(--ink); }

	/* Content */
	.scene-content { padding: 14px; display: flex; gap: 14px; align-items: flex-end; min-height: 112px; background: var(--l1); border: 1px solid var(--hairline); }
	.phase-wrap { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 10px; }
	.scene-intro, .scene-dialogue, .scene-choices, .scene-response, .scene-outro, .scene-waiting { display: flex; flex-direction: column; gap: 10px; }
	.scene-quote { display: flex; flex-wrap: wrap; align-items: baseline; column-gap: 4px; }
	.intro-text, .outro-text, .dialogue-text { margin: 0; color: var(--ink-2); font-size: 13.5px; line-height: 1.55; }
	.intro-text, .outro-text { text-align: left; font-style: normal; }
	.speaker-name { margin: 0; padding: 0; color: var(--ink); font-size: 13.5px; font-weight: 700; line-height: 1.55; }
	.scene-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 10px; padding: 0 3px 3px 0; }
	.scene-container .btn.btn-primary { height: 30px; min-height: 30px; padding: 0 10px; border: 1px solid var(--act-edge); border-radius: 0; background: var(--signal); color: var(--on-signal); font-family: var(--font-ui); font-size: 11.5px; font-weight: 700; line-height: 1.45; box-shadow: var(--sh-act); }
	.scene-container .btn.btn-primary:hover:not(:disabled) { background: var(--signal-hi); }
	.scene-container .btn.btn-primary:active:not(:disabled) { transform: translate(3px, 3px); box-shadow: none; }
	.scene-container .btn.btn-primary:disabled { opacity: 0.45; cursor: not-allowed; transform: none; box-shadow: none; }
	.hint { margin: 0; color: var(--ink-3); font-size: 12px; line-height: 1.45; }
	.your-choice { background: var(--l3); border: 1px solid var(--in-edge); padding: 11px 12px; border-radius: 0; font-size: 13px; line-height: 1.5; color: var(--ink-2); }
	.choice-label { display: block; margin-bottom: 3px; color: var(--ink-3); font-family: var(--font-mono); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; line-height: 1.3; text-transform: uppercase; }
	.your-choice .choice-text { margin: 0; color: var(--ink-2); font-size: 13px; }
	.choice-grid { display: flex; flex-direction: column; gap: 8px; }
	.choice-btn { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 11px 12px; text-align: left; background: var(--l3); border: 1px solid var(--btn-edge); border-radius: 0; box-shadow: var(--sh-seg); color: var(--ink); font-family: var(--font-ui); font-size: 13px; font-weight: 500; cursor: pointer; transition: background 0.1s ease, border-color 0.1s ease; }
	.choice-btn:hover { background: var(--l4); border-color: var(--signal); }
	.choice-btn:active { transform: translate(2px, 2px); box-shadow: none; }
	.choice-main { display: flex; align-items: center; gap: 10px; min-width: 0; }
	.choice-number { display: inline-block; padding: 3px 7px; border: 1px solid var(--in-edge); background: var(--l3); color: var(--ink-2); font-family: var(--font-mono); font-size: 9.5px; letter-spacing: 0.1em; text-transform: uppercase; white-space: nowrap; }
	.choice-btn .choice-text { font-size: 13px; font-weight: 500; line-height: 1.45; }
	.choice-hint { flex: none; color: var(--ink-3); font-family: var(--font-mono); font-size: 9.5px; letter-spacing: 0.1em; }

	.waiting-dots { display: flex; gap: 0.375rem; padding: 0; }
	.waiting-dots span { width: 6px; height: 6px; border-radius: var(--radius-full); background: var(--ink-3); animation: dot-pulse 1.2s ease-in-out infinite; }
	.waiting-dots span:nth-child(2) { animation-delay: 0.15s; }
	.waiting-dots span:nth-child(3) { animation-delay: 0.3s; }

	@keyframes dot-pulse {
		0%, 80%, 100% { opacity: 0.3; transform: translateY(0); }
		40% { opacity: 1; transform: translateY(-3px); }
	}

	@media (prefers-reduced-motion: reduce) {
		.waiting-dots span { animation: none; opacity: 0.6; }
	}
</style>
