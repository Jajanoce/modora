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

<details>
	<summary>Settings</summary>
	<form onsubmit={submit}>
		{#each fields as [name, field] (name)}
			{@const value = values[name] ?? field.default}
			<label class="setting-row">
				<span>{name}</span>
				{#if field.type === 'boolean'}
					<input type="checkbox" {name} checked={value === true} {disabled} />
				{:else if field.type === 'integer'}
					<input type="number" class="settings-field" {name} value={Number(value)} min={field.min} max={field.max} step="1" required {disabled} />
				{:else if field.type === 'string'}
					<input type="text" class="settings-field" {name} value={String(value)} maxlength={field.maxLength} {disabled} />
				{:else}
					<select class="settings-field" {name} value={String(value)} {disabled}>
						{#each field.values as choice (choice)}<option value={choice}>{choice}</option>{/each}
					</select>
				{/if}
			</label>
		{/each}
		{#if error}<p role="alert">{error}</p>{/if}
		<button type="submit" class="btn btn-sm btn-secondary" {disabled}>Save settings</button>
	</form>
</details>
