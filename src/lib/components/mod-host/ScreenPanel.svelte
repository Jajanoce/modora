<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import CompanionProjectionControls from '$lib/components/mod-host/CompanionProjectionControls.svelte';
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
		instance: number;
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
	let loadTicket = 0;
	let panelGeneration = 0;
	let editor = $state.raw<Editor | null>(null);
	let saveError = $state('');
	let actionError = $state('');
	let pendingDelete = $state.raw<{ recordId: string; revision: number } | null>(null);
	// writePending owns the write IPC in flight; awaitingRefresh keeps writes locked
	// until the latest load applies the refreshed view. Cancel during either closes
	// only the editor; canceledWriteId is owned by that write and holds Reload until
	// its write and refresh settle. feedbackEpoch and editor instance tokens only
	// decide which stale callbacks may still touch the UI.
	let editorInstanceSeq = 0;
	let writePending = $state(false);
	let awaitingRefresh = $state(false);
	let writeSeq = 0;
	let activeWriteId = 0;
	let canceledWriteId: number | null = $state(null);
	const canceledWrite = $derived(canceledWriteId !== null);
	let feedbackEpoch = 0;
	const canCreate = $derived(view?.screen.actions.includes('create') ?? false);
	const canEdit = $derived(view?.screen.actions.includes('edit') ?? false);
	const canDelete = $derived(view?.screen.actions.includes('delete') ?? false);
	const canSelect = $derived(view?.screen.actions.includes('select') ?? false);
	const writesLocked = $derived(writePending || awaitingRefresh);
	const actionsLocked = $derived(writesLocked || loading);

	async function load(target: string, reload = false, quiet = false) {
		if (!reload && (loading || loadedId === target)) return;
		const ticket = ++loadTicket;
		const generation = panelGeneration;
		if (!quiet) loading = true;
		error = '';
		pendingDelete = null;
		const result = await client.screenLoad(target);
		if (ticket !== loadTicket || generation !== panelGeneration) return;
		loading = false;
		if (result.status === 'ok') {
			loadedId = target;
			view = result.value;
		} else {
			loadedId = null;
			view = null;
			error = m[modHostErrorMessageKey(result.status === 'error' ? result.code : 'UNKNOWN')]();
		}
		awaitingRefresh = false;
	}

	/** Reset the mounted form and its save error without touching write feedback. */
	function resetEditorState() {
		editor = null;
		saveError = '';
	}

	/** Dismiss the editor from Cancel without aborting a write; late save errors route to the panel alert. */
	function cancelEditor() {
		if (writesLocked && activeWriteId !== 0) canceledWriteId = activeWriteId;
		resetEditorState();
	}

	function openEditor(record: ScreenRecord | null) {
		if (!view || view.problem !== null || actionsLocked) return;
		feedbackEpoch++;
		pendingDelete = null;
		actionError = '';
		saveError = '';
		editor = {
			instance: ++editorInstanceSeq,
			recordId: record?.id ?? null,
			initial: screenInitialValues(view.screen, record ? record.values : view.draft),
		};
	}

	async function runWrite(
		call: (targetId: string, screenId: string, expectedRevision: number) => Promise<ModHostResult<RecordWrite>>,
		onSuccess: () => void,
		onError: (message: string) => void,
	) {
		if (!view || actionsLocked || view.problem !== null) return;
		const writeId = ++writeSeq;
		activeWriteId = writeId;
		const generation = panelGeneration;
		const targetId = id;
		const screenId = view.screen.id;
		const expectedRevision = view.revision;
		const feedback = ++feedbackEpoch;
		writePending = true;
		const result = await call(targetId, screenId, expectedRevision);
		if (generation !== panelGeneration) return;
		if (result.status === 'ok') {
			awaitingRefresh = true;
			writePending = false;
			await load(targetId, true, true);
			if (generation !== panelGeneration) return;
			if (activeWriteId === writeId) activeWriteId = 0;
			if (canceledWriteId === writeId) canceledWriteId = null;
			if (feedback === feedbackEpoch) onSuccess();
		} else {
			writePending = false;
			if (activeWriteId === writeId) activeWriteId = 0;
			if (canceledWriteId === writeId) canceledWriteId = null;
			if (feedback === feedbackEpoch) onError(m[modHostErrorMessageKey(result.status === 'error' ? result.code : 'UNKNOWN')]());
		}
	}

	function save(values: Record<string, unknown>) {
		if (!view || !editor || actionsLocked || view.problem !== null) return;
		const instance = editor.instance;
		const recordId = editor.recordId;
		saveError = '';
		actionError = '';
		void runWrite(
			(targetId, screenId, expectedRevision) => recordId === null
				? client.screenCreate(targetId, screenId, expectedRevision, values)
				: client.screenEdit(targetId, screenId, expectedRevision, recordId, values),
			() => { if (editor?.instance === instance) resetEditorState(); },
			(message) => {
				if (editor?.instance === instance) saveError = message;
				else actionError = message;
			},
		);
	}

	function select(record: ScreenRecord) {
		if (!view || !canSelect || actionsLocked || view.problem !== null) return;
		const recordId = record.id;
		actionError = '';
		void runWrite(
			(targetId, screenId, expectedRevision) => client.screenSelect(targetId, screenId, expectedRevision, recordId),
			() => {},
			(message) => { actionError = message; },
		);
	}

	function requestDelete(record: ScreenRecord) {
		if (!view || !canDelete || actionsLocked || view.problem !== null) return;
		actionError = '';
		pendingDelete = { recordId: record.id, revision: view.revision };
	}

	function confirmDelete(record: ScreenRecord) {
		if (!view || !canDelete || actionsLocked || view.problem !== null) return;
		if (!pendingDelete || pendingDelete.recordId !== record.id || pendingDelete.revision !== view.revision) return;
		pendingDelete = null;
		actionError = '';
		const recordId = record.id;
		void runWrite(
			(targetId, screenId, expectedRevision) => client.screenDelete(targetId, screenId, expectedRevision, recordId),
			() => { if (editor?.recordId === recordId) resetEditorState(); },
			(message) => { actionError = message; },
		);
	}

	function reload() {
		if (canceledWrite) return;
		feedbackEpoch++;
		resetEditorState();
		pendingDelete = null;
		actionError = '';
		void load(id, true);
	}

	$effect(() => {
		const target = id;
		const isOpen = open;
		untrack(() => {
			if (target !== activeId) {
				activeId = target;
				panelGeneration++;
				loadTicket++;
				loadedId = null;
				view = null;
				loading = false;
				error = '';
				feedbackEpoch++;
				writePending = false;
				awaitingRefresh = false;
				activeWriteId = 0;
				canceledWriteId = null;
				pendingDelete = null;
				actionError = '';
				resetEditorState();
			}
			if (isOpen) void load(target);
		});
	});

	onDestroy(() => {
		panelGeneration++;
		loadTicket++;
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
									{' '}<button type="button" class="btn btn-sm btn-secondary" disabled={actionsLocked}
										onclick={() => openEditor(record)}>{m.mod_host_screen_edit()}</button>
								{/if}
								{#if canSelect}
									{' '}<button type="button" class="btn btn-sm btn-secondary" disabled={actionsLocked}
										onclick={() => select(record)}>{m.mod_host_screen_select()}</button>
								{/if}
								{#if canDelete}
									{' '}<button type="button" class="btn btn-sm btn-secondary" disabled={actionsLocked}
										onclick={() => requestDelete(record)}>{m.mod_host_screen_delete()}</button>
								{/if}
								{#if canDelete && pendingDelete?.recordId === record.id && pendingDelete.revision === view.revision}
									<p class="hint">{m.mod_host_screen_delete_prompt({ label: screenRecordLabel(view.screen, record) })}</p>
									<button type="button" class="btn btn-sm btn-secondary" disabled={actionsLocked}
										onclick={() => { pendingDelete = null; }}>{m.mod_host_screen_cancel()}</button>
									<button type="button" class="btn btn-sm btn-danger" disabled={actionsLocked}
										onclick={() => confirmDelete(record)}>{m.mod_host_screen_delete_confirm()}</button>
								{/if}
							</li>
						{/each}
					</ul>
				{/if}
				{#if actionError}<p role="alert">{actionError}</p>{/if}
				{#if canCreate}
					<button type="button" class="btn btn-sm btn-secondary" disabled={actionsLocked}
						onclick={() => openEditor(null)}>{m.mod_host_screen_new()}</button>
				{/if}
				{#if editor}
					{#key editor.instance}
						<ScreenRecordForm fields={view.screen.fields} initial={editor.initial} pending={actionsLocked} error={saveError}
							save={(values) => { void save(values); }} cancel={cancelEditor} />
					{/key}
				{/if}
				<CompanionProjectionControls id={id} screenId={view.screen.id} screenRevision={view.revision}
					selection={view.selection} locked={actionsLocked} />
			{/if}
		</section>
	{/if}
	{#if !loading && (error || view)}
		<button type="button" class="btn btn-sm btn-secondary" disabled={canceledWrite} onclick={reload}>{m.mod_host_screen_reload()}</button>
	{/if}
</details>

<style>
	details { margin: 0; }
	summary { cursor: pointer; font-size: 14px; font-weight: 500; color: var(--text-secondary); }
	details[open] > summary { margin-bottom: 12px; color: var(--text-primary); }
	section { display: flex; flex-direction: column; gap: 12px; }
	h4 { margin: 0; font-size: 14px; font-weight: 600; color: var(--text-primary); }
	ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
	li { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 10px; border: 1px solid var(--border-subtle); border-radius: var(--radius-control); background: var(--bg-secondary); font-size: 13px; color: var(--text-primary); }
	li > .hint { flex-basis: 100%; margin: 0; color: var(--text-secondary); }
	p[role='alert'] { margin: 0; font-size: 13px; color: var(--color-error); }
	details > button { align-self: flex-start; margin-top: 12px; }
</style>
