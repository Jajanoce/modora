<script lang="ts">
	import { untrack } from 'svelte';
	import ScreenRecordForm from '$lib/components/mod-host/ScreenRecordForm.svelte';
	import { createModHostClient, type ModHostResult } from '$lib/services/mod-host/client';
	import { modHostErrorMessageKey } from '$lib/services/mod-host/errors';
	import {
		screenInitialValues,
		screenProblemMessageKey,
		screenRecordLabel,
		type ScreenFormState,
	} from '$lib/services/mod-host/screens';
	import type { RecordWrite, ScreenRecord, ScreenView } from '$lib/services/mod-host/types';
	import * as m from '$lib/paraglide/messages';

	interface Props {
		id: string;
	}
	interface Editor {
		token: number;
		recordId: string | null;
		initial: ScreenFormState;
	}
	let { id }: Props = $props();
	const client = createModHostClient();
	let open = $state(false);
	let view = $state.raw<ScreenView | null>(null);
	let loading = $state(false);
	let error = $state('');
	let loadedId: string | null = null;
	let activeId = '';
	let requestId = 0;
	let editor = $state.raw<Editor | null>(null);
	let writing = $state(false);
	let saveError = $state('');
	let actionError = $state('');
	let reviewed = $state.raw<{ recordId: string; revision: number } | null>(null);
	let editorSeq = 0;
	let writeSeq = 0;
	let pendingWrite = 0;
	const canCreate = $derived(view?.screen.actions.includes('create') ?? false);
	const canEdit = $derived(view?.screen.actions.includes('edit') ?? false);
	const canDelete = $derived(view?.screen.actions.includes('delete') ?? false);
	const canSelect = $derived(view?.screen.actions.includes('select') ?? false);

	async function load(target: string, reload = false, quiet = false) {
		if (!reload && (loading || loadedId === target)) return;
		const ticket = ++requestId;
		if (!quiet) loading = true;
		error = '';
		reviewed = null;
		const result = await client.screenLoad(target);
		if (ticket !== requestId) return;
		loading = false;
		if (result.status === 'ok') {
			loadedId = target;
			view = result.value;
		} else {
			loadedId = null;
			view = null;
			error = m[modHostErrorMessageKey(result.status === 'error' ? result.code : 'UNKNOWN')]();
		}
	}

	function clearEditor() {
		editor = null;
		saveError = '';
	}

	function closeEditor() {
		writeSeq++;
		clearEditor();
	}

	function openEditor(record: ScreenRecord | null) {
		if (!view || view.problem !== null || writing) return;
		writeSeq++;
		reviewed = null;
		actionError = '';
		saveError = '';
		editor = {
			token: ++editorSeq,
			recordId: record?.id ?? null,
			initial: screenInitialValues(view.screen, record ? record.values : view.draft),
		};
	}

	async function runWrite(
		call: (targetId: string, screenId: string, expectedRevision: number) => Promise<ModHostResult<RecordWrite>>,
		onSuccess: () => void,
		onError: (message: string) => void,
	) {
		if (!view || writing || view.problem !== null) return;
		const targetId = id;
		const screenId = view.screen.id;
		const expectedRevision = view.revision;
		const token = ++writeSeq;
		pendingWrite = token;
		writing = true;
		const result = await call(targetId, screenId, expectedRevision);
		const current = token === writeSeq && targetId === id;
		if (pendingWrite === token && targetId === id) {
			pendingWrite = 0;
			writing = false;
		}
		if (current) {
			if (result.status === 'ok') onSuccess();
			else {
				onError(m[modHostErrorMessageKey(result.status === 'error' ? result.code : 'UNKNOWN')]());
				return;
			}
		}
		if (result.status === 'ok' && targetId === id) await load(targetId, true, true);
	}

	function save(values: Record<string, unknown>) {
		if (!view || !editor || writing || view.problem !== null) return;
		const token = editor.token;
		const recordId = editor.recordId;
		saveError = '';
		actionError = '';
		void runWrite(
			(targetId, screenId, expectedRevision) => recordId === null
				? client.screenCreate(targetId, screenId, expectedRevision, values)
				: client.screenEdit(targetId, screenId, expectedRevision, recordId, values),
			() => { if (editor?.token === token) clearEditor(); },
			(message) => { if (editor?.token === token) saveError = message; },
		);
	}

	function select(record: ScreenRecord) {
		if (!view || !canSelect || writing || view.problem !== null) return;
		const recordId = record.id;
		actionError = '';
		void runWrite(
			(targetId, screenId, expectedRevision) => client.screenSelect(targetId, screenId, expectedRevision, recordId),
			() => {},
			(message) => { actionError = message; },
		);
	}

	function reviewDelete(record: ScreenRecord) {
		if (!view || !canDelete || writing || view.problem !== null) return;
		actionError = '';
		reviewed = { recordId: record.id, revision: view.revision };
	}

	function confirmDelete(record: ScreenRecord) {
		if (!view || !canDelete || writing || view.problem !== null) return;
		if (!reviewed || reviewed.recordId !== record.id || reviewed.revision !== view.revision) return;
		reviewed = null;
		actionError = '';
		const recordId = record.id;
		void runWrite(
			(targetId, screenId, expectedRevision) => client.screenDelete(targetId, screenId, expectedRevision, recordId),
			() => { if (editor?.recordId === recordId) clearEditor(); },
			(message) => { actionError = message; },
		);
	}

	function reload() {
		writeSeq++;
		clearEditor();
		reviewed = null;
		actionError = '';
		void load(id, true);
	}

	$effect(() => {
		const target = id;
		const isOpen = open;
		untrack(() => {
			if (target !== activeId) {
				activeId = target;
				requestId++;
				loadedId = null;
				view = null;
				loading = false;
				error = '';
				writeSeq++;
				pendingWrite = 0;
				writing = false;
				reviewed = null;
				actionError = '';
				clearEditor();
			}
			if (isOpen) void load(target);
		});
	});
</script>

<details bind:open>
	<summary>{m.mod_host_screen_label()}</summary>
	{#if loading}
		<p role="status" aria-busy="true" aria-live="polite">{m.mod_host_screen_loading()}</p>
	{:else if error}
		<p role="alert">{error}</p>
	{:else if view}
		<section aria-label={view.screen.title}>
			<h4>{view.screen.title}</h4>
			{#if view.problem !== null}
				{@const problemKey = screenProblemMessageKey(view.problem)}
				<p role="alert">{m.mod_host_screen_problem()}</p>
				<p>{m[problemKey]()}</p>
			{:else}
				{#if view.records.length === 0}
					<p>{m.mod_host_screen_empty()}</p>
				{:else}
					<ul>
						{#each view.records as record (record.id)}
							<li aria-current={record.id === view.selection ? 'true' : undefined}>
								{screenRecordLabel(view.screen, record)}
								{#if record.id === view.selection}
									{' '}<span class="ui-badge">{m.mod_host_screen_selected()}</span>
								{/if}
								{#if canEdit}
									{' '}<button type="button" class="btn btn-sm btn-secondary" disabled={writing}
										onclick={() => openEditor(record)}>{m.mod_host_screen_edit()}</button>
								{/if}
								{#if canSelect}
									{' '}<button type="button" class="btn btn-sm btn-secondary" disabled={writing}
										onclick={() => select(record)}>{m.mod_host_screen_select()}</button>
								{/if}
								{#if canDelete}
									{' '}<button type="button" class="btn btn-sm btn-secondary" disabled={writing}
										onclick={() => reviewDelete(record)}>{m.mod_host_screen_delete()}</button>
								{/if}
								{#if canDelete && reviewed?.recordId === record.id && reviewed.revision === view.revision}
									<p class="hint">{m.mod_host_screen_delete_prompt({ label: screenRecordLabel(view.screen, record) })}</p>
									<button type="button" class="btn btn-sm btn-secondary" disabled={writing}
										onclick={() => { reviewed = null; }}>{m.mod_host_screen_cancel()}</button>
									<button type="button" class="btn btn-sm btn-danger" disabled={writing}
										onclick={() => confirmDelete(record)}>{m.mod_host_screen_delete_confirm()}</button>
								{/if}
							</li>
						{/each}
					</ul>
				{/if}
				{#if actionError}<p role="alert">{actionError}</p>{/if}
				{#if canCreate}
					<button type="button" class="btn btn-sm btn-secondary" disabled={writing}
						onclick={() => openEditor(null)}>{m.mod_host_screen_new()}</button>
				{/if}
				{#if editor}
					{#key editor.token}
						<ScreenRecordForm fields={view.screen.fields} initial={editor.initial} pending={writing} error={saveError}
							save={(values) => { void save(values); }} cancel={closeEditor} />
					{/key}
				{/if}
			{/if}
		</section>
	{/if}
	{#if !loading && (error || view)}
		<button type="button" class="btn btn-sm btn-secondary" onclick={reload}>{m.mod_host_screen_reload()}</button>
	{/if}
</details>
