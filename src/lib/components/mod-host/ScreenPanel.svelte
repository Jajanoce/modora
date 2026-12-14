<script lang="ts">
	import { untrack } from 'svelte';
	import { createModHostClient } from '$lib/services/mod-host/client';
	import { modHostErrorMessageKey } from '$lib/services/mod-host/errors';
	import { screenProblemMessageKey, screenRecordLabel } from '$lib/services/mod-host/screens';
	import type { ScreenView } from '$lib/services/mod-host/types';
	import * as m from '$lib/paraglide/messages';

	interface Props {
		id: string;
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

	function reload() {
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
				{@const problemKey = screenProblemMessageKey(view.problem) ?? 'mod_host_error_unknown'}
				<p role="alert">{m.mod_host_screen_problem()}</p>
				<p>{m[problemKey]()}</p>
			{:else if view.records.length === 0}
				<p>{m.mod_host_screen_empty()}</p>
			{:else}
				<ul>
					{#each view.records as record (record.id)}
						<li aria-current={record.id === view.selection ? 'true' : undefined}>
							{screenRecordLabel(view.screen, record)}
							{#if record.id === view.selection}
								<span>{m.mod_host_screen_selected()}</span>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
		</section>
	{/if}
	{#if !loading && (error || view)}
		<button type="button" class="btn btn-sm btn-secondary" onclick={reload}>{m.mod_host_screen_reload()}</button>
	{/if}
</details>
