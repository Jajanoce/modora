<script lang="ts">
	import { rangeProgress } from '$lib/utils/range-progress';
	import Select from '$lib/components/ui/Select.svelte';
	import { Tooltip, Icon } from '$lib/components/ui';
	import SettingsSection from './SettingsSection.svelte';
	import VoicePicker from './omnivoice/VoicePicker.svelte';
	import CloneVoiceModal from './omnivoice/CloneVoiceModal.svelte';
	import { settingsStore } from '$lib/stores/settings.svelte';
	import type { TtsSettingsState } from '$lib/stores/ai-services-settings.svelte';
	import type { ProviderMetadata } from '$lib/services/providers/registry';
	import { getSharedAudioContext } from '$lib/services/tts';
	import { getTTSBaseUrl } from '$lib/services/providers/local-endpoints';
	import * as omnivoice from '$lib/services/tts/omnivoice-client';
	import {
		DEFAULT_OMNIVOICE_PRESET as DEFAULT_PRESET_VOICE,
		OMNIVOICE_LANGUAGES as languages,
		OMNIVOICE_PARAMS as PARAMS,
		OMNIVOICE_TEST_PHRASES as TEST_PHRASES,
		omnivoicePresetInstructions as deriveInstructions
	} from '$lib/stores/ai-services-settings-logic';

	let { state: settings, provider }: { state: TtsSettingsState; provider: ProviderMetadata } = $props();

	let previewLoading = $state(false);
	let previewError = $state('');
	let regenerating = $state(false);
	let profileError = $state('');
	let showCloneModal = $state(false);
	let clonedVoices = $state<omnivoice.ClonedVoice[]>([]);
	let cloneDeleting = $state('');
	let proxyStatus = $state<omnivoice.ProxyStatus | 'checking'>('checking');
	const PROXY_STATUS = { connected: ['omnivoice-dot-ok', 'Connected'], connecting: ['omnivoice-dot-warn', 'Connecting...'],
		disconnected: ['omnivoice-dot-err', 'Not reachable'], checking: ['', 'Checking...'] };

	const activeVoiceId = $derived(settings.speechSettings.activeVoiceId || '');
	const isClone = $derived(activeVoiceId.startsWith('clone:'));
	const isLanguage = (code: string) => languages.some((l) => l.code === code);
	const activeLanguage = $derived(isLanguage(settings.speechSettings.activeLanguage) ? settings.speechSettings.activeLanguage : 'en');

	const altEnabled = $derived(settings.speechSettings.enableAltLanguage);
	const altLanguage = $derived(isLanguage(settings.speechSettings.altLanguage) ? settings.speechSettings.altLanguage : '');
	const altVoiceId = $derived(settings.speechSettings.altVoiceId);
	const altIsClone = $derived(altVoiceId.startsWith('clone:'));

	const connection = $derived.by<omnivoice.OmniVoiceConnection>(() => {
		const config = settingsStore.getProviderConfig(provider.id);
		return { baseUrl: getTTSBaseUrl('omnivoice', config.baseUrl), apiKey: config.apiKey };
	});

	const altLangOrDefault = () => altLanguage || 'es';

	// Write order matters: it decides key order in the saved JSON the first time.
	function resetVoice(alt: boolean, language = alt ? altLangOrDefault() : activeLanguage) {
		settings.setSpeech(alt ? 'altVoiceId' : 'activeVoiceId', DEFAULT_PRESET_VOICE);
		settings.setSpeech(alt ? 'altInstructions' : 'instructions', deriveInstructions(DEFAULT_PRESET_VOICE, language));
	}

	function pickPreset(alt: boolean, voiceId: string, language = alt ? altLangOrDefault() : activeLanguage) {
		settings.setSpeech(alt ? 'altInstructions' : 'instructions', deriveInstructions(voiceId, language));
		settings.setSpeech(alt ? 'altVoiceId' : 'activeVoiceId', voiceId);
	}

	function handleLanguageChange(language: string) {
		settings.setSpeech('activeLanguage', language);
		if (!isClone) pickPreset(false, activeVoiceId || DEFAULT_PRESET_VOICE, language);
	}

	function handleAltLanguageChange(language: string) {
		settings.setSpeech('altLanguage', language);
		if (!altIsClone) settings.setSpeech('altInstructions', deriveInstructions(altVoiceId || DEFAULT_PRESET_VOICE, language));
	}

	function switchToClone(alt: boolean) {
		if (alt ? altIsClone : isClone) return;
		const first = clonedVoices[0];
		if (first) settings.setSpeech(alt ? 'altVoiceId' : 'activeVoiceId', first.id);
		else showCloneModal = true;
	}

	function initializeProfile(voice: string, instructions: string, language: string) {
		omnivoice.initializeProfile(connection, { voice, instructions, language }).catch((err) => {
			profileError = err instanceof Error ? err.message : 'Profile initialization failed';
		});
	}

	async function regenerateProfile() {
		regenerating = true;
		profileError = '';
		try {
			const voiceId = activeVoiceId || DEFAULT_PRESET_VOICE;
			await omnivoice.resetProfile(connection, {
				voice: isClone ? voiceId.replace('clone:', '') : voiceId,
				language: activeLanguage,
				instructions: isClone ? undefined : settings.speechSettings.instructions || deriveInstructions(voiceId, activeLanguage)
			});
		} catch (err) {
			profileError = err instanceof Error ? err.message : 'Profile reset failed';
		} finally {
			regenerating = false;
		}
	}

	async function fetchClonedVoices() {
		try {
			clonedVoices = (await omnivoice.listClones(connection)) ?? clonedVoices;
		} catch (err) {
			clonedVoices = [];
			if (import.meta.env.DEV) console.debug('Clone list fetch failed:', err);
		}
	}

	async function checkProxyHealth() {
		proxyStatus = 'connecting';
		proxyStatus = await omnivoice.checkHealth(connection.baseUrl);
	}

	$effect(() => {
		if (!isLanguage(settings.speechSettings.activeLanguage)) settings.setSpeech('activeLanguage', 'en');
		if (!activeVoiceId && !isClone) resetVoice(false);
		if (!settings.speechSettings.instructions && !isClone) {
			settings.setSpeech('instructions', deriveInstructions(activeVoiceId, activeLanguage));
		}
	});

	// Clone list and health polling follow the proxy endpoint.
	$effect(() => {
		fetchClonedVoices();
		proxyStatus = 'checking';
		checkProxyHealth();
		const timer = setInterval(checkProxyHealth, 5000);
		return () => clearInterval(timer);
	});

	// Warm the synthetic voice profile whenever its voice or language changes.
	$effect(() => {
		if (isClone) return;
		const voice = activeVoiceId || DEFAULT_PRESET_VOICE;
		initializeProfile(voice, settings.speechSettings.instructions || deriveInstructions(voice, activeLanguage), activeLanguage);
	});

	// First enable of the alternative voice gets sensible defaults.
	$effect(() => {
		if (!altEnabled) return;
		const lang = altLangOrDefault();
		if (!altLanguage) settings.setSpeech('altLanguage', lang);
		if (!altVoiceId) resetVoice(true, lang);
	});

	// Pre-warm the alternative profile so the first foreign word does not stall.
	$effect(() => {
		if (!altEnabled || altIsClone || !altLanguage) return;
		const voice = altVoiceId || DEFAULT_PRESET_VOICE;
		initializeProfile(voice, settings.speechSettings.altInstructions || deriveInstructions(voice, altLanguage), altLanguage);
	});

	async function preview(alt: boolean) {
		previewLoading = true;
		previewError = '';
		try {
			const s = settings.speechSettings;
			const language = alt ? altLangOrDefault() : activeLanguage;
			const voice = alt ? altVoiceId : activeVoiceId;
			const [speed, numStep, positionTemperature, classTemperature] = PARAMS.map((p) => s[alt ? p.altKey : p.key]);
			const instructions = (alt ? altIsClone : isClone)
				? undefined
				: (alt ? s.altInstructions : s.instructions) || deriveInstructions(voice, language);
			const input = TEST_PHRASES[language] || TEST_PHRASES.en;
			const body = omnivoice.previewBody({ input, language, voice, instructions, speed, numStep, positionTemperature, classTemperature });
			const audio = await omnivoice.synthesize(connection, body);
			const ctx = getSharedAudioContext();
			if (ctx.state === 'suspended') await ctx.resume();
			const source = ctx.createBufferSource();
			source.buffer = await ctx.decodeAudioData(audio);
			source.connect(ctx.destination);
			source.start(0);
		} catch (err) {
			previewError = err instanceof Error ? err.message : 'Preview failed';
		} finally {
			previewLoading = false;
		}
	}

	async function deleteClone(cloneId: string, alt: boolean) {
		cloneDeleting = cloneId;
		try {
			await omnivoice.deleteClone(connection, cloneId);
			if ((alt ? altVoiceId : activeVoiceId) === 'clone:' + cloneId) resetVoice(alt);
			await fetchClonedVoices();
		} catch {
			/* ignore */
		}
		cloneDeleting = '';
	}

	async function handleCloned(voiceId: string) {
		settings.setSpeech('activeVoiceId', voiceId);
		showCloneModal = false;
		await fetchClonedVoices();
	}

	function relocateProxy(node: HTMLElement) {
		const host = node.closest('.tts-sections')?.querySelector(':scope > .settings-section > .settings-group > .ai-fields');
		if (!host) return;
		host.appendChild(node);
		return { destroy: () => node.remove() };
	}
</script>

{#snippet voicePicker(alt: boolean)}
	<VoicePicker id={alt ? 'omnivoice-alt-voice' : 'omnivoice-voice'} label={alt ? 'Alternative voice' : 'Primary voice'}
		voiceId={alt ? altVoiceId : activeVoiceId} isClone={alt ? altIsClone : isClone} presets={provider.voices ?? []} clones={clonedVoices} deleting={cloneDeleting}
		onchange={(id) => ((alt ? altIsClone : isClone) ? settings.setSpeech(alt ? 'altVoiceId' : 'activeVoiceId', id) : id && pickPreset(alt, id))}
		onDelete={(cloneId) => deleteClone(cloneId, alt)} onCloneNew={() => (showCloneModal = true)} />
{/snippet}

{#snippet modeRadios(alt: boolean)}
	{@const clone = alt ? altIsClone : isClone}
	<span class="omnivoice-design-label">Mode</span>
	<label class="omnivoice-radio">
		<input type="radio" name={alt ? 'ov-alt-mode' : 'ov-mode'} value="synth" checked={!clone} onchange={() => resetVoice(alt)} />
		Synthetic
	</label>
	<label class="omnivoice-radio">
		<input type="radio" name={alt ? 'ov-alt-mode' : 'ov-mode'} value="clone" checked={clone} onchange={() => switchToClone(alt)} />
		Cloned
	</label>
{/snippet}

{#snippet slider(p: (typeof PARAMS)[number], alt: boolean, id: string)}
	{@const key = alt ? p.altKey : p.key}
	<input {id} type="range" use:rangeProgress={settings.speechSettings[key]} min={p.min} max={p.max} step={p.step} class="settings-range omnivoice-slider" value={settings.speechSettings[key]} oninput={(e) => settings.setSpeech(key, Number(e.currentTarget.value))} />
	<span class="omnivoice-slider-val">{settings.speechSettings[key]}</span>
{/snippet}

{#snippet params(alt: boolean)}
	<div class="omnivoice-design-grid-2">
		{#each PARAMS.slice(0, 2) as p (p.key)}
			{@const id = `omnivoice-${alt ? 'alt-' : ''}${p.id}`}
			<div class="omnivoice-design-row">
				<label class="omnivoice-design-label" for={id}>{alt ? `Alt ${p.label}` : p.label}</label>
				{@render slider(p, alt, id)}
			</div>
		{/each}
	</div>
	<div class="omnivoice-design-grid-2">
		{#each PARAMS.slice(2) as p (p.key)}
			{@const id = `omnivoice-${alt ? 'alt-' : ''}${p.id}`}
			<div class="omnivoice-advanced-slider">
				<label class="omnivoice-advanced-label" for={id}>{alt ? `Alt ${p.label}` : p.label}</label>
				<div class="omnivoice-advanced-row">{@render slider(p, alt, id)}</div>
			</div>
		{/each}
	</div>
{/snippet}

{#snippet testButton(alt: boolean)}
	<button class="z-btn z-btn--small z-btn--signal" onclick={() => preview(alt)} disabled={previewLoading}>
		{#if previewLoading}
			<span class="omnivoice-spinner"></span> Testing...
		{:else}
			<Icon name="play" size={14} /> {alt ? 'Test Alt Voice' : 'Test'}
		{/if}
	</button>
{/snippet}

<SettingsSection title="Primary voice" outlined>
	{#snippet actions()}
		<span class="section-meta">{isClone ? 'CLONED' : 'SYNTHETIC'} · {isClone ? activeVoiceId.replace('clone:', '') : activeVoiceId || DEFAULT_PRESET_VOICE}</span>
	{/snippet}
	<div class="card-stack">
	<div class="omnivoice-proxy-slot" use:relocateProxy>
		<hr class="card-divider" />
		<div class="omnivoice-field">
			<label class="omnivoice-label" for="omnivoice-base-url">OmniVoice Proxy</label>
			<div class="proxy-row">
				<input id="omnivoice-base-url" type="text" class="z-field__input" placeholder={provider.defaultBaseUrl || 'http://localhost:8881/v1/'} value={settingsStore.getProviderConfig(provider.id).baseUrl ?? ''}
					onchange={(e) => settingsStore.setProviderConfig(provider.id, { baseUrl: e.currentTarget.value })} />
				<span class="omnivoice-proxy-status" title="Active endpoint"><span class="omnivoice-dot {PROXY_STATUS[proxyStatus][0]}"></span> {PROXY_STATUS[proxyStatus][1]}</span>
			</div>
		</div>
	</div>
	{#if profileError || previewError}
		<div class="omnivoice-error" role="alert">
			{profileError || previewError}
			<button class="omnivoice-error-close btn btn-ghost btn-sm" onclick={() => { profileError = ''; previewError = ''; }} aria-label="Dismiss error"><Icon name="x" size={14} /></button>
		</div>
	{/if}
	<div class="omnivoice-design-grid-2">
		<div class="omnivoice-field">
			<label class="omnivoice-label" for="omnivoice-language">Language</label>
			<Select id="omnivoice-language" label="Language" value={activeLanguage} onchange={handleLanguageChange} options={languages.map((lang) => ({ value: lang.code, label: lang.name }))} />
		</div>
		{@render voicePicker(false)}
	</div>

	<div class="omnivoice-voice-row">
		{@render modeRadios(false)}
		<span style="flex:1;"></span>
		<button class="z-btn z-btn--small" onclick={regenerateProfile} disabled={regenerating || isClone} title={isClone ? 'Profile regeneration is only available for synthetic voices' : ''}>
			{#if regenerating}
				<span class="omnivoice-spinner"></span> Regenerating...
			{:else}
				<Icon name="refresh-cw" size={14} /> Regenerate
			{/if}
		</button>
		{@render testButton(false)}
	</div>

	<hr class="card-divider" />
	<div class="params-block">
		<div class="params-header"><span class="omnivoice-label">Synthesis Parameters</span><span class="section-meta">4 CHANNELS</span></div>
		{@render params(false)}
	</div>
	</div>
</SettingsSection>

<SettingsSection title="Alternative voice" outlined>
	<div class="card-stack">
	<div class="omnivoice-voice-row">
		<label class="omnivoice-radio">
			<input type="checkbox" checked={altEnabled} onchange={(e) => settings.setSpeech('enableAltLanguage', e.currentTarget.checked)} />
			Speak foreign words with a second voice
		</label>
		<span style="flex:1;"></span>
		{#if altEnabled}{@render testButton(true)}{/if}
	</div>

	{#if altEnabled}
		<div class="omnivoice-design-grid-2">
			<div class="omnivoice-field">
				<label class="omnivoice-label" for="omnivoice-alt-language">Language</label>
				<Select id="omnivoice-alt-language" label="Alternative language" value={altLanguage} onchange={handleAltLanguageChange} placeholder="Select a language..." options={languages.filter((lang) => lang.code !== activeLanguage).map((lang) => ({ value: lang.code, label: lang.name }))} />
			</div>
			{@render voicePicker(true)}
		</div>

		<div class="omnivoice-voice-row">
			<label class="omnivoice-radio">
				<input type="checkbox" checked={settings.speechSettings.enableToolCalling} onchange={(e) => settings.setSpeech('enableToolCalling', e.currentTarget.checked)} />
				<span>Force language per segment</span>
			</label>
			<Tooltip content="More reliable; needs LLM tool support"><Icon name="info" size={16} /></Tooltip>
		</div>

		<div class="omnivoice-voice-row">{@render modeRadios(true)}</div>

		<hr class="card-divider" />
		{@render params(true)}
	{/if}
	</div>
</SettingsSection>

{#if showCloneModal}
	<CloneVoiceModal {connection} onClose={() => (showCloneModal = false)} onCloned={handleCloned} />
{/if}

<style>
	.omnivoice-field { min-width: 0; display: flex; flex-direction: column; gap: 7px; }
	.omnivoice-label,
	.omnivoice-design-label,
	.omnivoice-advanced-label {
		display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 0.375rem;
		font: 700 10px/1.3 var(--font-display); letter-spacing: .15em; text-transform: uppercase; color: var(--ink-3);
	}
	.omnivoice-proxy-slot { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
	.proxy-row { display: flex; flex-direction: column; gap: 9px; align-items: flex-start; min-width: 0; }
	.proxy-row input { flex: none; width: 100%; min-width: 0; }
	.omnivoice-proxy-status {
		display: inline-flex; align-items: center; gap: 7px; flex-shrink: 0; white-space: nowrap;
		padding: 6px 11px; border: 1px solid var(--in-edge); background: var(--l3); color: var(--ink-2);
		font: 700 10px/1.3 var(--font-display); letter-spacing: .12em; text-transform: uppercase;
	}
	.omnivoice-dot { width: 7px; height: 7px; background: var(--ink-3); flex-shrink: 0; }
	.omnivoice-dot-ok { background: var(--ok); }
	.omnivoice-dot-warn { background: var(--color-warning); }
	.omnivoice-dot-err { background: var(--color-error); }
	.omnivoice-voice-row { display: flex; flex-wrap: wrap; gap: 0.4rem; align-items: center; }
	.omnivoice-voice-row .z-btn { white-space: nowrap; flex-shrink: 0; }
	.omnivoice-radio {
		display: inline-flex; align-items: center; gap: 8px; min-height: 44px;
		padding: 4px 10px; border: var(--z-stroke-width) solid var(--z-ink);
		background: var(--z-hi); box-shadow: 2px 2px 0 var(--z-shadow);
		font: 800 11px/1.3 var(--font-display); color: var(--color-text); cursor: pointer;
	}
	.omnivoice-radio:has(input:checked) { background: var(--control-selected); }
	.omnivoice-radio input { accent-color: var(--color-action); margin: 0; }

	.omnivoice-design-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: start; gap: 0.75rem; }
	.omnivoice-design-row,
	.omnivoice-advanced-slider {
		display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center;
		gap: 7px 8px; min-width: 0;
	}
	.omnivoice-design-row > label,
	.omnivoice-advanced-slider > label { grid-area: 1 / 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.omnivoice-design-row .omnivoice-slider-val,
	.omnivoice-advanced-slider .omnivoice-slider-val { grid-area: 1 / 2; }
	.omnivoice-design-row .omnivoice-slider,
	.omnivoice-advanced-slider .omnivoice-slider { grid-area: 2 / 1 / 3 / 3; }
	.omnivoice-advanced-row { display: contents; }
	.omnivoice-slider { flex: 1; min-width: 0; accent-color: var(--accent); cursor: pointer; }
	.omnivoice-slider-val {
		min-width: 42px; padding: 2px 9px; text-align: right;
		border: 1px solid var(--in-edge); background: var(--l3); color: var(--ink);
		font: 700 11.5px/1.3 var(--font-display); font-variant-numeric: tabular-nums;
	}
	.card-stack { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
	.card-divider { width: 100%; margin: 0; border: 0; border-top: 1px solid var(--hairline); }
	.params-block { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
	.params-header { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
	.section-meta {
		font: 400 9.5px/1.3 var(--font-display); letter-spacing: .14em;
		color: var(--ink-3); text-transform: uppercase; white-space: nowrap;
	}

	.omnivoice-spinner {
		display: inline-block; width: 12px; height: 12px; vertical-align: middle; margin-right: 0.25rem;
		border: 2px solid color-mix(in srgb, currentColor 30%, transparent); border-top-color: currentColor; border-radius: 50%;
		animation: ov-spin 0.6s linear infinite;
	}
	@keyframes ov-spin { to { transform: rotate(360deg); } }

	.omnivoice-error {
		display: flex; align-items: center; justify-content: space-between; gap: 0.5rem;
		padding: 0.5rem 0.75rem; margin-top: 0.5rem; font-size: 0.8rem;
		background: var(--color-error-bg); color: var(--color-error-text);
		border: 1px solid var(--color-error); border-radius: var(--radius-lg);
	}
	.omnivoice-error-close { background: transparent; border: none; color: inherit; font-size: 1.2rem; line-height: 1; cursor: pointer; padding: 0 0.2rem; }

	@media (max-width: 640px) {
		.omnivoice-design-grid-2 { grid-template-columns: minmax(0, 1fr); }
		.omnivoice-voice-row .z-btn { min-height: 44px; }
	}
	@media (prefers-reduced-motion: reduce) { .omnivoice-spinner { animation: none; } }
</style>
