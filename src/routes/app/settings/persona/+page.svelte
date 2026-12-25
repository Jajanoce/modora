<script lang="ts">
	import ConfirmDialog from '$lib/components/ui/ConfirmDialog.svelte';
	import { goto } from '$app/navigation';
	import { page as routePage } from '$app/state';
	import { personaStore } from '$lib/stores/persona.svelte';
	import { characterStore } from '$lib/stores/character.svelte';
	import { vrmGalleryStore } from '$lib/stores/vrm-gallery.svelte';
	import { getCompletedEvents } from '$lib/services/storage/events';
	import SettingsSection from '$lib/components/settings/SettingsSection.svelte';
	import Tabs from '$lib/components/ui/Tabs.svelte';
	import SegmentedControl from '$lib/components/ui/SegmentedControl.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import { createPersonaPageState } from './persona-page.svelte';
	import AvatarGallery from './AvatarGallery.svelte';
	import StatsPanel from './StatsPanel.svelte';

	const page = createPersonaPageState();
	const view = $derived(routePage.url.searchParams.get('view') === 'state' ? 'state' : 'profile');
	const modelCount = $derived(vrmGalleryStore.models.length);
	function navigate(next: string) {
		const url = new URL(routePage.url);
		url.searchParams.set('view', next);
		void goto(url, { noScroll: true, keepFocus: true });
	}
	$effect(() => {
		if (page.isDatingSimMode) getCompletedEvents().then(records => { page.completedEventRecords = records; });
	});
	// Every turn replaces characterStore.state, so sync each field only when its
	// saved value changes. Otherwise a half-typed edit gets wiped before blur saves it.
	const savedName = $derived(personaStore.name);
	const savedSystemPrompt = $derived(personaStore.systemPrompt);
	const savedCustomSystemPrompt = $derived(personaStore.activeCard.customSystemPrompt ?? '');
	$effect(() => { if (characterStore.isReady) page.formName = savedName; });
	$effect(() => { if (characterStore.isReady) page.formSystemPrompt = savedSystemPrompt; });
	$effect(() => { if (characterStore.isReady) page.formCustomSystemPrompt = savedCustomSystemPrompt; });
	let customPromptField = $state<HTMLTextAreaElement>();
	function startFromDefault() {
		page.formCustomSystemPrompt = page.defaultRules;
		customPromptField?.focus();
	}
</script>

<div class="page character-screen z-settings-detail">
	<header class="page-header"><h2>Character</h2><p>Who your companion is, how it looks and how it behaves.</p></header>
	<Tabs bind:value={() => view, navigate} items={[{ value: 'profile', label: 'Profile' }, { value: 'state', label: 'State & activity' }]} label="Character views">
		{#snippet children(tab)}
			{#if tab === 'profile'}
				<div class="profile-sections settings-columns">
					<div class="profile-column profile-column--top-left">
						<SettingsSection title="Identity">
							<div class="field-group">
								<label class="field-label" for="character-name">Name</label>
								<input id="character-name" class="settings-field" bind:value={page.formName} placeholder="Modora" aria-label="Character name" onblur={page.saveName} aria-describedby="character-name-hint" />
								<p class="field-hint" id="character-name-hint">What you'll call your companion.</p>
							</div>
						</SettingsSection>
						<SettingsSection title="Appearance">
							{#snippet actions()}<span class="section-meta">{modelCount} {modelCount === 1 ? 'MODEL' : 'MODELS'}</span>{/snippet}
							<AvatarGallery {page} />
						</SettingsSection>
					</div>
					<div class="profile-column profile-column--right">
						<SettingsSection title="Personality">
							<div class="field-group">
								<label class="field-label" for="character-personality">Core personality</label>
								<textarea id="character-personality" class="settings-field" bind:value={page.formSystemPrompt} rows="6" onblur={page.saveSystemPrompt} placeholder="Personality, speaking style, and background..." aria-describedby="character-personality-hint"></textarea>
								<p class="field-hint" id="character-personality-hint">How your companion speaks, behaves, and sees the world. Changes save when you leave the field.</p>
							</div>
						</SettingsSection>
						<SettingsSection title="System prompt">
							{#snippet actions()}
								{#if page.formCustomSystemPrompt.trim()}<Button variant="ghost" size="sm" onclick={() => (page.resetPromptOpen = true)}>Reset to default</Button>
								{:else}<Button variant="ghost" size="sm" onclick={startFromDefault}>Start from default</Button>{/if}
							{/snippet}
							<div class="field-group">
								<label class="field-label" for="character-system-prompt">System prompt</label>
								<textarea id="character-system-prompt" class="settings-field mono" bind:this={customPromptField} bind:value={page.formCustomSystemPrompt} rows="8" onblur={page.saveCustomSystemPrompt} placeholder={page.defaultRules} aria-describedby="character-system-prompt-hint"></textarea>
								<p class="field-hint" id="character-system-prompt-hint">Replaces the built-in framing and rules at the top of every prompt, in both modes. Leave it empty to use the default. {'{{char}}'} becomes your companion's name and {'{{user}}'} becomes "the user", here and in Personality. Memory, mood, and the reply format are still added after this.</p>
							</div>
						</SettingsSection>
					</div>
					<div class="profile-column profile-column--bottom-left">
						<SettingsSection title="Experience">
							<div class="setting-row"><div class="setting-info"><span class="setting-label">Companion mode</span><span class="setting-desc">Dating sim includes relationship progression and events. Companion focuses on everyday conversation.</span></div>
								<SegmentedControl label="App mode" value={page.appMode} onchange={page.requestModeChange} options={[{ value: 'companion', label: 'Companion', icon: 'sparkles' }, { value: 'dating_sim', label: 'Dating sim', icon: 'heart' }]} compact />
							</div>
						</SettingsSection>
					</div>
				</div>
			{:else}<StatsPanel {page} />{/if}
		{/snippet}
	</Tabs>
</div>

<ConfirmDialog open={page.modeConfirmOpen} kicker="Character" title="Change companion mode?"
	text="This changes whether relationship progression and events are active. Your companion's name and personality stay the same."
	confirmLabel="Change mode" onCancel={page.cancelModeChange} onConfirm={page.confirmModeChange} />

<ConfirmDialog open={page.resetPromptOpen} kicker="System prompt" title="Reset system prompt?"
	text="Your custom system prompt will be cleared and the built-in one used again. Personality is not affected."
	confirmLabel="Reset" danger onCancel={() => (page.resetPromptOpen = false)} onConfirm={page.resetCustomSystemPrompt} />

<style>
	/* The shell owns the frame, columns and section cards; this page groups the independent columns and keeps the numbering. */
	.profile-sections.settings-columns { gap: 30px 28px; }
	.profile-column { display: contents; }
	@container (min-width: 900px) {
		.profile-sections.settings-columns { display: flow-root; }
		.profile-column { display: flex; flex-direction: column; gap: 30px; min-width: 0; }
		.profile-column--top-left { float: left; width: calc(50% - 14px); }
		.profile-column--right { float: right; width: calc(50% - 14px); }
		.profile-column--bottom-left { float: left; clear: left; width: calc(50% - 14px); margin-top: 30px; }
	}
	.field-group { display: flex; flex-direction: column; gap: 7px; min-width: 0; }
	.field-label { font: 700 10px/1.3 var(--font-display); letter-spacing: .15em; text-transform: uppercase; color: var(--ink-3); }
	.field-hint { margin: 0; font: 400 12px/1.5 var(--font-ui); color: var(--ink-3); }
	.section-meta { font: 700 9.5px/1.3 var(--font-display); letter-spacing: .14em; color: var(--ink-3); text-transform: uppercase; white-space: nowrap; }
	textarea { line-height: 1.6; }
	textarea.mono { font-family: var(--font-mono); font-size: 12px; line-height: 1.55; }
	/* Prototype underline tabs, scoped to Character. */
	.character-screen :global(.ui-tabs-list) {
		display: flex; flex-wrap: wrap; gap: 4px; margin: 4px 0 26px; padding: 0;
		border: 0; border-bottom: 1px solid var(--hairline); border-radius: 0; background: transparent; overflow: visible;
	}
	.character-screen :global(.ui-tab) {
		flex: none; padding: 10px 16px; margin-bottom: -1px; border: 0; border-bottom: 2px solid transparent;
		border-radius: 0; background: transparent; color: var(--ink-3); font-family: var(--font-ui); font-size: 13px;
		font-weight: 500; transition: none;
	}
	.character-screen :global(.ui-tab:hover:not([data-state='active'])) { color: var(--ink); background: var(--l1); }
	.character-screen :global(.ui-tab[data-state='active']) {
		border-bottom-color: var(--signal); background: transparent; color: var(--ink); font-weight: 700; box-shadow: none;
	}
	.character-screen :global(.ui-tab-panel) { margin-top: 0; }
	/* S10 segmented recipe: L3 track and an ink active segment. */
	.character-screen :global(.segmented-control) {
		gap: 3px; padding: 3px; border: 1px solid var(--in-edge); background: var(--l3);
	}
	.character-screen :global(.segmented-control > button) {
		height: 30px; min-height: 30px; padding: 0 13px; border: 1px solid transparent;
		color: var(--ink-2); font-size: 12.5px; font-weight: 500;
	}
	.character-screen :global(.segmented-control > button:hover:not([aria-pressed='true']):not(:disabled)) {
		background: var(--l4); color: var(--ink);
	}
	.character-screen :global(.segmented-control > button[aria-pressed='true']) {
		border-color: transparent; background: var(--ink); color: var(--l2); font-weight: 700;
	}
</style>
