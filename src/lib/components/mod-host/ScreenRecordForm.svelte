<script lang="ts">
	import { untrack } from 'svelte';
	import { modHostErrorMessageKey } from '$lib/services/mod-host/errors';
	import {
		classifyScreenIssues,
		screenFormToValues,
		screenValuesIssues,
		utf8ByteLength,
		type ScreenFieldIssue,
		type ScreenFormState,
	} from '$lib/services/mod-host/screens';
	import type { ScreenField } from '$lib/services/mod-host/types';
	import * as m from '$lib/paraglide/messages';

	interface Props {
		fields: ScreenField[];
		initial: ScreenFormState;
		pending: boolean;
		error: string;
		save: (values: Record<string, unknown>) => void;
		cancel: () => void;
	}
	let { fields, initial, pending, error, save, cancel }: Props = $props();
	let raw = $state<ScreenFormState>(untrack(() => ({ ...initial })));
	let issues = $state<Record<string, ScreenFieldIssue>>({});
	let unknownIssue = $state(false);

	function textValue(id: string): string {
		const value = raw[id];
		return typeof value === 'string' ? value : '';
	}

	function setValue(id: string, value: string | boolean) {
		raw = { ...raw, [id]: value };
		unknownIssue = false;
		if (Object.hasOwn(issues, id)) {
			const next = { ...issues };
			delete next[id];
			issues = next;
		}
	}

	function submit(event: SubmitEvent) {
		event.preventDefault();
		if (pending) return;
		const values = screenFormToValues(fields, raw);
		const found = screenValuesIssues({ fields }, values);
		const summary = classifyScreenIssues(found);
		issues = summary.fieldIssues;
		unknownIssue = summary.hasUnknown;
		if (found.length > 0) return;
		save(values);
	}
</script>

<form class="screen-form" onsubmit={submit} novalidate>
	<div class="screen-fields">
		{#each fields as field (field.id)}
			{@const issue = issues[field.id]}
			{@const text = textValue(field.id)}
			<div class="screen-field">
				{#if field.type === 'boolean'}
					<label class="setting-row">
						<span class="setting-info"><span class="setting-label">{field.label}</span></span>
						<input type="checkbox" class="settings-toggle" name={field.id} checked={raw[field.id] === true}
							onchange={(event) => setValue(field.id, event.currentTarget.checked)} disabled={pending}
							aria-invalid={issue ? 'true' : undefined} />
					</label>
				{:else}
					<label class="ai-field">
						<span class="settings-label">{field.label}</span>
						{#if field.type === 'integer'}
							<input type="number" class="settings-field" name={field.id} value={text} min={field.min} max={field.max} step="1"
								oninput={(event) => setValue(field.id, event.currentTarget.value)} disabled={pending}
								aria-invalid={issue ? 'true' : undefined} />
						{:else if field.type === 'string'}
							<input type="text" class="settings-field" name={field.id} value={text}
								oninput={(event) => setValue(field.id, event.currentTarget.value)} disabled={pending}
								aria-invalid={issue ? 'true' : undefined} />
						{:else if field.type === 'enum'}
							<span class="settings-select">
								<select class="settings-field" name={field.id} value={text}
									onchange={(event) => setValue(field.id, event.currentTarget.value)} disabled={pending}
									aria-invalid={issue ? 'true' : undefined}>
									<option value=""></option>
									{#each field.values as choice (choice)}<option value={choice}>{choice}</option>{/each}
								</select>
							</span>
						{:else if field.type === 'text'}
							<textarea name={field.id} class="settings-field" rows="4" value={text}
								oninput={(event) => setValue(field.id, event.currentTarget.value)} disabled={pending}
								aria-invalid={issue ? 'true' : undefined}></textarea>
						{/if}
					</label>
				{/if}
				{#if field.type === 'string' || field.type === 'text'}
					<p class="hint">{m.mod_host_screen_bytes({ used: utf8ByteLength(text), max: field.maxLength })}</p>
				{/if}
				{#if issue}
					<p role="alert">{m[modHostErrorMessageKey(issue === 'required' ? 'E_RECORD_REQUIRED' : 'E_RECORD_VALUE')]()}</p>
				{/if}
			</div>
		{/each}
	</div>
	{#if unknownIssue}<p role="alert">{m[modHostErrorMessageKey('E_RECORD_FIELD')]()}</p>{/if}
	{#if error}<p role="alert">{error}</p>{/if}
	<div class="form-actions">
		<button type="submit" class="btn btn-sm btn-secondary" disabled={pending}>{m.mod_host_screen_save()}</button>
		<button type="button" class="btn btn-sm btn-secondary" disabled={pending} onclick={cancel}>{m.mod_host_screen_cancel()}</button>
	</div>
</form>

<style>
	.screen-form { display: flex; flex-direction: column; gap: 16px; margin-top: 12px; }
	.screen-fields { display: flex; flex-direction: column; gap: 14px; }
	.screen-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
	.hint { margin: 0; color: var(--text-secondary); }
	p[role='alert'] { margin: 0; font-size: 13px; color: var(--color-error); }
	.form-actions { display: flex; flex-wrap: wrap; gap: 8px; }
</style>
