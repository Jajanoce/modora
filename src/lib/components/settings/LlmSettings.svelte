<script lang="ts">
	import { rangeProgress } from '$lib/utils/range-progress';
	import Switch from '$lib/components/ui/Switch.svelte';
	import { settingsStore } from '$lib/stores/settings.svelte';
	import { getLLMProvider } from '$lib/services/providers/registry';
	import type { VisionSource } from '$lib/services/providers/vision';
	import { Icon, ProviderDropdown, ModelDropdown, ContextSizeSlider } from '$lib/components/ui';
	import { GITHUB_REPO } from '$lib/config/site';
	import { isTauri } from '$lib/services/platform';
	import type { LlmSettingsState } from '$lib/stores/ai-services-settings.svelte';
	import SettingsSection from './SettingsSection.svelte';

	let { state }: { state: LlmSettingsState } = $props();

	// The same fields serve the chat model and the separate vision model
	const vision = $derived(state.moduleId === 'vision');
	const idp = $derived(vision ? 'vision' : 'llm');
	const title = $derived(vision ? 'Vision' : 'Chat (LLM)');
	const switchLabel = $derived(vision ? 'Separate vision model' : 'Chat (LLM)');

	const LOCAL_LLM_HELP_URL = `${GITHUB_REPO}#readme`;

	function openLocalLlmHelp(e: MouseEvent) {
		if (isTauri()) {
			e.preventDefault();
			import('@tauri-apps/plugin-opener').then(({ openUrl }) => openUrl(LOCAL_LLM_HELP_URL));
		}
	}

	function handleContextSizeChange(value: number | undefined) {
		state.handleLLMNumberSetting('contextSize', value);
	}

	function visionNote(capable: boolean, source: VisionSource, providerName = 'the provider') {
		if (source === 'you') return 'Set by you.';
		if (source === 'provider') return `Reported by ${providerName}.`;
		return capable
			? 'Guessed from the model name. Turn this off if photos fail.'
			: 'Guessed from the model name. Turn this on if the model takes images.';
	}
</script>

{#snippet troubleHelp()}
	<p class="hint">
		Having trouble? See the <a
			href={LOCAL_LLM_HELP_URL}
			target="_blank"
			rel="noopener"
			onclick={openLocalLlmHelp}>README</a
		> for setup help.
	</p>
{/snippet}

<SettingsSection {title}>
	{#snippet actions()}
		<span class="llm-toggle">
			<span class="toggle-state" class:on={state.isLLMEnabled} aria-hidden="true">{state.isLLMEnabled ? 'ON' : 'OFF'}</span>
			<Switch checked={state.isLLMEnabled} onchange={state.toggleLLM} label={switchLabel} />
		</span>
	{/snippet}
	<div class="ai-fields">
		{#if vision}
			<p class="field-hint">Let a different model look at photos for your chat model.</p>
		{/if}
		{#if state.isLLMEnabled}
			<div class="field-group">
				<span class="field-label">Provider</span>
				<ProviderDropdown
					type="llm"
					value={state.activeProvider}
					onSelect={state.handleLLMProviderChange}
					placeholder={vision ? 'Select vision provider...' : 'Select LLM provider...'}
				/>
			</div>

			{#if state.activeProvider}
				{@const provider = getLLMProvider(state.activeProvider)}

				{#if provider?.requiresApiKey || provider?.custom}
					<div class="field-group">
						<label class="field-label" for="{idp}-api-key">{provider?.custom ? 'API key (optional)' : 'API key'}</label>
						<input
							id="{idp}-api-key"
							type="password"
							class="settings-field"
							class:error={state.llmFetchError}
							placeholder={provider?.custom ? 'API Key (optional)' : 'API Key'} aria-label={provider?.custom ? 'API Key (optional)' : 'API Key'}
							value={settingsStore.getProviderConfig(provider.id).apiKey ?? ''}
							oninput={(e) => state.handleApiKeyChange(provider.id, e.currentTarget.value)}
							onblur={provider?.custom ? undefined : state.handleLLMApiKeyBlur}
						/>
					</div>
				{/if}

				{#if provider?.isLocal || provider?.custom}
					<div class="field-group">
						<label class="field-label" for="{idp}-base-url">Base URL</label>
						<input
							id="{idp}-base-url"
							type="text"
							class="settings-field"
							placeholder={provider.custom
								? 'https://api.openai.com/v1/ or your endpoint'
								: provider.defaultBaseUrl || 'http://localhost:11434/v1/'}
							value={settingsStore.getProviderConfig(provider.id).baseUrl ?? ''}
							oninput={(e) => state.handleLLMBaseUrlChange(provider.id, e.currentTarget.value)}
							onblur={provider.custom ? undefined : () => state.debouncedFetchLLMModels()}
						/>
						{#if state.llmFetchError}
							<p class="hint error">
								<Icon name="alert-circle" size={14} />
								{state.llmFetchError}
							</p>
							{@render troubleHelp()}
						{/if}
						{#if provider?.isLocal && !state.llmFetchError}
							{@render troubleHelp()}
						{/if}
					</div>
				{/if}

				<hr class="card-divider" />

				{#if provider?.custom}
					{@const customConfig = settingsStore.getProviderConfig(provider.id)}
					<div class="field-group">
						<label class="field-label" for="{idp}-custom-model">Model</label>
						<input
							id="{idp}-custom-model"
							type="text"
							class="settings-field"
							placeholder="Model (e.g. gpt-4o-mini, meta-llama/llama-3-70b)" aria-label="Model (e.g. gpt-4o-mini, meta-llama/llama-3-70b)"
							value={state.activeModel ?? ''}
							oninput={(e) => state.handleLLMModelChange(e.currentTarget.value.trim())}
						/>
						{#if customConfig.baseUrl}
							<ModelDropdown
								models={state.llmModels}
								value={state.activeModel}
								onSelect={state.handleLLMModelChange}
								placeholder="Pick a fetched model..."
								isLoading={state.llmIsLoading}
								onRefresh={state.refreshLLMModels}
								disabled={false}
							/>
						{:else}
							<p class="hint">Enter a base URL to fetch available models.</p>
						{/if}
					</div>

					{#if !vision}
					<details class="llm-advanced-params">
						<summary>Advanced Parameters</summary>
						<div class="llm-param-grid">
							<div class="llm-param-row">
								<label class="llm-param-label" for="llm-temperature">
									Temperature
									<span class="llm-param-value">{state.consciousnessSettings.temperature.toFixed(2)}</span>
								</label>
								<input
									id="llm-temperature"
									type="range" use:rangeProgress={state.consciousnessSettings.temperature}
									class="settings-range"
									min="0"
									max="2"
									step="0.05"
									value={state.consciousnessSettings.temperature}
									oninput={(e) => state.handleLLMNumberSetting('temperature', Number(e.currentTarget.value))}
								/>
								<p class="hint">Controls randomness: 0 = focused, 2 = highly creative.</p>
							</div>

							<div class="llm-param-row">
								<label class="llm-param-label" for="llm-top-p">
									Top P
									<span class="llm-param-value">{state.consciousnessSettings.topP.toFixed(2)}</span>
								</label>
								<input
									id="llm-top-p"
									type="range" use:rangeProgress={state.consciousnessSettings.topP}
									class="settings-range"
									min="0"
									max="1"
									step="0.05"
									value={state.consciousnessSettings.topP}
									oninput={(e) => state.handleLLMNumberSetting('topP', Number(e.currentTarget.value))}
								/>
								<p class="hint">Nucleus sampling: 1 = disabled.</p>
							</div>

							<div class="llm-param-row">
								<label class="llm-param-label" for="llm-max-tokens">
									Max Tokens
									<span class="llm-param-value">{state.consciousnessSettings.maxTokens ?? 'Default'}</span>
								</label>
								<input
									id="llm-max-tokens"
									type="number"
									class="settings-field"
									min="1"
									step="1"
									placeholder="Unlimited" aria-label="Unlimited"
									value={state.consciousnessSettings.maxTokens ?? ''}
									oninput={(e) => {
										const val = e.currentTarget.value;
										state.handleLLMNumberSetting('maxTokens', val ? parseInt(val, 10) : undefined);
									}}
								/>
								<p class="hint">Hard limit for the number of tokens in the response. Leave empty to use the provider default.</p>
							</div>

							<div class="llm-param-row">
								<label class="llm-param-label" for="llm-presence-penalty">
									Presence Penalty
									<span class="llm-param-value">{state.consciousnessSettings.presencePenalty.toFixed(1)}</span>
								</label>
								<input
									id="llm-presence-penalty"
									type="range" use:rangeProgress={state.consciousnessSettings.presencePenalty}
									class="settings-range"
									min="-2"
									max="2"
									step="0.1"
									value={state.consciousnessSettings.presencePenalty}
									oninput={(e) => state.handleLLMNumberSetting('presencePenalty', Number(e.currentTarget.value))}
								/>
								<p class="hint">Reduces repetition of tokens already used.</p>
							</div>

							<div class="llm-param-row">
								<label class="llm-param-label" for="llm-frequency-penalty">
									Frequency Penalty
									<span class="llm-param-value">{state.consciousnessSettings.frequencyPenalty.toFixed(1)}</span>
								</label>
								<input
									id="llm-frequency-penalty"
									type="range" use:rangeProgress={state.consciousnessSettings.frequencyPenalty}
									class="settings-range"
									min="-2"
									max="2"
									step="0.1"
									value={state.consciousnessSettings.frequencyPenalty}
									oninput={(e) => state.handleLLMNumberSetting('frequencyPenalty', Number(e.currentTarget.value))}
								/>
								<p class="hint">Stronger penalty for frequently repeated tokens.</p>
							</div>
						</div>
					</details>
					{/if}
				{:else}
					<div class="field-group">
						<span class="field-label">Model</span>
						<ModelDropdown
							models={state.llmModels}
							value={state.activeModel}
							onSelect={state.handleLLMModelChange}
							placeholder="Select model..."
							isLoading={state.llmIsLoading}
							onRefresh={state.llmHasApiKey ? state.refreshLLMModels : undefined}
							disabled={!state.llmHasApiKey}
							disabledMessage="Enter API key first"
						/>
					</div>
				{/if}

				{#if state.activeModel}
					{@const model = state.activeModel}
					{@const sight = settingsStore.resolveModelVision(state.activeProvider, model)}
					<div class="setting-row">
						<div class="setting-info">
							<span class="setting-label">Can see images</span>
							<span class="setting-desc">{visionNote(sight.capable, sight.source, provider?.name)}</span>
						</div>
						<Switch
							id="{idp}-sees-images"
							label="This model can see images"
							checked={sight.capable}
							onchange={(on) => settingsStore.setVisionOverride(state.activeProvider, model, on)}
						/>
					</div>
				{/if}

				{#if !vision}
					<ContextSizeSlider
						contextSize={state.consciousnessSettings.contextSize}
						onChange={handleContextSizeChange}
						id="llm-context-size-toggle"
					/>
				{/if}
			{/if}
		{:else}
			<p class="field-hint">
				{vision
					? "Off. Photos go to your chat model. Turn this on to have another model describe them instead, and your chat model replies from that description. Useful when the chat model can't see images, or its image tokens cost more."
					: 'Turn on chat to pick a provider and model.'}
			</p>
		{/if}
	</div>
</SettingsSection>

<style>
	.llm-toggle { display: inline-flex; align-items: center; gap: 10px; }
	.toggle-state {
		min-width: 24px; text-align: right;
		font: 700 10.5px/1.3 var(--font-display); letter-spacing: .12em; color: var(--ink-3);
	}
	.toggle-state.on { color: var(--color-signal-text); }
	.ai-fields { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
	.field-group { display: flex; flex-direction: column; gap: 7px; min-width: 0; }
	.field-label {
		font: 700 10px/1.3 var(--font-display); letter-spacing: .15em;
		text-transform: uppercase; color: var(--ink-3);
	}
	.field-hint, .hint { margin: 0; font: 400 12px/1.5 var(--font-ui); color: var(--ink-3); }
	.hint.error {
		display: flex; align-items: flex-start; gap: 6px;
		color: var(--color-error);
	}
	.hint :global(svg) { flex-shrink: 0; margin-top: 2px; }
	.hint a {
		color: inherit; text-decoration: underline; text-underline-offset: 2px;
	}
	.hint a:hover { color: var(--text-primary); }
	.card-divider { width: 100%; margin: 0; border: 0; border-top: 1px solid var(--hairline); }
	.setting-row {
		display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
		gap: 12px; padding-top: 16px; border-top: 1px solid var(--hairline);
	}
	.setting-info { flex: 1; min-width: 180px; display: flex; flex-direction: column; gap: 3px; }
	.setting-label {
		font: 700 10px/1.3 var(--font-display); letter-spacing: .15em;
		text-transform: uppercase; color: var(--ink-3);
	}
	.setting-desc { font: 400 12px/1.5 var(--font-ui); color: var(--ink-3); }

	/* Context window slider reuses the real control, styled as a V3 slider row. */
	.ai-fields :global(.context-size-row) { gap: 12px; }
	.ai-fields :global(.context-size-label) {
		font: 700 10px/1.3 var(--font-display); letter-spacing: .15em;
		text-transform: uppercase; color: var(--ink-3);
	}
	.ai-fields :global(.context-size-value) {
		padding: 2px 9px; border: 1px solid var(--in-edge); background: var(--l3);
		color: var(--ink); font: 700 11.5px/1.3 var(--font-display);
		letter-spacing: 0; text-transform: none; font-variant-numeric: tabular-nums;
	}
	.ai-fields :global(.context-size-slider-row) { gap: 6px; }
	.ai-fields :global(.context-size-ticks) {
		padding: 0; color: var(--ink-3); font: 400 9px/1.3 var(--font-display);
	}
	.ai-fields :global(.context-size-note) {
		color: var(--ink-3); font: 400 12px/1.5 var(--font-ui);
	}

	.ai-fields .llm-advanced-params {
		padding: 12px;
		border: 1px solid var(--in-edge);
		background: var(--l3);
	}
	.ai-fields .llm-advanced-params summary {
		font: 700 10px/1.4 var(--font-display);
		letter-spacing: .15em; text-transform: uppercase;
		color: var(--ink-2); cursor: pointer; user-select: none;
	}
	.ai-fields .llm-advanced-params[open] summary { margin-bottom: 12px; }
	.llm-param-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
		gap: 16px;
	}
	.llm-advanced-params[open] .llm-param-grid { margin-top: 0; }
	.llm-param-row { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
	.llm-param-label {
		display: flex; justify-content: space-between; align-items: center; gap: 8px;
		font: 700 10px/1.3 var(--font-display); letter-spacing: .15em;
		text-transform: uppercase; color: var(--ink-3);
	}
	.llm-param-value {
		padding: 2px 9px; border: 1px solid var(--in-edge); background: var(--l2);
		color: var(--ink); font: 700 11.5px/1.3 var(--font-display);
		letter-spacing: 0; text-transform: none; font-variant-numeric: tabular-nums;
	}
</style>
