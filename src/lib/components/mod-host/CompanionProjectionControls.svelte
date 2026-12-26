<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { createModHostClient, type ModHostResult } from '$lib/services/mod-host/client';
	import { modHostErrorMessageKey } from '$lib/services/mod-host/errors';
	import { companionApply, companionClear, companionWarningMessageKey } from '$lib/services/mod-host/screens';
	import type { CompanionView } from '$lib/services/mod-host/types';
	import * as m from '$lib/paraglide/messages';

	interface Props { id: string; screenId: string; screenRevision: number; selection: string | null; locked: boolean }
	let { id, screenId, screenRevision, selection, locked }: Props = $props();
	const client = createModHostClient();
	let activeId = '', panelGeneration = 0, destroyed = false;
	let capable = $state(false);
	let view = $state.raw<CompanionView | null>(null);
	let busy = $state(false);
	let error = $state('');
	let pendingTakeover = $state.raw<{ owner: string; screenRevision: number; companionRevision: number; selection: string } | null>(null);
	const status = $derived(view?.status ?? null);
	const conflictOwner = $derived(view?.owner && view.owner !== id ? view.owner : null);
	const takeover = $derived(
		pendingTakeover && pendingTakeover.screenRevision === screenRevision
			&& pendingTakeover.selection === selection && pendingTakeover.companionRevision === view?.revision
			&& pendingTakeover.owner === conflictOwner ? pendingTakeover : null,
	);
	const warningKeys = $derived([...new Set((view?.warnings ?? []).map((code) => companionWarningMessageKey(code)))]);
	const ready = $derived(!!view && !locked && !busy);
	const canApply = $derived(ready && selection !== null && !takeover);
	const canClear = $derived(ready && !takeover && ((status?.applied ?? false) || (status?.pending ?? null) !== null));
	async function refresh(generation = panelGeneration) {
		const result = await client.companionView();
		if (destroyed || generation !== panelGeneration) return;
		if (result.status === 'ok' && result.value && typeof result.value === 'object') { view = result.value; return; }
		view = null;
		if (result.status !== 'ok') error = m[modHostErrorMessageKey(result.status === 'error' ? result.code : 'UNKNOWN')]();
	}
	async function initialize(target: string, generation: number) {
		const snapshot = await client.list();
		if (destroyed || generation !== panelGeneration || target !== activeId) return;
		if (snapshot.status !== 'ok' || !snapshot.value || !Array.isArray(snapshot.value.mods)) return;
		const mod = snapshot.value.mods.find((item) => item.id === target);
		if (!mod?.capabilities.includes('companion.profile')) return;
		capable = true;
		await refresh(generation);
	}
	$effect(() => {
		const target = id;
		untrack(() => {
			if (target === activeId) return;
			activeId = target;
			panelGeneration++;
			capable = false; view = null; busy = false; error = ''; pendingTakeover = null;
			void initialize(target, panelGeneration);
		});
	});
	onDestroy(() => { destroyed = true; panelGeneration++; });
	async function mutate(run: () => Promise<ModHostResult<unknown>>) {
		if (busy || locked || !view) return;
		const generation = panelGeneration;
		busy = true; error = ''; pendingTakeover = null;
		try {
			const result = await run();
			if (destroyed || generation !== panelGeneration) return;
			if (result.status !== 'ok') error = m[modHostErrorMessageKey(result.status === 'error' ? result.code : 'UNKNOWN')]();
			await refresh(generation);
		} finally {
			if (!destroyed && generation === panelGeneration) busy = false;
		}
	}
	function apply() {
		if (!view || !canApply || selection === null) return;
		const owner = view.owner ?? null;
		if (owner !== null && owner !== id) {
			pendingTakeover = { owner, screenRevision, companionRevision: view.revision, selection };
			return;
		}
		const recordId = selection;
		void mutate(() => companionApply({ id, screenId, expectedRevision: screenRevision, recordId,
			takeover: false, expectedOwner: null, expectedAppliedRevision: null }));
	}
	function confirmTakeover() {
		const current = takeover;
		if (!current || locked || busy || !view) return;
		void mutate(() => companionApply({ id, screenId, expectedRevision: current.screenRevision,
			recordId: current.selection, takeover: true, expectedOwner: current.owner,
			expectedAppliedRevision: current.companionRevision }));
	}
</script>

{#if capable}
	<section class="setting-row" aria-label={m.mod_host_companion_label()}>
		<div class="setting-info">
			<span class="setting-label">{m.mod_host_companion_label()}</span>
			<span class="setting-desc">{m.mod_host_companion_desc()}</span>
			{#if view?.status}
				<span>
					<span class="ui-badge">{view.status.applied ? m.mod_host_companion_status_applied() : m.mod_host_companion_status_not_applied()}</span>
					{#if view.status.pending === 'apply'}
						{' '}<span class="ui-badge">{m.mod_host_companion_status_pending_apply()}</span>
					{:else if view.status.pending === 'clear'}
						{' '}<span class="ui-badge">{m.mod_host_companion_status_pending_clear()}</span>
					{/if}
				</span>
			{/if}
			{#if view?.owner}<span class="setting-desc">{m.mod_host_companion_owner({ owner: view.owner })}</span>{/if}
			{#each warningKeys as key (key)}<span class="hint" role="status">{m[key]()}</span>{/each}
			{#if error}<span role="alert">{error}</span>{/if}
		</div>
		<div>
			{#if takeover}
				<p class="hint">{m.mod_host_companion_takeover_prompt({ owner: takeover.owner })}</p>
				<button type="button" class="btn btn-sm btn-secondary" disabled={busy}
					onclick={() => { pendingTakeover = null; }}>{m.mod_host_screen_cancel()}</button>
				{' '}<button type="button" class="btn btn-sm btn-danger" disabled={busy || locked}
					onclick={confirmTakeover}>{m.mod_host_companion_takeover_confirm()}</button>
			{:else}
				<button type="button" class="btn btn-sm btn-secondary" disabled={!canApply}
					onclick={apply}>{m.mod_host_companion_apply()}</button>
				{' '}<button type="button" class="btn btn-sm btn-secondary" disabled={!canClear}
					onclick={() => { if (canClear) void mutate(() => companionClear()); }}>{m.mod_host_companion_clear()}</button>
			{/if}
		</div>
	</section>
{/if}
