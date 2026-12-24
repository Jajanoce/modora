<script lang="ts">
	import Switch from '$lib/components/ui/Switch.svelte';
	import { settingsStore } from '$lib/stores/settings.svelte';
	import { getTTSProvider } from '$lib/services/providers/registry';
	import { ProviderDropdown, ModelDropdown } from '$lib/components/ui';
	import OmniVoiceSettings from './OmniVoiceSettings.svelte';
	import SettingsSection from './SettingsSection.svelte';
	import { checkTTSProviderHealth } from '$lib/services/providers/health-check';
	import type { TtsSettingsState } from '$lib/stores/ai-services-settings.svelte';

	let { state }: { state: TtsSettingsState } = $props();
</script>

<div class="tts-sections settings-columns">
<SettingsSection title="Speech (TTS)" full={state.speechSettings.activeProvider !== 'omnivoice'}>
	{#snippet actions()}
		<span class="service-toggle">
			<span class="toggle-state" class:on={state.isTTSEnabled} aria-hidden="true">{state.isTTSEnabled ? 'ON' : 'OFF'}</span>
			<Switch checked={state.isTTSEnabled} onchange={state.toggleTTS} label="Speech (TTS)" />
		</span>
	{/snippet}
	<div class="ai-fields">
		{#if state.isTTSEnabled}
			<div class="ai-field">
				<span class="settings-label">Provider</span>
				<ProviderDropdown
					type="tts"
					value={state.speechSettings.activeProvider}
					onSelect={state.handleTTSProviderChange}
					placeholder="Select TTS provider..."
				/>
			</div>

			{#if state.speechSettings.activeProvider}
				{@const provider = getTTSProvider(state.speechSettings.activeProvider)}

				{#if provider?.id !== 'omnivoice'}<hr class="card-divider" />{/if}

				{#if provider?.requiresApiKey}
					<div class="ai-field">
						<label class="settings-label" for="tts-api-key">API key</label>
						<input
							id="tts-api-key"
							type="password"
							class="settings-field"
							class:error={state.ttsFetchError}
							placeholder="API Key" aria-label="API Key"
							value={settingsStore.getProviderConfig(provider.id).apiKey ?? ''}
							oninput={(e) => state.handleApiKeyChange(provider.id, e.currentTarget.value)}
							onblur={state.handleTTSApiKeyBlur}
						/>
					</div>
				{/if}

				{#if !provider?.isLocal}
					<div class="ai-field">
						<span class="settings-label">Model</span>
						<ModelDropdown
							models={state.ttsModels}
							value={state.speechSettings.activeModel}
							onSelect={(id) => state.setSpeech('activeModel', id)}
							placeholder="Select model..."
							isLoading={state.ttsIsLoading}
							onRefresh={state.ttsHasApiKey ? state.fetchTTSModels : undefined}
							disabled={!state.ttsHasApiKey}
							disabledMessage="Enter API key first"
						/>
					</div>
				{/if}

				{#if provider?.id === 'elevenlabs' || provider?.id === 'fish-audio'}
					<div class="ai-field">
						<label class="settings-label" for="tts-voice-id">Voice ID</label>
						<input
							id="tts-voice-id"
							type="text"
							class="settings-field"
							list="{provider.id}-voices"
							placeholder="Voice ID" aria-label="Voice ID"
							value={state.speechSettings.activeVoiceId ?? ''}
							onchange={(e) => state.setSpeech('activeVoiceId', e.currentTarget.value.trim())}
						/>
						<datalist id="{provider.id}-voices">
							{#each provider?.voices ?? [] as voice}
								<option value={voice.id}>{voice.name}</option>
							{/each}
						</datalist>
					</div>
				{/if}

				{#if provider?.isLocal && state.speechSettings.activeProvider !== 'omnivoice'}
					<div class="ai-field">
						<label class="settings-label" for="tts-local-voice">Voice</label>
						<input
							id="tts-local-voice"
							type="text"
							class="settings-field"
							list="local-tts-voices"
							placeholder="Voice (e.g. af_bella)" aria-label="Voice (e.g. af_bella)"
							value={state.speechSettings.activeVoiceId ?? ''}
							onchange={(e) => state.setSpeech('activeVoiceId', e.currentTarget.value.trim())}
						/>
						<datalist id="local-tts-voices">
							{#each provider.voices ?? [] as voice}
								<option value={voice.id}>{voice.name}</option>
							{/each}
						</datalist>
					</div>
					<div class="ai-field">
						<label class="settings-label" for="tts-local-model">Model (optional)</label>
						<input
							id="tts-local-model"
							type="text"
							class="settings-field"
							placeholder="Model (optional, e.g. kokoro)" aria-label="Model (optional, e.g. kokoro)"
							value={state.speechSettings.activeModel ?? ''}
							onchange={(e) => state.setSpeech('activeModel', e.currentTarget.value)}
						/>
					</div>
					<div class="ai-field">
						<label class="settings-label" for="tts-base-url">Base URL</label>
						<input
							id="tts-base-url"
							type="text"
							class="settings-field"
							placeholder={provider.defaultBaseUrl || 'http://localhost:8880/v1/'} aria-label={provider.defaultBaseUrl || 'http://localhost:8880/v1/'}
							value={settingsStore.getProviderConfig(provider.id).baseUrl ?? ''}
							onchange={(e) => {
								settingsStore.setProviderConfig(provider.id, { baseUrl: e.currentTarget.value });
								checkTTSProviderHealth(provider.id, e.currentTarget.value);
							}}
						/>
					</div>
				{/if}
			{/if}
		{:else}
			<p class="hint">Turn on speech to pick a voice provider.</p>
		{/if}
	</div>
</SettingsSection>
{#if state.isTTSEnabled && state.speechSettings.activeProvider === 'omnivoice'}
	{@const provider = getTTSProvider('omnivoice')}
	{#if provider}<OmniVoiceSettings {state} {provider} />{/if}
{/if}
</div>

<style>
	.tts-sections { gap: 30px 28px; }
	@container (min-width: 900px) {
		.tts-sections > :global(.settings-section[data-span='full']) { grid-column: 1 / -1; }
	}
	.service-toggle { display: inline-flex; align-items: center; gap: 10px; }
	.toggle-state {
		min-width: 24px; text-align: right;
		font: 700 10.5px/1.3 var(--font-display); letter-spacing: .12em; color: var(--ink-3);
	}
	.toggle-state.on { color: var(--color-signal-text); }
	.ai-fields { gap: 16px; }
	.ai-field { gap: 7px; }
	.tts-sections .settings-label {
		display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px;
		color: var(--ink-3); font: 700 10px/1.3 var(--font-display);
		letter-spacing: .15em; text-transform: uppercase;
	}
	.card-divider { width: 100%; margin: 0; border: 0; border-top: 1px solid var(--hairline); }
	.hint { margin: 0; color: var(--ink-3); font: 400 12px/1.5 var(--font-ui); }
</style>
