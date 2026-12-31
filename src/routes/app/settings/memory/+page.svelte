<script lang="ts">
	import type { ConversationTurn, Fact, FactCategory, SessionSummary } from '$lib/types/memory';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { Button, Icon } from '$lib/components/ui';
	import Select from '$lib/components/ui/Select.svelte';
	import Tabs from '$lib/components/ui/Tabs.svelte';
	import SettingsSection from '$lib/components/settings/SettingsSection.svelte';
	import MemoryFactSummary from '$lib/components/memory/MemoryFactSummary.svelte';
	import MemoryGraph from '$lib/components/memory/MemoryGraph.svelte';
	import MemoryGraphModal from '$lib/components/memory/MemoryGraphModal.svelte';
	import ParserTest from '$lib/components/memory/ParserTest.svelte';
	import { Tabs as PrimitiveTabs } from 'bits-ui';
	import { liveQuery } from 'dexie';
	import { db, ensureDatabaseOpen } from '$lib/db';
	import { storageStatus } from '$lib/stores/storage-status.svelte';
	import { memoryApi } from '$lib/engine/memory';
	import { deleteFact } from '$lib/services/storage/memory';
	import { getWorkingMemory } from '$lib/engine/memory-session';
	import { characterStore } from '$lib/stores/character.svelte';
	import { rangeProgress } from '$lib/utils/range-progress';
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
	let sessionTurns = $state<ConversationTurn[]>([]);
	let sessions = $state<SessionSummary[]>([]);
	let sessionTotal = $state(0);
	let sessionPage = $state(0);
	let sessionLoading = $state(true);
	let sessionError = $state('');
	let sessionRetry = $state(0);
	const charState = $derived(characterStore.state);
	const stateRows = $derived.by(() => {
		const rows: [string, string | number][] = [
			['Name', charState.name],
			['Mode', charState.appMode === 'companion' ? 'Companion' : 'Dating sim'],
			['Mood', `${charState.mood.primary} · ${charState.mood.intensity}%`],
			['Stage', characterStore.stageInfo.name],
			['Energy', charState.energy],
			['Conversations', charState.totalInteractions]
		];
		if (charState.appMode !== 'companion') rows.push(['Affection', charState.affection], ['Trust', charState.trust], ['Intimacy', charState.intimacy], ['Comfort', charState.comfort], ['Respect', charState.respect]);
		return rows;
	});
	let expanded = $state(false);
	let selectedId = $state<number | null>(null);
	let categories = $state<FactCategory[]>(['user', 'relationship', 'shared_experience']);
	let factCount = $state<number | null>(null);
	let factCountError = $state('');
	const categoryOptions: { value: FactCategory; label: string }[] = [
		{ value: 'user', label: 'About you' },
		{ value: 'relationship', label: 'Relationship' },
		{ value: 'shared_experience', label: 'Shared experience' }
	];
	const PAGE_SIZE = 25;
	let factQuery = $state('');
	let factCategory = $state('all');
	let factPage = $state(0);
	let facts = $state<Fact[]>([]);
	let factTotal = $state(0);
	let factLoading = $state(true);
	let factError = $state('');
	let factRetry = $state(0);
	let confirmId = $state<number>();
	let notice = $state('');
	let actionError = $state('');

	$effect(() => {
		void factRetry;
		let cancelled = false;
		let subscription: { unsubscribe: () => void } | undefined;
		void (async () => {
			try {
				await ensureDatabaseOpen();
			} catch (error) {
				if (!cancelled) {
					factCount = null;
					factCountError = 'Count unavailable';
					storageStatus.reportStorageFailure(error, 'load');
				}
				return;
			}
			if (cancelled) return;
			subscription = liveQuery(() => db.facts.count()).subscribe({
				next: (count) => {
					factCount = count;
					factCountError = '';
				},
				error: (error) => {
					factCount = null;
					factCountError = 'Count unavailable';
					storageStatus.reportStorageFailure(error, 'load');
				}
			});
		})();
		return () => {
			cancelled = true;
			subscription?.unsubscribe();
		};
	});
	$effect(() => {
		void tab;
		void factId;
		void factQuery;
		void factCategory;
		factPage = 0;
		confirmId = undefined;
	});
	$effect(() => {
		if (tab !== 'facts') return;
		const selectedId = factId, search = factQuery.trim().toLocaleLowerCase(), filter = factCategory, offset = factPage * PAGE_SIZE;
		void factRetry;
		factLoading = true;
		factError = '';
		let cancelled = false;
		let subscription: { unsubscribe: () => void } | undefined;
		void (async () => {
			try {
				await ensureDatabaseOpen();
			} catch (error) {
				if (!cancelled) {
					factError = 'Could not load memories from this device.';
					factLoading = false;
					storageStatus.reportStorageFailure(error, 'load');
				}
				return;
			}
			if (cancelled) return;
			subscription = liveQuery(async () => {
				const collection = db.facts.orderBy('createdAt').reverse().filter(
					(fact) =>
						(selectedId === undefined || fact.id === selectedId) &&
						(filter === 'all' || fact.category === filter) &&
						fact.content.toLocaleLowerCase().includes(search)
				);
				return {
					facts: await collection.clone().offset(offset).limit(PAGE_SIZE).toArray(),
					total: await collection.count()
				};
			}).subscribe({
				next: ({ facts: rows, total }) => {
					facts = rows;
					factTotal = total;
					factLoading = false;
					if (offset >= total && factPage > 0) factPage = Math.max(0, Math.ceil(total / PAGE_SIZE) - 1);
				},
				error: (error) => {
					factError = 'Could not load memories from this device.';
					factLoading = false;
					storageStatus.reportStorageFailure(error, 'load');
				}
			});
		})();
		return () => {
			cancelled = true;
			subscription?.unsubscribe();
		};
	});
	$effect(() => {
		void tab;
		void sessionView;
		sessionPage = 0;
	});
	$effect(() => {
		if (tab !== 'sessions') return;
		const saved = sessionView === 'sessions', offset = sessionPage * PAGE_SIZE;
		void sessionRetry;
		sessionLoading = true;
		sessionError = '';
		let cancelled = false;
		let subscription: { unsubscribe: () => void } | undefined;
		void (async () => {
			try {
				await ensureDatabaseOpen();
			} catch (error) {
				if (!cancelled) {
					sessionError = 'Could not load memories from this device.';
					sessionLoading = false;
					storageStatus.reportStorageFailure(error, 'load');
				}
				return;
			}
			if (cancelled) return;
			subscription = liveQuery(async () => {
				if (saved) {
					const collection = db.sessions.orderBy('startedAt').reverse();
					return {
						sessions: await collection.clone().offset(offset).limit(PAGE_SIZE).toArray(),
						total: await collection.count()
					};
				}
				const activeId =
					getWorkingMemory().currentSessionId ??
					(await db.sessions.orderBy('startedAt').reverse().first())?.id;
				if (activeId === undefined) return { turns: [], total: 0 };
				const collection = db.conversationTurns.where('sessionId').equals(activeId);
				return {
					turns: await collection.clone().offset(offset).limit(PAGE_SIZE).toArray(),
					total: await collection.count()
				};
			}).subscribe({
				next: (data) => {
					sessionTurns = 'turns' in data ? (data.turns ?? []) : [];
					sessions = 'sessions' in data ? (data.sessions ?? []) : [];
					sessionTotal = data.total;
					sessionLoading = false;
					if (offset >= data.total && sessionPage > 0) sessionPage = Math.max(0, Math.ceil(data.total / PAGE_SIZE) - 1);
				},
				error: (error) => {
					sessionError = 'Could not load memories from this device.';
					sessionLoading = false;
					storageStatus.reportStorageFailure(error, 'load');
				}
			});
		})();
		return () => {
			cancelled = true;
			subscription?.unsubscribe();
		};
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
	async function addMemory(event: SubmitEvent) {
		event.preventDefault();
		const text = memoryDraft.trim();
		if (!text || memoryBusy || text.length > 2000) return;
		memoryBusy = true;
		notice = '';
		actionError = '';
		try {
			await memoryApi.createFact({ content: text, category: memoryCategory, importance: memoryImportance, confidence: 1, source: 'manual' });
			memoryDraft = '';
			factPage = 0;
			factQuery = '';
			factCategory = 'all';
			notice = 'Memory saved.';
			if (factId !== undefined) navigate('facts');
		} catch {
			actionError = 'Could not save that memory. Your text is still here so you can try again.';
		} finally {
			memoryBusy = false;
		}
	}
	async function removeMemory(id: number) {
		if (memoryBusy) return;
		memoryBusy = true;
		notice = '';
		actionError = '';
		try {
			await deleteFact(id);
			confirmId = undefined;
			notice = 'Memory deleted.';
		} catch {
			actionError = 'Could not delete that memory. Please try again.';
		} finally {
			memoryBusy = false;
		}
	}
	function date(value: Date | undefined) {
		return value ? new Date(value).toLocaleString() : 'Not recorded';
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
				<div class="memory-inspector facts-view">
					{#if factId !== undefined}<div class="btn-row selection-notice">
							<span class="tagchip sig">Selected from the graph</span><Button variant="secondary" size="sm" onclick={() => navigate('facts')}>Show all facts</Button>
						</div>{/if}
					<SettingsSection title="Remembered facts">
						{#snippet actions()}{#if factCountError}<span class="section-meta" role="alert">{factCountError}</span>{:else}<span class="section-meta">{factCount ?? 0} SAVED</span>{/if}{/snippet}
						<p class="field-hint">Stored on this device. Adding or deleting a fact affects future conversations.</p>
						<div class="filters facts-filters">
							<label>Search memories<input class="settings-field" type="search" bind:value={factQuery} placeholder="Find a memory" /></label>
							<label>Category<Select label="Category" bind:value={factCategory} options={[{ value: 'all', label: 'All categories' }, ...categoryOptions]} /></label>
						</div>
						{#if notice}<p class="field-hint mem-notice" role="status">{notice}</p>{/if}
						{#if actionError}<p class="field-hint error-text" role="alert">{actionError}</p>{/if}
						{#if !factLoading && !factError && facts.length === 0}<div class="empty">
								{#if factQuery || factCategory !== 'all'}<b>No memories match these filters.</b>Try another search or category.
								{:else if factId !== undefined}<b>This memory is no longer saved.</b>Choose Show all facts to see your other memories.
								{:else}<b>No facts saved yet</b>Add one below or let them grow through conversation.
								{/if}
							</div>{/if}
						<ul class="records fact-list">
							{#each facts as fact (fact.id)}
								<li class="fact-item">
									<MemoryFactSummary {fact} />
									<div class="fi-foot">
										<time>{date(fact.createdAt)}</time>
										{#if confirmId === fact.id}
											<div class="fi-confirm" role="group" aria-label="Confirm memory deletion">
												<span>Delete this memory?</span><Button size="sm" variant="secondary" disabled={memoryBusy} onclick={() => (confirmId = undefined)}>Cancel</Button><Button size="sm" variant="danger" disabled={memoryBusy} onclick={() => removeMemory(fact.id!)}>Delete memory</Button>
											</div>
										{:else}<button class="react-ghost" type="button" disabled={memoryBusy} onclick={() => (confirmId = fact.id)}><Icon name="trash" size={13} /><span>Delete</span></button>{/if}
									</div>
								</li>
							{/each}
						</ul>
						{#if factError}<div role="alert" class="error">{factError}<Button size="sm" variant="secondary" onclick={() => { storageStatus.clearStorageFailure(); factRetry++; }}>Retry</Button></div>
						{:else if factLoading}<p role="status">Loading memories...</p>
						{:else}<nav class="pagination mem-pager" aria-label="Memory pages">
								<span>{factTotal} {factTotal === 1 ? 'fact' : 'facts'} · Page {factPage + 1} of {Math.max(1, Math.ceil(factTotal / PAGE_SIZE))}</span>
								<div class="mp-actions"><Button variant="secondary" size="sm" disabled={factPage === 0} onclick={() => factPage--}>Previous</Button><Button variant="secondary" size="sm" disabled={(factPage + 1) * PAGE_SIZE >= factTotal} onclick={() => factPage++}>Next</Button></div>
							</nav>{/if}
					</SettingsSection>
					<SettingsSection title="Add a memory">
						<p class="field-hint">Save something you want your companion to know.</p>
						<form onsubmit={addMemory}>
							<label>Memory<textarea class="settings-field" bind:value={memoryDraft} required maxlength={2000} rows={3} placeholder="For example, I prefer tea to coffee." disabled={memoryBusy}></textarea></label>
							<div class="filters">
								<label>Memory category<Select label="Memory category" bind:value={memoryCategory} disabled={memoryBusy} options={categoryOptions} /></label>
								<label class="fact-importance">Importance <span class="slider-val">{memoryImportance}</span><input class="sq-range" type="range" use:rangeProgress={memoryImportance} min={0} max={100} step={5} bind:value={memoryImportance} disabled={memoryBusy} aria-label="Importance" /></label>
							</div>
							<div class="btn-row"><Button type="submit" disabled={memoryBusy || !memoryDraft.trim()}><Icon name={memoryBusy ? 'loader' : 'plus'} size={13} />{memoryBusy ? 'Saving...' : 'Add memory'}</Button></div>
						</form>
					</SettingsSection>
				</div>
			{:else if view === 'sessions'}
				<div class="sessions-view">
					<div class="inner-tabs">
						<Tabs bind:value={sessionView} items={[{ value: 'session', label: 'Current' }, { value: 'sessions', label: 'Saved' }]} label="Session views">
							{#snippet children(sessionTab)}
								<SettingsSection title={sessionTab === 'session' ? 'Current session' : 'Saved sessions'}>
									{#snippet actions()}<span class="section-meta">{sessionTotal} {sessionTab === 'session' ? (sessionTotal === 1 ? 'TURN' : 'TURNS') : 'RECORDED'}</span>{/snippet}
									<p class="field-hint">{sessionTab === 'session' ? 'Saved turns from this run, or the latest saved session after a reload.' : 'Conversation summaries already recorded by the memory engine.'}</p>
									{#if sessionError}<div role="alert" class="error">{sessionError}<Button size="sm" variant="secondary" onclick={() => { storageStatus.clearStorageFailure(); sessionRetry++; }}>Retry</Button></div>
									{:else if sessionLoading}<p role="status">Loading memories...</p>
									{:else if sessionTab === 'session'}
										{#if !sessionTurns.length}<div class="empty"><b>No saved turns in the current session</b>Send a message and the turn will be recorded here.</div>
										{:else}<ul class="turn-list">{#each sessionTurns as turn (turn.id)}<li class="turn-item"><p class="tn-meta">{turn.role === 'user' ? 'You' : characterStore.name} · {date(turn.createdAt)}</p><p class="tn-content">{turn.content}</p></li>{/each}</ul>{/if}
									{:else if !sessions.length}<div class="empty"><b>No sessions saved yet.</b></div>
									{:else}<ul class="session-list">{#each sessions as item (item.id)}<li class="session-item"><h4>{date(item.startedAt)}</h4><p class="sm-summary">{item.summary || 'No summary recorded yet.'}</p><p class="sm-meta">{item.messageCount} messages · {item.endedAt ? `Last turn ${date(item.endedAt)}` : 'No turns recorded'}</p>{#if item.keyTopics.length}<div class="sm-topics">{#each item.keyTopics as topic}<span class="tagchip">{topic}</span>{/each}</div>{/if}{#if item.emotionalArc}<p class="sm-arc">{item.emotionalArc}</p>{/if}</li>{/each}</ul>{/if}
									{#if !sessionError && !sessionLoading}<nav class="mem-pager" aria-label="Memory pages"><span>{sessionTotal} {sessionTab === 'session' ? (sessionTotal === 1 ? 'turn' : 'turns') : (sessionTotal === 1 ? 'session' : 'sessions')} · Page {sessionPage + 1} of {Math.max(1, Math.ceil(sessionTotal / PAGE_SIZE))}</span><div class="mp-actions"><Button variant="secondary" size="sm" disabled={sessionPage === 0} onclick={() => sessionPage--}>Previous</Button><Button variant="secondary" size="sm" disabled={(sessionPage + 1) * PAGE_SIZE >= sessionTotal} onclick={() => sessionPage++}>Next</Button></div></nav>{/if}
								</SettingsSection>
							{/snippet}
						</Tabs>
					</div>
				</div>
			{:else}
				<div class="settings-view">
					<SettingsSection title="Memory storage">
						<p class="field-hint">Memories are saved on this device and used in future conversations.</p>
						<p class="storage-copy">Use <b>Facts</b> to add or remove a memory. Back up or restore your saved data from Data settings.</p>
						<div class="btn-row"><Button variant="secondary" href={localPath('app', '/settings/data')}>Data settings<Icon name="arrow-right" size={16} /></Button></div>
					</SettingsSection>
					<div class="advanced-card">
						<details class="advanced">
							<summary>Advanced</summary>
							<p class="field-hint">Inspect character state or test how a response is parsed. These tools do not change your saved state.</p>
							<div class="inner-tabs advanced-tabs">
								<Tabs bind:value={advancedView} items={[{ value: 'state', label: 'State' }, { value: 'test', label: 'Parser test' }]} label="Advanced memory tools">
									{#snippet children(tool)}
										<div class="adv-panel">
											<div class="section-header-outside">
												<div class="section-title-group"><span class="section-index">01</span><h3 class="section-label">{tool === 'state' ? 'Character state' : 'Response parser'}</h3></div>
												{#if tool === 'state'}<span class="section-meta">READ ONLY</span>{/if}
											</div>
											<p class="field-hint">{tool === 'state' ? "A read-only view of your companion's current state." : 'Inspect the tags and state changes a sample response would produce.'}</p>
											{#if tool === 'state'}<dl class="kv">{#each stateRows as [label, value] (label)}<dt>{label}</dt><dd>{value}</dd>{/each}</dl>
											{:else}<ParserTest />{/if}
										</div>
									{/snippet}
								</Tabs>
							</div>
						</details>
					</div>
				</div>
			{/if}
		{/snippet}
	<div class="memory-tabs">
		<PrimitiveTabs.Root bind:value={() => tab, navigate}>
			<PrimitiveTabs.List aria-label="Memory views" class="ui-tabs-list memory-tabs-list">
				{#each tabs as item (item.value)}
					<PrimitiveTabs.Trigger value={item.value} class="ui-tab memory-tab">{item.label}{#if item.value === 'facts' && factCountError}<span class="count" title={factCountError} aria-hidden="true">!</span>{:else if item.value === 'facts' && factCount !== null}<span class="count" aria-hidden="true">{factCount}</span>{/if}</PrimitiveTabs.Trigger>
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
	.memory-page .memory-tabs :global(.memory-tabs-list), .memory-page :global(.inner-tabs .ui-tabs-list) {
		display: flex; gap: 4px; margin: 4px 0 26px; padding: 0; flex-wrap: wrap;
		border: 0; border-bottom: 1px solid var(--hairline); border-radius: 0; background: transparent; overflow: visible;
	}
	.memory-page .memory-tabs :global(.memory-tab), .memory-page :global(.inner-tabs .ui-tab) {
		flex: none; display: inline-flex; align-items: center; gap: 7px; margin-bottom: -1px; padding: 10px 16px;
		border: 0; border-bottom: 2px solid transparent; border-radius: 0; background: transparent;
		color: var(--ink-3); font: 500 13px/1.45 var(--font-ui); transition: none;
	}
	.memory-page .memory-tabs :global(.memory-tab:hover:not([data-state='active'])), .memory-page :global(.inner-tabs .ui-tab:hover:not([data-state='active'])) { color: var(--ink); background: var(--l1); }
	.memory-page .memory-tabs :global(.memory-tab[data-state='active']), .memory-page :global(.inner-tabs .ui-tab[data-state='active']) {
		color: var(--ink); background: transparent; font-weight: 700; border-bottom-color: var(--signal); box-shadow: none;
	}
	.memory-page .memory-tabs :global(.memory-tab:focus-visible), .memory-page :global(.inner-tabs .ui-tab:focus-visible) { outline: 3px solid var(--color-focus); outline-offset: 3px; }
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
	.storage-copy b { color: var(--ink); }
	.turn-list, .session-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
	.turn-item, .session-item { padding: 10px 12px; border: 1px solid var(--in-edge); background: var(--l3); min-width: 0; }
	.session-list { gap: 12px; }
	.session-item { display: flex; flex-direction: column; gap: 6px; padding: 12px 13px; }
	.tn-meta, .sm-meta { margin: 0; color: var(--ink-3); font: 400 10px/1.45 var(--font-display); letter-spacing: 0.06em; }
	.tn-meta { margin-bottom: 5px; }
	.tn-content, .sm-summary { margin: 0; color: var(--ink); font-size: 13px; line-height: 1.5; overflow-wrap: anywhere; }
	.sm-summary { color: var(--ink-2); line-height: 1.55; }
	.session-item h4 { margin: 0; color: var(--ink); font-size: 13px; font-weight: 600; line-height: 1.35; }
	.sm-topics { display: flex; flex-wrap: wrap; gap: 6px; }
	.sm-arc { margin: 0; color: var(--ink-2); font-size: 12px; line-height: 1.45; font-style: italic; }
	.btn-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 10px;
		padding: 0 3px 3px 0;
	}
	.facts-view { display: flex; flex-direction: column; position: relative; min-width: 0; }
	.facts-view :global(.settings-group) { display: flex; flex-direction: column; gap: 16px; }
	.facts-view :global(.section-meta), .sessions-view :global(.section-meta), .settings-view :global(.section-meta) { color: var(--ink-3); font: 700 9.5px/1.3 var(--font-display); letter-spacing: 0.14em; text-transform: uppercase; white-space: nowrap; }
	.facts-view .field-hint, .sessions-view .field-hint, .settings-view .field-hint { margin: 0; color: var(--ink-3); font: 400 12px/1.45 var(--font-ui); }
	.facts-view .field-hint.error-text { color: var(--color-error-text); }
	.selection-notice { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 0 3px 3px 0; margin-bottom: 14px; }
	.tagchip { display: inline-block; padding: 3px 7px; border: 1px solid var(--in-edge); border-radius: 0; background: var(--l3); color: var(--ink-2); font: 400 9.5px/1.2 var(--font-display); letter-spacing: 0.1em; text-transform: uppercase; white-space: nowrap; }
	.tagchip.sig { border-color: var(--color-signal); color: var(--color-signal-text); }
	.facts-view .filters { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; align-items: start; min-width: 0; }
	.facts-view .filters > label, .facts-view form > label { display: flex; flex-direction: column; gap: 7px; min-width: 0; margin: 0; color: var(--ink-3); font: 700 10px/1.3 var(--font-display); letter-spacing: 0.14em; text-transform: uppercase; }
	.facts-view .facts-filters { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 14px; }
	.facts-view .facts-filters > label { flex: 1 1 180px; min-width: 180px; }
	.facts-view .facts-filters > label:nth-child(2) { flex: 0 0 auto; min-width: 180px; }
	.facts-view form { display: flex; flex-direction: column; gap: 16px; min-width: 0; width: 100%; }
	.facts-view .filters > label.fact-importance { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 7px; }
	.fact-importance .slider-val { justify-self: end; min-width: 42px; padding: 2px 9px; border: 1px solid var(--in-edge); border-radius: 0; background: var(--l3); color: var(--ink); font: 700 11.5px/1.5 var(--font-display); letter-spacing: 0; text-align: right; }
	.fact-importance .sq-range { grid-column: 1 / -1; }
	.facts-view :global(.settings-field), .facts-view :global(.ui-select-trigger) { height: 36px; min-height: 36px; padding: 0 11px; font: 400 13px/1.5 var(--font-ui); }
	.facts-view :global(textarea.settings-field) { height: auto; min-height: 110px; padding: 10px 11px; }
	.facts-view .records { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
	.facts-view .records li { display: flex; flex-direction: column; gap: 9px; padding: 11px 12px; border: 1px solid var(--in-edge); border-radius: 0; background: var(--l3); min-width: 0; }
	.facts-view .fact-item :global(.memory-fact-summary) { gap: 9px; }
	.facts-view .fi-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
	.facts-view .fi-foot time { color: var(--ink-3); font: 400 10px/1.45 var(--font-display); }
	.facts-view .fi-confirm { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 7px 9px; border: 1px solid var(--danger); border-radius: 0; background: var(--error-surface); color: var(--error-text); font-size: 12px; }
	.facts-view .react-ghost { display: inline-flex; align-items: center; gap: 5px; padding: 4px 2px; border: 0; border-radius: 0; background: transparent; color: var(--ink-3); font: 400 10px/1.3 var(--font-display); letter-spacing: 0.08em; text-transform: uppercase; cursor: pointer; }
	.facts-view .react-ghost:hover:not(:disabled) { color: var(--color-error-text); }
	.facts-view .react-ghost:disabled { opacity: 0.64; cursor: not-allowed; }
	.facts-view .empty, .sessions-view .empty { padding: 22px 16px; border: 1px dashed var(--in-edge); border-radius: 0; color: var(--ink-3); font: 400 12.5px/1.5 var(--font-ui); text-align: center; }
	.facts-view .empty b, .sessions-view .empty b { display: block; margin-bottom: 3px; color: var(--ink); font-size: 13px; font-weight: 600; }
	.facts-view .error { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; margin: 0; padding: 10px 14px; border: 1px solid var(--hairline); border-left: 3px solid var(--danger); border-radius: 0; background: var(--color-error-bg); color: var(--color-error-text); font: 600 12px/1.45 var(--font-ui); }
	.facts-view .pagination, .sessions-view .mem-pager { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; padding-top: 10px; border-top: 1px solid var(--hairline); color: var(--ink-3); font-size: 12px; }
	.facts-view .mp-actions, .sessions-view .mp-actions { display: flex; gap: 8px; }
	.facts-view :global(.btn), .sessions-view :global(.btn), .settings-view :global(.btn) { font-size: 12.5px; }
	.facts-view :global(.btn-sm), .sessions-view :global(.btn-sm), .settings-view :global(.btn-sm) { height: 30px; min-height: 30px; padding: 0 10px; font-size: 11.5px; }
	.facts-view .btn-row :global(.btn-primary) { height: 36px; min-height: 36px; padding: 0 14px; font-size: 12.5px; font-weight: 700; }
	:global(html:has(.app, .overlay-app) .settings-layout .z-settings-detail.memory-page :is(.facts-view, .sessions-view, .settings-view) .btn-secondary) { background: var(--l3); color: var(--ink); font-weight: 600; }
	:global(html:has(.app, .overlay-app) .settings-layout .z-settings-detail.memory-page :is(.facts-view, .sessions-view, .settings-view) .btn-secondary:hover:not(:disabled)) { background: var(--l4); }
	.facts-view .sq-range { width: 100%; height: 20px; margin: 0; appearance: none; -webkit-appearance: none; background: transparent; cursor: pointer; outline: none; }
	.facts-view .sq-range::-webkit-slider-runnable-track { height: 4px; border-radius: 0; box-shadow: none; background: linear-gradient(to right, var(--signal) var(--settings-slider-progress), var(--l4) var(--settings-slider-progress)); }
	.facts-view .sq-range::-moz-range-track { height: 4px; border-radius: 0; background: var(--l4); }
	.facts-view .sq-range::-moz-range-progress { height: 4px; background: var(--signal); }
	.facts-view .sq-range::-webkit-slider-thumb, .facts-view .sq-range:hover::-webkit-slider-thumb, .facts-view .sq-range:active::-webkit-slider-thumb { appearance: none; -webkit-appearance: none; width: 12px; height: 20px; margin-top: -8px; border: 1px solid var(--thumb-edge); border-radius: 0; background: var(--signal); box-shadow: 2px 2px 0 var(--thumb-sh); transform: none; transition: none; }
	.facts-view .sq-range::-moz-range-thumb, .facts-view .sq-range:hover::-moz-range-thumb, .facts-view .sq-range:active::-moz-range-thumb { width: 11px; height: 19px; border: 1px solid var(--thumb-edge); border-radius: 0; background: var(--signal); box-shadow: 2px 2px 0 var(--thumb-sh); transform: none; transition: none; }
	.facts-view .sq-range:focus-visible { outline: none; }
	.facts-view .sq-range:focus-visible::-webkit-slider-thumb, .facts-view .sq-range:focus-visible::-moz-range-thumb { outline: 2px solid var(--color-focus); outline-offset: 2px; }
	@media (max-width: 640px) { .facts-view .filters { grid-template-columns: minmax(0, 1fr); } }
	.advanced-card { min-width: 0; margin: 0 5px 5px 0; padding: 18px; border: 1px solid var(--edge); border-radius: 0; background: var(--l2); box-shadow: var(--sh-card); }
	.memory-page .advanced { display: block; margin: 0; padding: 0; border: 0; border-radius: 0; background: transparent; box-shadow: none; }
	.memory-page .advanced > summary { display: flex; align-items: center; gap: 8px; list-style: none; cursor: pointer; color: var(--ink); font: 700 11px/1.3 var(--font-display); letter-spacing: 0.14em; text-transform: uppercase; }
	.memory-page .advanced > summary::-webkit-details-marker { display: none; }
	.memory-page .advanced > summary::before { content: '+'; display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; flex: none; border: 1px solid var(--in-edge); background: var(--l3); color: var(--ink-2); font-size: 12px; }
	.memory-page .advanced[open] > summary::before { content: '−'; }
	.settings-view .advanced > .field-hint { margin: 8px 0 0; }
	.advanced-tabs { margin-top: 14px; }
	.section-header-outside { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; min-height: 28px; margin-bottom: 12px; padding-right: 5px; }
	.section-title-group { display: flex; align-items: baseline; gap: 9px; min-width: 0; }
	.section-index { flex: none; color: var(--color-signal-text); font: 700 11px/1.3 var(--font-display); letter-spacing: 0.08em; }
	.section-label { margin: 0; color: var(--ink); font: 700 12px/1.3 var(--font-display); letter-spacing: 0.14em; text-transform: uppercase; }
	.settings-view .adv-panel > .field-hint { margin: 0 0 12px; }
	.settings-view .kv { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 9px 18px; margin: 0; font-size: 13px; }
	.settings-view .kv dt { padding-top: 2px; color: var(--ink-3); font: 700 10px/1.4 var(--font-display); letter-spacing: 0.14em; text-transform: uppercase; }
	.settings-view .kv dd { margin: 0; min-width: 0; color: var(--ink); overflow-wrap: anywhere; }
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
