<script lang="ts">
	import { untrack } from 'svelte';
	import ScreenRecordForm from '$lib/components/mod-host/ScreenRecordForm.svelte';
	import { createModHostClient } from '$lib/services/mod-host/client';
	import { modHostErrorMessageKey } from '$lib/services/mod-host/errors';
	import {
		screenInitialValues,
		screenProblemMessageKey,
		screenRecordLabel,
		type ScreenFormState,
	} from '$lib/services/mod-host/screens';
	import type { ScreenRecord, ScreenView } from '$lib/services/mod-host/types';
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
	let saving = $state(false);
	let saveError = $state('');
	let editorSeq = 0;
	let writeSeq = 0;
	const canCreate = $derived(view?.screen.actions.includes('create') ?? false);
	const canEdit = $derived(view?.screen.actions.includes('edit') ?? false);

	async function load(target: string, reload = false) {
		if (!reload && (loading || loadedId === target)) return;
		const ticket = ++requestId;
		loading = true;
		error = '';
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

	function closeEditor() {
		writeSeq++;
		editor = null;
		saving = false;
		saveError = '';
	}

	function openEditor(record: ScreenRecord | null) {
		if (!view || view.problem !== null || saving) return;
		writeSeq++;
		saveError = '';
		editor = {
			token: ++editorSeq,
			recordId: record?.id ?? null,
			initial: screenInitialValues(view.screen, record ? record.values : view.draft),
		};
	}

	async function save(values: Record<string, unknown>) {
		if (!view || !editor || saving || view.problem !== null) return;
		const targetId = id;
		const token = editor.token;
		const recordId = editor.recordId;
		const screenId = view.screen.id;
		const expectedRevision = view.revision;
		const write = ++writeSeq;
		saving = true;
		saveError = '';
		const result = recordId === null
			? await client.screenCreate(targetId, screenId, expectedRevision, values)
			: await client.screenEdit(targetId, screenId, expectedRevision, recordId, values);
		if (write !== writeSeq || targetId !== id || editor?.token !== token) return;
		saving = false;
		if (result.status === 'ok') {
			editor = null;
			saveError = '';
			await load(targetId, true);
		} else {
			saveError = m[modHostErrorMessageKey(result.status === 'error' ? result.code : 'UNKNOWN')]();
		}
	}

	function reload() {
		closeEditor();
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
				closeEditor();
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
									{' '}<button type="button" class="btn btn-sm btn-secondary" disabled={saving}
										onclick={() => openEditor(record)}>{m.mod_host_screen_edit()}</button>
								{/if}
							</li>
						{/each}
					</ul>
				{/if}
				{#if canCreate}
					<button type="button" class="btn btn-sm btn-secondary" disabled={saving}
						onclick={() => openEditor(null)}>{m.mod_host_screen_new()}</button>
				{/if}
				{#if editor}
					{#key editor.token}
						<ScreenRecordForm fields={view.screen.fields} initial={editor.initial} pending={saving} error={saveError}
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
