<script lang="ts">
	import type { ModSettings, SettingDeclaration, SettingsSchema } from '$lib/services/mod-host/types';

	interface Props {
		schema: SettingsSchema;
		values: ModSettings;
		disabled: boolean;
		save: (settings: ModSettings) => void;
	}
	let { schema, values, disabled, save }: Props = $props();
	let error = $state('');
	const fields = $derived(Object.entries(schema));

	function submit(event: SubmitEvent) {
		event.preventDefault();
		if (disabled || !(event.currentTarget instanceof HTMLFormElement)) return;
		error = '';
		const form = new FormData(event.currentTarget);
		const changes: [string, ModSettings[string]][] = [];
		for (const [name, declaration] of fields) {
			const value = readValue(declaration, form.get(name));
			if (value === undefined) { error = `Invalid value for ${name}.`; return; }
			if (value !== (values[name] ?? declaration.default)) changes.push([name, value]);
		}
		if (changes.length) save(Object.fromEntries(changes));
	}

	function readValue(field: SettingDeclaration, value: FormDataEntryValue | null) {
		if (field.type === 'boolean') return value === 'on';
		if (typeof value !== 'string') return undefined;
		if (field.type === 'integer') {
			const number = Number(value);
			return value !== '' && Number.isSafeInteger(number) && number >= field.min && number <= field.max ? number : undefined;
		}
		if (field.type === 'string') return new TextEncoder().encode(value).length <= field.maxLength ? value : undefined;
		return field.values.includes(value) ? value : undefined;
	}
</script>

<details class="mod-settings">
	<summary>Settings</summary>
	<form class="mod-settings-form" onsubmit={submit}>
		<div class="mod-settings-fields">
			{#each fields as [name, field] (name)}
				{@const value = values[name] ?? field.default}
				{#if field.type === 'boolean'}
					<label class="setting-row mod-setting-row">
						<span class="setting-info"><span class="setting-label">{name}</span></span>
						<input type="checkbox" class="settings-toggle" {name} checked={value === true} {disabled} />
					</label>
				{:else}
					<label class="z-field">
						<span class="z-field__label">{name}</span>
						{#if field.type === 'integer'}
							<input type="number" class="z-field__input" {name} value={Number(value)} min={field.min} max={field.max} step="1" required {disabled} />
						{:else if field.type === 'string'}
							<input type="text" class="z-field__input" {name} value={String(value)} maxlength={field.maxLength} {disabled} />
						{:else}
							<span class="settings-select">
								<select class="z-field__input" {name} value={String(value)} {disabled}>
									{#each field.values as choice (choice)}<option value={choice}>{choice}</option>{/each}
								</select>
							</span>
						{/if}
					</label>
				{/if}
			{/each}
		</div>
		{#if error}<p role="alert">{error}</p>{/if}
		<div class="form-actions">
			<button type="submit" class="z-btn z-btn--small" {disabled}>Save settings</button>
		</div>
	</form>
</details>

<style>
	.mod-settings { margin: 0; }
	.mod-settings > summary { cursor: pointer; font: 700 13px/1.4 var(--font-display); color: var(--color-text-muted); }
	.mod-settings > summary:focus-visible { outline: var(--z-focus-width) solid var(--color-focus); outline-offset: var(--z-focus-offset); }
	.mod-settings[open] > summary { margin-bottom: 12px; color: var(--text-primary); }
	.mod-settings-form { display: flex; flex-direction: column; gap: 16px; background-color: var(--z-paper); }
	.mod-settings-fields { display: flex; flex-direction: column; gap: 14px; }
	.mod-settings-fields :global(.setting-row.mod-setting-row) { padding: 0; }
	.settings-select > select { appearance: none; width: 100%; padding-inline-end: 32px; cursor: pointer; }
	.form-actions { display: flex; justify-content: flex-end; }
	p[role='alert'] { margin: 0; font-size: 13px; color: var(--color-error-text); }
</style>
