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
	<div class="ov-mode-field">
		<span class="omnivoice-label">Mode</span>
		<div class="ov-mode-radios" role="radiogroup" aria-label={alt ? 'Alternative voice mode' : 'Voice mode'}>
			<label class="ov-mode-radio" class:on={!clone}>
				<input type="radio" name={alt ? 'ov-alt-mode' : 'ov-mode'} value="synth" checked={!clone} onchange={() => resetVoice(alt)} />
				<span>Synthetic</span>
			</label>
			<label class="ov-mode-radio" class:on={clone}>
				<input type="radio" name={alt ? 'ov-alt-mode' : 'ov-mode'} value="clone" checked={clone} onchange={() => switchToClone(alt)} />
				<span>Cloned</span>
			</label>
		</div>
	</div>
{/snippet}

{#snippet slider(p: (typeof PARAMS)[number], alt: boolean, id: string)}
	{@const key = alt ? p.altKey : p.key}
	<div class="slider-item">
		<div class="slider-top">
			<label class="slider-name" for={id}>{alt ? `Alt ${p.label}` : p.label}</label>
			<span class="slider-val">{settings.speechSettings[key]}</span>
		</div>
		<input {id} type="range" use:rangeProgress={settings.speechSettings[key]} min={p.min} max={p.max} step={p.step} class="sq-range" value={settings.speechSettings[key]} oninput={(e) => settings.setSpeech(key, Number(e.currentTarget.value))} />
		<div class="slider-ticks" aria-hidden="true"><span>{p.min}</span><span>{(p.min + p.max) / 2}</span><span>{p.max}</span></div>
	</div>
{/snippet}

{#snippet params(alt: boolean)}
	<div class="sliders-grid" class:one={alt}>
		{#each PARAMS as p (p.key)}
			{@const id = `omnivoice-${alt ? 'alt-' : ''}${p.id}`}
			{@render slider(p, alt, id)}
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

	<div class="ov-mode-row">
		{@render modeRadios(false)}
		<div class="ov-mode-actions">
			<button class="z-btn z-btn--small" onclick={regenerateProfile} disabled={regenerating || isClone} title={isClone ? 'Profile regeneration is only available for synthetic voices' : ''}>
				{#if regenerating}
					<span class="omnivoice-spinner"></span> Regenerating...
				{:else}
					<Icon name="refresh-cw" size={14} /> Regenerate
				{/if}
			</button>
			{@render testButton(false)}
		</div>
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
	<div class="alt-top">
		<label class="sq-check">
			<input type="checkbox" checked={altEnabled} onchange={(e) => settings.setSpeech('enableAltLanguage', e.currentTarget.checked)} />
			<span class="box" aria-hidden="true"></span>
			<span class="ck-t">Speak foreign words with a second voice</span>
		</label>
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

		<div class="alt-top">
			<label class="sq-check">
				<input type="checkbox" checked={settings.speechSettings.enableToolCalling} onchange={(e) => settings.setSpeech('enableToolCalling', e.currentTarget.checked)} />
				<span class="box" aria-hidden="true"></span>
				<span class="ck-t">Force language per segment</span>
			</label>
			<Tooltip content="More reliable; needs LLM tool support"><Icon name="info" size={16} /></Tooltip>
		</div>

		<div class="ov-mode-row">{@render modeRadios(true)}</div>

		<hr class="card-divider" />
		<div class="params-block">
			<div class="params-header"><span class="omnivoice-label">Alternate Synthesis Parameters</span></div>
			{@render params(true)}
		</div>
	{/if}
	</div>
</SettingsSection>

{#if showCloneModal}
	<CloneVoiceModal {connection} onClose={() => (showCloneModal = false)} onCloned={handleCloned} />
{/if}

<style>
	.omnivoice-field { min-width: 0; display: flex; flex-direction: column; gap: 7px; }
	.omnivoice-label {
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
	.ov-mode-row { display: flex; align-items: flex-end; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
	.ov-mode-field { display: flex; flex-direction: column; gap: 7px; min-width: 0; }
	.ov-mode-radios { display: inline-flex; background: var(--l3); border: 1px solid var(--in-edge); padding: 3px; gap: 3px; }
	.ov-mode-radio { position: relative; display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 11px; font-size: 12.5px; color: var(--ink-2); cursor: pointer; }
	:global(html:has(.app, .overlay-app)) .ov-mode-radio input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
	.ov-mode-radio.on { background: var(--ink); color: var(--l2); font-weight: 700; box-shadow: var(--sh-seg); }
	.ov-mode-radio:hover:not(.on) { background: var(--l4); color: var(--ink); }
	.ov-mode-radio:has(input:focus-visible) { outline: var(--z-focus-width) solid var(--color-focus); outline-offset: var(--z-focus-offset); }
	.ov-mode-actions { display: inline-flex; align-items: center; gap: 10px; flex-wrap: wrap; }
	.ov-mode-row .z-btn, .alt-top .z-btn { white-space: nowrap; flex-shrink: 0; }
	.alt-top { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }

	.sq-check { position: relative; display: inline-flex; align-items: center; gap: 9px; min-width: 0; cursor: pointer; font-size: 13px; line-height: 1.35; color: var(--ink-2); user-select: none; }
	.sq-check input { position: absolute; left: 0; top: 50%; width: 18px; height: 18px; margin: 0; transform: translateY(-50%); opacity: 0; cursor: pointer; z-index: 2; }
	.sq-check .box { width: 18px; height: 18px; flex-shrink: 0; position: relative; display: inline-block; background: var(--l3); border: 1px solid var(--in-edge); transition: background .1s ease; }
	.sq-check:hover .box { background: var(--l4); }
	.sq-check input:checked + .box { background: var(--signal); border-color: var(--act-edge); }
	.sq-check input:checked + .box::after { content: ''; position: absolute; left: 5px; top: 1px; width: 5px; height: 10px; border-right: 2px solid var(--on-signal); border-bottom: 2px solid var(--on-signal); transform: rotate(45deg); }
	.sq-check input:focus-visible + .box { outline: var(--z-focus-width) solid var(--color-focus); outline-offset: 2px; }
	.sq-check input:checked ~ .ck-t { color: var(--ink); }
	.sq-check input:disabled ~ .box { background: var(--l4); border-color: var(--in-edge); opacity: 1; }
	.sq-check input:disabled ~ .ck-t { color: var(--ink-2); }

	.omnivoice-design-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: start; gap: 0.75rem; }
	.sliders-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px 26px; }
	.sliders-grid.one { grid-template-columns: minmax(0, 1fr); gap: 16px 26px; }
	.slider-item { display: flex; flex-direction: column; gap: 9px; min-width: 0; }
	.slider-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
	.slider-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-row); color: var(--ink); font-weight: 600; line-height: 1.35; }
	.slider-val { min-width: 42px; padding: 2px 9px; text-align: right; flex-shrink: 0; border: 1px solid var(--in-edge); background: var(--l3); color: var(--ink); font-family: var(--font-mono); font-size: 11.5px; font-weight: 700; font-variant-numeric: tabular-nums; }
	.slider-ticks { display: flex; justify-content: space-between; font-family: var(--font-mono); font-size: 9px; color: var(--ink-3); letter-spacing: .04em; }
	:global(html:has(.app, .overlay-app)) .sliders-grid .sq-range { width: 100%; height: 20px; margin: 0; appearance: none; -webkit-appearance: none; background: transparent; cursor: pointer; outline: none; }
	:global(html:has(.app, .overlay-app)) .sliders-grid .sq-range::-webkit-slider-runnable-track { height: 4px; border-radius: 0; box-shadow: none; background: linear-gradient(to right, var(--signal) var(--settings-slider-progress), var(--l4) var(--settings-slider-progress)); }
	:global(html:has(.app, .overlay-app)) .sliders-grid .sq-range::-moz-range-track { height: 4px; border-radius: 0; background: var(--l4); }
	:global(html:has(.app, .overlay-app)) .sliders-grid .sq-range::-moz-range-progress { height: 4px; background: var(--signal); }
	:global(html:has(.app, .overlay-app)) .sliders-grid .sq-range::-webkit-slider-thumb,
	:global(html:has(.app, .overlay-app)) .sliders-grid .sq-range:hover::-webkit-slider-thumb,
	:global(html:has(.app, .overlay-app)) .sliders-grid .sq-range:active::-webkit-slider-thumb { appearance: none; -webkit-appearance: none; width: 12px; height: 20px; margin-top: -8px; border: 1px solid var(--thumb-edge); border-radius: 0; background: var(--signal); box-shadow: 2px 2px 0 var(--thumb-sh); transform: none; transition: none; }
	:global(html:has(.app, .overlay-app)) .sliders-grid .sq-range::-moz-range-thumb,
	:global(html:has(.app, .overlay-app)) .sliders-grid .sq-range:hover::-moz-range-thumb,
	:global(html:has(.app, .overlay-app)) .sliders-grid .sq-range:active::-moz-range-thumb { width: 11px; height: 19px; border: 1px solid var(--thumb-edge); border-radius: 0; background: var(--signal); box-shadow: 2px 2px 0 var(--thumb-sh); transform: none; transition: none; }
	:global(html:has(.app, .overlay-app)) .sliders-grid .sq-range:focus-visible::-webkit-slider-thumb { outline: 2px solid var(--color-focus); outline-offset: 2px; box-shadow: 2px 2px 0 var(--thumb-sh); }
	:global(html:has(.app, .overlay-app)) .sliders-grid .sq-range:focus-visible::-moz-range-thumb { outline: 2px solid var(--color-focus); outline-offset: 2px; box-shadow: 2px 2px 0 var(--thumb-sh); }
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
		.omnivoice-design-grid-2, .sliders-grid { grid-template-columns: minmax(0, 1fr); }
		.ov-mode-row .z-btn, .alt-top .z-btn { min-height: 44px; }
	}
	@media (prefers-reduced-motion: reduce) { .omnivoice-spinner { animation: none; } }
</style>
