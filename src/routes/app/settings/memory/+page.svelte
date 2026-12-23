<script lang="ts">
	import type { FactCategory } from '$lib/types/memory';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { Button, Icon } from '$lib/components/ui';
	import Tabs from '$lib/components/ui/Tabs.svelte';
	import SettingsSection from '$lib/components/settings/SettingsSection.svelte';
	import MemoryInspector from '$lib/components/memory/MemoryInspector.svelte';
	import MemoryGraph from '$lib/components/memory/MemoryGraph.svelte';
	import MemoryGraphModal from '$lib/components/memory/MemoryGraphModal.svelte';
	import { Tabs as PrimitiveTabs } from 'bits-ui';
	import { liveQuery } from 'dexie';
	import { db } from '$lib/db';
	import { localPath } from '$lib/config/links';
	import '../settings-page.css';

	const tabs = [
		{ value: 'graph', label: 'Graph' },
		{ value: 'facts', label: 'Facts' },
		{ value: 'sessions', label: 'Sessions' },
		{ value: 'settings', label: 'Settings' }
	] as const;
	const tab = $derived(
		tabs.find((item) => item.value === page.url.searchParams.get('view'))?.value ?? 'graph'
	);
	const factId = $derived.by(() => {
		const value = page.url.searchParams.get('fact');
		return value && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) > 0
			? Number(value)
			: undefined;
	});
	let memoryDraft = $state('');
	let memoryBusy = $state(false);
	let memoryCategory = $state<FactCategory>('user');
	let memoryImportance = $state(50);
	let sessionView = $state('session');
	let advancedView = $state('state');
	let expanded = $state(false);
	let selectedId = $state<number | null>(null);
	let categories = $state<FactCategory[]>(['user', 'relationship', 'shared_experience']);
	let factCount = $state<number | null>(null);

	$effect(() => {
		const subscription = liveQuery(() => db.facts.count()).subscribe({
			next: (count) => (factCount = count),
			error: () => (factCount = null)
		});
		return () => subscription.unsubscribe();
	});

	function navigate(view: string, id?: number) {
		const url = new URL(page.url);
		url.searchParams.set('view', view);
		if (id !== undefined) url.searchParams.set('fact', String(id));
		else url.searchParams.delete('fact');
		void goto(url, { noScroll: true, keepFocus: true });
	}
	function inspectFact(id: number) {
		expanded = false;
		navigate('facts', id);
	}
</script>

<div class="page memory-page z-settings-detail">
	<header class="page-header">
		<h2>Memory</h2>
		<p>What Tsuki remembers about you and about the two of you.</p>
	</header>
	{#snippet memoryView(view: (typeof tabs)[number]['value'])}
			{#if view === 'graph'}
				<div class="graph-view">
					<div class="mem-toolbar">
						<Button
							variant="secondary"
							size="sm"
							onclick={(event: MouseEvent) => {
								if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
								expanded = true;
							}}><Icon name="external-link" size={14} />Expand graph</Button
						>
					</div>
					{#if !expanded}<MemoryGraph
							bind:selectedId
							bind:categories
							onInspect={inspectFact}
							onOpenFacts={() => navigate('facts')}
						/>{/if}
					<MemoryGraphModal
						bind:open={expanded}
						bind:categories
						bind:selectedId
						onInspect={inspectFact}
						onOpenFacts={() => {
							expanded = false;
							navigate('facts');
						}}
					/>
				</div>
			{:else if view === 'facts'}
				<MemoryInspector
					view="facts"
					bind:content={memoryDraft}
					bind:busy={memoryBusy}
					bind:newCategory={memoryCategory}
					bind:importance={memoryImportance}
					{factId}
					onShowAll={() => navigate('facts')}
				/>
			{:else if view === 'sessions'}
				<div class="sessions-view">
					<Tabs
						bind:value={sessionView}
						items={[
							{ value: 'session', label: 'Current' },
							{ value: 'sessions', label: 'Saved' }
						]}
						label="Session views"
					>
						{#snippet children(session)}<MemoryInspector
								view={session === 'session' ? 'session' : 'sessions'}
							/>{/snippet}
					</Tabs>
				</div>
			{:else}
				<div class="settings-view">
					<SettingsSection
						title="Memory storage"
						description="Memories are saved on this device and used in future conversations."
					>
						<p class="storage-copy">
							Use Facts to add or remove a memory. Back up or restore your saved data from Data
							settings.
						</p>
						<div class="btn-row">
							<Button variant="secondary" href={localPath('app', '/settings/data')}
								>Data settings<Icon name="arrow-right" size={16} /></Button
							>
						</div>
					</SettingsSection>
					<details class="advanced">
						<summary>Advanced</summary>
						<p>
							Inspect character state or test how a response is parsed. These tools do not change your
							saved state.
						</p>
						<Tabs
							bind:value={advancedView}
							items={[
								{ value: 'state', label: 'State' },
								{ value: 'test', label: 'Parser test' }
							]}
							label="Advanced memory tools"
						>
							{#snippet children(tool)}<MemoryInspector
									view={tool === 'state' ? 'state' : 'test'}
								/>{/snippet}
						</Tabs>
					</details>
				</div>
			{/if}
		{/snippet}
	<div class="memory-tabs">
		<PrimitiveTabs.Root bind:value={() => tab, navigate}>
			<PrimitiveTabs.List aria-label="Memory views" class="ui-tabs-list memory-tabs-list">
				{#each tabs as item (item.value)}
					<PrimitiveTabs.Trigger value={item.value} class="ui-tab memory-tab">{item.label}{#if item.value === 'facts' && factCount !== null}<span class="count" aria-hidden="true">{factCount}</span>{/if}</PrimitiveTabs.Trigger>
				{/each}
			</PrimitiveTabs.List>
			{#each tabs as item (item.value)}
				<PrimitiveTabs.Content value={item.value} class="ui-tab-panel">
					{#if tab === item.value}{@render memoryView(item.value)}{/if}
				</PrimitiveTabs.Content>
			{/each}
		</PrimitiveTabs.Root>
	</div>
</div>

<style>
	:global(.settings-layout) .memory-page.z-settings-detail {
		display: block;
		max-width: 1200px;
		width: 100%;
	}
	:global(.settings-layout) .memory-page .page-header h2 { margin: 0; }
	:global(.settings-layout) .memory-page .page-header p {
		margin: 8px 0 26px;
		font: 400 13.5px/1.45 var(--font-ui);
		color: var(--ink-2);
	}
	.memory-page .memory-tabs :global(.memory-tabs-list) {
		display: flex; gap: 4px; margin: 4px 0 26px; padding: 0; flex-wrap: wrap;
		border: 0; border-bottom: 1px solid var(--hairline); border-radius: 0; background: transparent; overflow: visible;
	}
	.memory-page .memory-tabs :global(.memory-tab) {
		flex: none; display: inline-flex; align-items: center; gap: 7px; margin-bottom: -1px; padding: 10px 16px;
		border: 0; border-bottom: 2px solid transparent; border-radius: 0; background: transparent;
		color: var(--ink-3); font: 500 13px/1.45 var(--font-ui); transition: none;
	}
	.memory-page .memory-tabs :global(.memory-tab:hover:not([data-state='active'])) { color: var(--ink); background: var(--l1); }
	.memory-page .memory-tabs :global(.memory-tab[data-state='active']) {
		color: var(--ink); background: transparent; font-weight: 700; border-bottom-color: var(--signal); box-shadow: none;
	}
	.memory-page .memory-tabs :global(.memory-tab:focus-visible) { outline: 3px solid var(--color-focus); outline-offset: 3px; }
	.memory-page .memory-tabs :global(.memory-tab .count) { font: 600 9.5px/1.3 var(--font-display); color: var(--ink-3); }
	.memory-page > :global(*) {
		flex-shrink: 0;
	}
	.page-header {
		margin-bottom: 0;
	}
	.memory-page :global(.ui-tab-panel) {
		margin-top: 0;
		min-width: 0;
	}
	.memory-page :global(.ui-tabs-list) {
		margin: 0 0 22px;
	}
	.graph-view {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr);
		grid-template-areas:
			'expand controls'
			'layout layout';
		align-items: center;
		column-gap: 10px;
		row-gap: 22px;
		min-width: 0;
	}
	.graph-view > .mem-toolbar {
		display: contents;
	}
	.graph-view > :global(.memory-graph-shell) {
		display: contents;
	}
	.graph-view > :global(.memory-graph-shell .controls) {
		grid-area: controls;
	}
	.graph-view > :global(.memory-graph-shell .graph-layout) {
		grid-area: layout;
	}
	.graph-view > .mem-toolbar > :global(.btn) {
		grid-area: expand;
	}
	:global(html:has(.app, .overlay-app) .settings-layout .z-settings-detail.memory-page .graph-view > .mem-toolbar > .btn) {
		background: var(--l3); color: var(--ink);
	}
	:global(html:has(.app, .overlay-app) .settings-layout .z-settings-detail.memory-page .graph-view > .mem-toolbar > .btn:hover:not(:disabled)) {
		background: var(--l4);
	}
	.sessions-view,
	.settings-view {
		min-width: 0;
	}
	.settings-view {
		display: flex;
		flex-direction: column;
		gap: 24px;
	}
	.storage-copy {
		margin: 0;
		font-size: 13px;
		line-height: 1.55;
		color: var(--ink-2);
	}
	.btn-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 10px;
		padding: 0 3px 3px 0;
	}
	.memory-page .advanced {
		display: block;
		margin: 0;
		padding: 0;
		border: 0;
		border-radius: 0;
		background: transparent;
		box-shadow: none;
	}
	.memory-page .advanced > summary {
		display: flex;
		align-items: center;
		gap: 10px;
		min-height: 44px;
		padding: 10px 14px;
		border: 1px solid var(--hairline);
		border-left: 3px solid var(--color-signal);
		background: var(--l1);
		color: var(--ink);
		font: 700 11px/1.3 var(--font-display);
		letter-spacing: 0.14em;
		text-transform: uppercase;
		cursor: pointer;
	}
	.memory-page .advanced > p {
		margin: 14px 0 0;
		font-size: 12.5px;
		line-height: 1.5;
		color: var(--ink-2);
	}
	.memory-page .advanced[open] > summary {
		margin-bottom: 14px;
	}
	@media (max-width: 640px) {
		.graph-view {
			grid-template-columns: minmax(0, 1fr);
			grid-template-areas:
				'expand'
				'controls'
				'layout';
			row-gap: 12px;
		}
	}
</style>
