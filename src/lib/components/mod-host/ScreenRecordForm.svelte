<script lang="ts">
	import { untrack } from 'svelte';
	import { modHostErrorMessageKey } from '$lib/services/mod-host/errors';
	import {
		classifyScreenIssues,
		screenFormToValues,
		screenIdSetDraftIssue,
		screenIdSetIssues,
		screenValuesIssues,
		utf8ByteLength,
		type ScreenFieldIssue,
		type ScreenFormState,
		type ScreenIdSetIssueReason,
	} from '$lib/services/mod-host/screens';
	import type { ScreenField, ScreenIdSetField } from '$lib/services/mod-host/types';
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
	const uid = $props.id();
	let raw = $state<ScreenFormState>(untrack(() => ({ ...initial })));
	let typed = $state<Record<string, string>>({});
	let issues = $state<Record<string, ScreenFieldIssue>>({});
	let idSetIssues = $state<Record<string, ScreenIdSetIssueReason>>({});
	let unknownIssue = $state(false);

	function textValue(id: string): string {
		const value = raw[id];
		return typeof value === 'string' ? value : '';
	}

	function idSetValue(id: string): string[] {
		const value = raw[id];
		return Array.isArray(value) ? value : [];
	}

	function idSetInputId(id: string): string {
		return `${uid}-id-set-${id}`;
	}

	function focusIdSetInput(id: string) {
		if (typeof document === 'undefined') return;
		(document.getElementById(idSetInputId(id)) as HTMLInputElement | null)?.focus();
	}

	function clearIdSetIssue(id: string) {
		if (!Object.hasOwn(idSetIssues, id)) return;
		const next = { ...idSetIssues };
		delete next[id];
		idSetIssues = next;
	}

	function setValue(id: string, value: string | boolean | string[]) {
		raw = { ...raw, [id]: value };
		unknownIssue = false;
		if (Object.hasOwn(issues, id)) {
			const next = { ...issues };
			delete next[id];
			issues = next;
		}
	}

	function typeIdSet(id: string, value: string) {
		typed = { ...typed, [id]: value };
		clearIdSetIssue(id);
	}

	function addIdSetItem(field: ScreenIdSetField) {
		if (pending) return;
		const items = idSetValue(field.id);
		const candidate = typed[field.id] ?? '';
		const reason = screenIdSetDraftIssue(items, candidate, field);
		if (reason) {
			idSetIssues = { ...idSetIssues, [field.id]: reason };
			focusIdSetInput(field.id);
			return;
		}
		clearIdSetIssue(field.id);
		typed = { ...typed, [field.id]: '' };
		setValue(field.id, [...items, candidate]);
		focusIdSetInput(field.id);
	}

	function removeIdSetItem(field: ScreenIdSetField, index: number) {
		if (pending) return;
		clearIdSetIssue(field.id);
		setValue(field.id, idSetValue(field.id).filter((_, itemIndex) => itemIndex !== index));
		focusIdSetInput(field.id);
	}

	function idSetErrorMessage(reason: ScreenIdSetIssueReason, field: ScreenIdSetField): string {
		switch (reason) {
			case 'empty': return m.mod_host_screen_id_set_error_empty();
			case 'too-many': return m.mod_host_screen_id_set_error_max({ max: field.maxItems });
			case 'too-long': return m.mod_host_screen_id_set_error_length({ max: field.maxItemLength });
			case 'duplicate': return m.mod_host_screen_id_set_error_duplicate();
			case 'invalid-characters':
			case 'invalid-shape': return m.mod_host_screen_id_set_error_invalid();
			case 'bounds': return m.mod_host_screen_id_set_error_bounds();
			case 'not-array':
			case 'invalid-type': return m.mod_host_screen_id_set_error_value();
		}
	}

	function submit(event: SubmitEvent) {
		event.preventDefault();
		if (pending) return;
		let nextRaw = raw;
		let nextTyped = typed;
		let nextIdSetIssues = idSetIssues;
		let invalidIdSet: string | undefined;
		for (const field of fields) {
			if (field.type !== 'id-set') continue;
			const draft = nextTyped[field.id] ?? '';
			if (draft.trim() === '') continue;
			const current = nextRaw[field.id];
			const items = Array.isArray(current) ? current : [];
			const reason = screenIdSetDraftIssue(items, draft, field);
			if (reason) {
				nextIdSetIssues = { ...nextIdSetIssues, [field.id]: reason };
				invalidIdSet ??= field.id;
				continue;
			}
			nextRaw = { ...nextRaw, [field.id]: [...items, draft] };
			nextTyped = { ...nextTyped, [field.id]: '' };
			if (Object.hasOwn(nextIdSetIssues, field.id)) {
				const rest = { ...nextIdSetIssues };
				delete rest[field.id];
				nextIdSetIssues = rest;
			}
		}
		raw = nextRaw;
		typed = nextTyped;
		idSetIssues = nextIdSetIssues;
		if (invalidIdSet) {
			focusIdSetInput(invalidIdSet);
			return;
		}
		const values = screenFormToValues(fields, raw);
		const found = screenValuesIssues({ fields }, values);
		const summary = classifyScreenIssues(found);
		const fieldIssues = { ...summary.fieldIssues };
		for (const field of fields) {
			if (field.type !== 'id-set' || !Object.hasOwn(fieldIssues, field.id)) continue;
			delete fieldIssues[field.id];
			const reason = screenIdSetIssues(values[field.id], field)[0]?.reason;
			if (reason) idSetIssues = { ...idSetIssues, [field.id]: reason };
		}
		issues = fieldIssues;
		unknownIssue = summary.hasUnknown;
		if (found.length > 0) return;
		save(values);
	}
</script>

<form class="screen-form" onsubmit={submit} novalidate>
	<div class="screen-fields">
		{#each fields as field (field.id)}
			{@const issue = issues[field.id]}
			{@const idSetIssue = idSetIssues[field.id]}
			{@const text = textValue(field.id)}
			<div class="screen-field">
				{#if field.type === 'boolean'}
					<label class="setting-row">
						<span class="setting-info"><span class="setting-label">{field.label}</span></span>
						<input type="checkbox" class="settings-toggle" name={field.id} checked={raw[field.id] === true}
							onchange={(event) => setValue(field.id, event.currentTarget.checked)} disabled={pending}
							aria-invalid={issue ? 'true' : undefined} />
					</label>
				{:else if field.type === 'id-set'}
					<div class="ai-field id-set-field">
						<label class="settings-label" for={idSetInputId(field.id)}>{field.label}</label>
						<div class="id-set-control" role="group" aria-label={field.label}>
							{#if idSetValue(field.id).length > 0}
								<ul class="id-set-chips">
									{#each idSetValue(field.id) as item, index (`${index}-${item}`)}
										<li class="id-set-chip">
											<span>{item}</span>
											<button type="button" class="id-set-remove" aria-label={m.mod_host_screen_id_set_remove({ item })}
												disabled={pending} onclick={() => removeIdSetItem(field, index)}>×</button>
										</li>
									{/each}
								</ul>
							{/if}
							<div class="id-set-row">
								<input id={idSetInputId(field.id)} type="text" class="settings-field" name={`${field.id}-new`}
									value={typed[field.id] ?? ''} autocomplete="off" spellcheck="false"
									oninput={(event) => typeIdSet(field.id, event.currentTarget.value)}
									onkeydown={(event) => {
										if (event.key === 'Enter' && !event.isComposing) {
											event.preventDefault();
											addIdSetItem(field);
										}
									}}
									disabled={pending}
									aria-invalid={idSetIssue ? 'true' : undefined} />
								<button type="button" class="btn btn-sm btn-secondary" disabled={pending}
									onclick={() => addIdSetItem(field)}>{m.mod_host_screen_id_set_add()}</button>
							</div>
							<span class="hint id-set-count">{m.mod_host_screen_id_set_count({ count: idSetValue(field.id).length, max: field.maxItems })}</span>
							{#if idSetIssue}
								<p role="alert">{idSetErrorMessage(idSetIssue, field)}</p>
							{/if}
						</div>
					</div>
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
		<button type="button" class="btn btn-sm btn-secondary" onclick={cancel}>{m.mod_host_screen_cancel()}</button>
	</div>
</form>

<style>
	.screen-form { display: flex; flex-direction: column; gap: 16px; margin-top: 12px; }
	.screen-fields { display: flex; flex-direction: column; gap: 14px; }
	.screen-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
	.hint { margin: 0; color: var(--text-secondary); }
	p[role='alert'] { margin: 0; font-size: 13px; color: var(--color-error); }
	.form-actions { display: flex; flex-wrap: wrap; gap: 8px; }
	.id-set-control { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
	.id-set-chips { list-style: none; display: flex; flex-wrap: wrap; gap: 6px; margin: 0; padding: 0; }
	.id-set-chip { display: inline-flex; align-items: center; gap: 6px; padding: 3px 4px 3px 10px; border: 1px solid var(--border-subtle); border-radius: var(--radius-control); background: var(--bg-secondary); font-size: 13px; color: var(--text-primary); }
	.id-set-remove { display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 20px; padding: 0; border: none; border-radius: 50%; background: transparent; color: var(--text-secondary); font-size: 15px; line-height: 1; cursor: pointer; }
	.id-set-remove:hover:not(:disabled) { color: var(--color-error); background: color-mix(in srgb, var(--color-error) 12%, transparent); }
	.id-set-remove:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 1px; }
	.id-set-remove:disabled { opacity: 0.5; cursor: not-allowed; }
	.id-set-row { display: flex; gap: 8px; align-items: center; }
	.id-set-row .settings-field { flex: 1; min-width: 0; }
	.id-set-row .btn { flex-shrink: 0; }
	.id-set-count { align-self: flex-start; }
</style>
