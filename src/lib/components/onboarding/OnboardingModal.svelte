<script lang="ts">
	import { Dialog } from 'bits-ui';
	import { tick } from 'svelte';
	import { Icon } from '$lib/components/ui';
	import { modulesStore } from '$lib/stores/modules.svelte';
	import { characterStore } from '$lib/stores/character.svelte';
	import { DEFAULT_SYSTEM_PROMPT, type AppMode } from '$lib/types/character';

	import '$lib/styles/modora-modal.css';
	import './onboarding.css';
	import WelcomeStep from './steps/WelcomeStep.svelte';
	import CharacterStep from './steps/CharacterStep.svelte';
	import AvatarStep from './steps/AvatarStep.svelte';
	import ServicesStep from './steps/ServicesStep.svelte';
	import ModeStep from './steps/ModeStep.svelte';
	import CompleteStep from './steps/CompleteStep.svelte';

	interface Props {
		onComplete: () => void;
	}

	let { onComplete }: Props = $props();

	type Step = 'welcome' | 'avatar' | 'character' | 'mode' | 'chat' | 'voice' | 'complete';

	const steps: Step[] = ['welcome', 'avatar', 'character', 'mode', 'chat', 'voice', 'complete'];
	const STEP_LABELS: Record<Step, string> = {
		welcome: 'Welcome', avatar: 'Avatar', character: 'Character', mode: 'Mode',
		chat: 'Chat', voice: 'Voice', complete: 'Complete'
	};

	let currentStep = $state<Step>('welcome');

	// Form state
	let characterName = $state(characterStore.state.name || 'Modora');
	let voiceEnabled = $state(modulesStore.isModuleEnabled('speech'));
	let panel = $state<HTMLDivElement | null>(null);
	async function focusStep() {
		await tick();
		const title = panel?.querySelector<HTMLElement>('.ob-title');
		title?.setAttribute('tabindex', '-1');
		title?.focus({ preventScroll: true });
		panel?.querySelector('.ob-body')?.scrollTo(0, 0);
	}
	let systemPrompt = $state(characterStore.state.systemPrompt || DEFAULT_SYSTEM_PROMPT);
	let appMode = $state<AppMode>(characterStore.appMode);

	const currentStepIndex = $derived(steps.indexOf(currentStep));

	function goNext() {
		const nextIndex = currentStepIndex + 1;
		if (nextIndex < steps.length) {
			// Save data when leaving certain steps
			if (currentStep === 'character') {
				characterStore.updatePersona({ name: characterName.trim() || 'Modora', systemPrompt });
			}
			if (currentStep === 'mode') {
				characterStore.setAppMode(appMode);
			}

			currentStep = steps[nextIndex];
			void focusStep();
		}
	}

	function goBack() {
		const prevIndex = currentStepIndex - 1;
		if (prevIndex >= 0) {
			currentStep = steps[prevIndex];
			void focusStep();
		}
	}

	async function handleComplete() {
		// Mark onboarding complete (sets lastInteraction to prevent re-showing)
		await characterStore.markOnboardingComplete();
		onComplete();
	}

	// D2: only the X closes onboarding early; it dismisses without completing
	// setup or saving partial step state.
	function handleClose() {
		onComplete();
	}
</script>

<!-- V3.2 onboarding shell (docs/design/modora-v3.2.html). D2: the X closes
     onboarding; scrim and Escape do not close it. Completion stays on the
     final step's button. -->
<Dialog.Root open={true}><Dialog.Portal>
<div class="modal-layer onboarding-layer">
	<Dialog.Overlay class="modal-scrim" />
	<Dialog.Content bind:ref={panel} onEscapeKeydown={event => event.preventDefault()} onInteractOutside={event => event.preventDefault()}>
		{#snippet child({ props })}
		<div {...props} class="modal ob onboarding-modal">
			<Dialog.Title class="sr-only">Set up your companion</Dialog.Title>
			<Dialog.Description class="sr-only">A few short steps. Chat and voice can be set up later.</Dialog.Description>
			<div class="ob-head">
				<div class="ob-kicker"><span class="sq"></span><span>Setup wizard · {STEP_LABELS[currentStep]}</span></div>
				<div class="ob-dots" role="status" aria-label={`Setup step ${currentStepIndex + 1} of ${steps.length}`}>
					{#each steps as step, i}
						<i class:done={i < currentStepIndex} class:on={i === currentStepIndex}></i>
					{/each}
				</div>
				<button type="button" class="ob-close" aria-label="Close setup" title="Close setup" onclick={handleClose}>
					<Icon name="x" size={14} />
				</button>
			</div>
			<div class="ob-body" class:ob-welcome={currentStep === 'welcome'}>
				{#key currentStep}
				<div class="step-wrapper">
				{#if currentStep === 'welcome'}
					<WelcomeStep onNext={goNext} />
				{:else if currentStep === 'character'}
					<CharacterStep
						name={characterName}
						{systemPrompt}
						onNameChange={(v) => characterName = v}
						onSystemPromptChange={(v) => systemPrompt = v}
						onNext={goNext}
						onBack={goBack}
					/>
				{:else if currentStep === 'avatar'}
					<AvatarStep onNext={goNext} onBack={goBack} />
				{:else if currentStep === 'chat' || currentStep === 'voice'}
					<ServicesStep stage={currentStep} bind:ttsEnabled={voiceEnabled} onNext={goNext} onBack={goBack} />
				{:else if currentStep === 'mode'}
					<ModeStep
						mode={appMode}
						onModeChange={(m) => appMode = m}
						onNext={goNext}
						onBack={goBack}
					/>
				{:else if currentStep === 'complete'}
					<CompleteStep characterName={characterName.trim() || 'Modora'} onComplete={handleComplete} onBack={goBack} />
				{/if}
				</div>
				{/key}
			</div>
		</div>
		{/snippet}</Dialog.Content>
</div>
</Dialog.Portal></Dialog.Root>

