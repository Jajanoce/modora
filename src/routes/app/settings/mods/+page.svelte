<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { createModHostClient, type ModHostResult } from '$lib/services/mod-host/client';
	import { mapModHostError, modHostErrorMessageKey } from '$lib/services/mod-host/errors';
	import ConfirmPurge from '$lib/components/mod-host/ConfirmPurge.svelte';
	import ConfirmDialog from '$lib/components/ui/ConfirmDialog.svelte';
	import ImportDialog from '$lib/components/mod-host/ImportDialog.svelte';
	import ModSettingsForm from '$lib/components/mod-host/ModSettingsForm.svelte';
	import ProcessControls from '$lib/components/mod-host/ProcessControls.svelte';
	import ScreenPanel from '$lib/components/mod-host/ScreenPanel.svelte';
	import ZQuarter from '$lib/components/visual-identity/ZQuarter.svelte';
	import Switch from '$lib/components/ui/Switch.svelte';
	import { subscribeModHostProcess } from '$lib/services/mod-host/process-events';
	import { isProcessView, mergeProcessView } from '$lib/services/mod-host/process';
	import type { ImportCandidate, ModHostSnapshot, ModView, ProcessView } from '$lib/services/mod-host/types';
	import { isTauri } from '$lib/services/platform/platform';
	import { WAKE_BARGE_IN_MOD_ID } from '$lib/services/platform/wake-barge-in';
	import { modsDeveloperMode } from '$lib/stores/mods-developer-mode.svelte';
	import { wakeBargeIn } from '$lib/stores/wake-barge-in.svelte';
	import * as m from '$lib/paraglide/messages';

	const client = createModHostClient();
	let mainWindow = $state(false);
	let snapshot = $state.raw<ModHostSnapshot | null>(null);
	let error = $state('');
	let busy = $state(false);
	let showImport = $state(false);
	let pendingUninstall = $state<{ id: string; revision: number; version: string } | null>(null);
	const installed = (id: string) => snapshot?.mods.some((mod) => mod.id === id) ?? false;
	let generation = 0;
	let epoch = 0;
	let processes = $state.raw<Record<string, ProcessView>>({});
	let pendingProcess = $state.raw<Record<string, boolean>>({});
	let processErrors = $state.raw<Record<string, string>>({});
	let subscriptionSettled = $state(false);
	let requestSeq = 0;
	let installationSeq = 0;
	let catchUpSeq = 0;
	// Non-reactive identity bookkeeping: an installation token per installed id and the in-flight
	// process action per mod. A token persists while its id stays installed and is dropped when it
	// leaves the snapshot or `allowed` becomes false; an active request is cleared when it completes.
	const installations: Record<string, number> = {};
	const activeRequest: Record<string, number> = {};
	const hasProcessMod = $derived(!!snapshot?.mods.some((mod) => mod.kind === 'process'));
	const allowed = $derived(mainWindow && modsDeveloperMode.enabled);

	onMount(() => {
		let mounted = true;
		const stopWakeBargeIn = wakeBargeIn.listen();
		if (isTauri()) {
			void import('@tauri-apps/api/window').then(({ getCurrentWindow }) => {
				if (mounted) mainWindow = getCurrentWindow().label === 'main';
			}).catch(() => { /* Keep IPC disabled when window identity is unavailable. */ });
		}
		return () => { mounted = false; generation++; stopWakeBargeIn(); };
	});

	async function run<T>(operation: (current: () => boolean) => Promise<ModHostResult<T>>, apply: (value: T) => void) {
		if (!allowed || busy) return;
		const ticket = ++generation;
		const current = () => ticket === generation && allowed;
		busy = true;
		error = '';
		try {
			const result = await operation(current);
			if (!current()) return;
			if (result.status === 'ok') apply(result.value);
			else if (result.status === 'error') {
				error = m[modHostErrorMessageKey(result.code)]();
				if (result.code === 'E_SAFE_MODE') {
					// The host can report an ambiguous committed result; re-read instead of retrying.
					const refreshed = await client.list();
					if (current() && refreshed.status === 'ok') snapshot = refreshed.value;
				}
			} else error = 'The Mod Host is unavailable.';
		} finally {
			if (ticket === generation) busy = false;
		}
	}

	function runSnapshot(operation: () => Promise<ModHostResult<ModHostSnapshot>>) {
		return run(operation, (value) => { snapshot = value; });
	}

	$effect(() => {
		if (allowed) untrack(() => { void runSnapshot(client.list); });
		else {
			generation++;
			snapshot = null;
			busy = false;
			error = '';
			showImport = false;
		}
	});

	$effect(() => {
		if (!snapshot) return;
		const mods = snapshot.mods;
		untrack(() => {
			const ids = new Set(mods.map((mod) => mod.id));
			function keep<T>(record: Record<string, T>) {
				return Object.fromEntries(Object.entries(record).filter(([id]) => ids.has(id)));
			}
			for (const id of Object.keys(installations)) if (!ids.has(id)) delete installations[id];
			for (const id of Object.keys(activeRequest)) if (!ids.has(id)) delete activeRequest[id];
			for (const mod of mods) installations[mod.id] ??= ++installationSeq;
			let next = keep(processes);
			for (const mod of mods) if (mod.kind === 'process' && isProcessView(mod.process)) next = mergeProcessView(next, mod.id, mod.process);
			processes = next;
			pendingProcess = keep(pendingProcess);
			processErrors = keep(processErrors);
		});
	});

	/** Merges only views for a process mod that is still installed in the current snapshot. */
	function ingestProcess(id: string, view: ProcessView) {
		if (!snapshot?.mods.some((mod) => mod.id === id && mod.kind === 'process')) return;
		processes = mergeProcessView(processes, id, view);
	}

	$effect(() => {
		if (!allowed) {
			epoch++;
			processes = {};
			pendingProcess = {};
			processErrors = {};
			for (const id of Object.keys(installations)) delete installations[id];
			for (const id of Object.keys(activeRequest)) delete activeRequest[id];
			return;
		}
		let stopped = false;
		let stop: (() => void) | undefined;
		const onFocus = () => { if (hasProcessMod) void syncProcesses(); };
		window.addEventListener('focus', onFocus);
		void subscribeModHostProcess((id, view) => { if (!stopped) ingestProcess(id, view); })
			.then((unlisten) => { if (stopped) unlisten(); else { stop = unlisten; subscriptionSettled = true; } })
			.catch(() => { if (!stopped) subscriptionSettled = true; /* Events stay best-effort; the catch-up read recovers drift. */ });
		return () => {
			stopped = true;
			subscriptionSettled = false;
			epoch++;
			window.removeEventListener('focus', onFocus);
			stop?.();
		};
	});

	$effect(() => {
		// A change between the snapshot and the subscription emits no event. Read the status even when
		// subscribing failed, and retry so a transient host error cannot hide the drift.
		if (subscriptionSettled && hasProcessMod) {
			const ticket = ++catchUpSeq;
			untrack(() => { void catchUp(ticket); });
		}
	});

	const CATCH_UP_BACKOFF_MS = [250, 750];

	function wait(ms: number) {
		return new Promise((resolve) => setTimeout(resolve, ms));
	}

	async function catchUp(ticket: number) {
		const session = epoch;
		for (let attempt = 0; attempt <= CATCH_UP_BACKOFF_MS.length; attempt++) {
			if (attempt > 0) await wait(CATCH_UP_BACKOFF_MS[attempt - 1] ?? 0);
			if (ticket !== catchUpSeq || session !== epoch || !allowed) return;
			if (await syncProcesses()) return;
			if (ticket !== catchUpSeq || session !== epoch || !allowed) return;
		}
	}

	async function syncProcesses() {
		const ticket = epoch;
		const tokens = { ...installations };
		const result = await client.processStatus();
		if (ticket !== epoch || !allowed || result.status !== 'ok' || !Array.isArray(result.value?.processes)) return false;
		for (const entry of result.value.processes) {
			// The read may predate a reinstall, so its result belongs only to the installations it saw.
			if (typeof entry?.id === 'string' && installations[entry.id] === tokens[entry.id] && isProcessView(entry)) ingestProcess(entry.id, entry);
		}
		return true;
	}

	async function refresh() {
		await runSnapshot(client.list);
		if (snapshot?.mods.some((mod) => mod.kind === 'process')) await syncProcesses();
	}

	async function processAction(id: string, command: (id: string) => Promise<ModHostResult<ProcessView>>) {
		if (!allowed || pendingProcess[id]) return;
		const ticket = epoch;
		const installation = installations[id];
		const request = ++requestSeq;
		activeRequest[id] = request;
		pendingProcess = { ...pendingProcess, [id]: true };
		processErrors = { ...processErrors, [id]: '' };
		try {
			const result = await command(id);
			// A reinstall owns a new token, so this result belongs to an installation that is gone.
			if (ticket !== epoch || !allowed || installations[id] !== installation) return;
			if (result.status === 'ok' && isProcessView(result.value)) {
				ingestProcess(id, result.value);
				return;
			}
			processErrors = { ...processErrors, [id]: result.status === 'error'
				? m[modHostErrorMessageKey(result.code)]() : 'The Mod Host is unavailable.' };
			if (!(result.status === 'error' && result.code === 'E_UNAUTHORIZED')) await syncProcesses();
		} finally {
			// Only the newest request may clear pending, so a late previous-installation result cannot unlock it.
			if (activeRequest[id] === request) {
				delete activeRequest[id];
				pendingProcess = { ...pendingProcess, [id]: false };
			}
		}
	}

	function toggle(mod: ModView) {
		if (!snapshot) return;
		const revision = snapshot.revision;
		void runSnapshot(() => mod.active ? client.deactivate(mod.id, revision) : client.activate(mod.id, revision));
	}

	function approvePackage(path: string, candidate: ImportCandidate, revision: number, consent: boolean) {
		if (snapshot?.revision !== revision || (candidate.requiresConsent && !consent)) return;
		const update = installed(candidate.id);
		void run(async (current) => {
			const approved = await client.approveImport(path, revision, candidate.digest);
			if (approved.status !== 'ok' || !current()) return approved;
			snapshot = approved.value;
			return update
				? client.update(path, approved.value.revision, candidate.digest, consent)
				: client.install(path, approved.value.revision, candidate.digest);
		}, (value) => { snapshot = value; showImport = false; });
	}

	function purgeData(id: string, revision: number) {
		if (snapshot?.revision !== revision || installed(id)) return;
		void run(async (current) => {
			const result = await client.purge(id, revision, true);
			return result.status === 'ok' && current() ? client.list() : result;
		}, (value) => { snapshot = value; });
	}

	function requestUninstall(mod: ModView, revision: number) { pendingUninstall = { id: mod.id, revision, version: mod.version }; }

	function confirmUninstall() {
		const target = pendingUninstall; pendingUninstall = null;
		if (target) void runSnapshot(() => client.uninstall(target.id, target.revision));
	}
</script>

{#snippet importButton()}
	<button type="button" class="z-btn z-btn--small z-btn--signal" disabled={busy || !snapshot} onclick={() => { showImport = true; }}>
		Import package
	</button>
{/snippet}

<div class="page mods-page">
	<header class="page-header mods-header">
		<div class="mods-heading">
			<h2>Mods</h2>
			<p>Manage local mod packages and inspect their provenance.</p>
		</div>
		{#if modsDeveloperMode.enabled && mainWindow}
			<div class="header-actions">
				<button type="button" class="z-btn z-btn--small" disabled={busy} onclick={refresh}>Refresh</button>
			</div>
		{/if}
	</header>
	{#if !modsDeveloperMode.enabled}
		<p class="page-note">Enable Mods administration in Developer settings.</p>
	{:else if !mainWindow}
		<p class="page-note">Mods administration is available only in the main desktop window.</p>
	{:else}
		{#if error}<p role="alert">{error}</p>{/if}
		{#if snapshot?.mods.length === 0}<p class="empty-state">No installed mods.</p>{/if}
		{#each snapshot?.mods ?? [] as mod (mod.id)}
			<section class="mod-group" aria-label={mod.id}>
				<div class="z-card mod-card">
					<ZQuarter corner="tr" hot={mod.active && !mod.disabled} />
					<header class="z-card__heading mod-header">
						<div class="mod-heading">
							<h3><span class="z-num" aria-hidden="true"></span> {mod.id}</h3>
							<span class="mod-version">Version {mod.version}</span>
						</div>
					</header>
					<div class="z-card__body mod-card-body">
						{#if mod.disabled}<p class="mod-disabled">{m[modHostErrorMessageKey(mapModHostError(mod.disabled))]()}</p>{/if}
						{#if mod.id === WAKE_BARGE_IN_MOD_ID}
							<div class="setting-row">
								<div class="setting-info">
									<span class="setting-label">{m.wake_barge_in_label()}</span>
									<span class="setting-desc">{m.wake_barge_in_desc()}</span>
								</div>
								<Switch
									label={m.wake_barge_in_label()}
									checked={wakeBargeIn.enabled}
									onchange={wakeBargeIn.setEnabled}
								/>
							</div>
							{#if wakeBargeIn.warning}<p role="alert">{wakeBargeIn.warning === 'remove' ? m.wake_barge_in_off_unsaved() : m.wake_barge_in_enable_unsaved()}</p>{/if}
						{/if}
						{#if mod.kind === 'screens'}
							{#if mod.active}
								<ScreenPanel id={mod.id} />
							{:else}
								<p class="hint">{m.mod_host_screen_inactive()}</p>
							{/if}
						{/if}
						{#if snapshot}
							{@const revision = snapshot.revision}
							<div class="mod-lifecycle">
								<button type="button" class="z-stamp" role="switch" aria-checked={mod.active}
									aria-label={m.mod_host_activation()} disabled={busy || !!mod.disabled} onclick={() => toggle(mod)}>
									<span class="z-stamp__shadow"><span class="z-stamp__frame"><span class="z-stamp__face">
										<span class="z-stamp__dot" aria-hidden="true"></span>
										{mod.disabled ? 'Disabled' : mod.active ? 'Active' : 'Inactive'}
									</span></span></span>
								</button>
								<button type="button" class="z-btn z-btn--small" disabled={busy}
									onclick={() => runSnapshot(() => client.rollback(mod.id, revision))}>Rollback</button>
								<button type="button" class="z-btn z-btn--small mod-uninstall" disabled={busy}
									onclick={() => requestUninstall(mod, revision)}>Uninstall</button>
							</div>
						{/if}
					</div>
				</div>
				<div class="mod-detail-grid">
					{#if mod.kind === 'process'}
						{@const view = processes[mod.id] ?? mod.process}
						{#if view}
							<div class="z-card mod-runtime">
								<ZQuarter corner="bl" />
								<h3 class="z-card__heading"><span class="z-num" aria-hidden="true"></span> {m.mod_host_runtime_heading()}</h3>
								<div class="z-card__body">
									<ProcessControls process={view} active={mod.active} blocked={busy} pending={!!pendingProcess[mod.id]}
										error={processErrors[mod.id] ?? ''}
										start={() => { void processAction(mod.id, client.processStart); }}
										stop={() => { void processAction(mod.id, client.processStop); }}
										pause={() => { void processAction(mod.id, client.processPause); }}
										resume={() => { void processAction(mod.id, client.processResume); }} />
								</div>
							</div>
						{/if}
					{/if}
					<div class="z-card mod-integrity">
						<ZQuarter corner="br" />
						<h3 class="z-card__heading"><span class="z-num" aria-hidden="true"></span> {m.mod_host_settings_integrity_heading()}</h3>
						<div class="z-card__body">
							<div class="mod-provenance">
								<dl class="meta-list">
									<div class="meta-row"><dt>Source</dt><dd>{mod.provenance.source}</dd></div>
									<div class="meta-row"><dt>Imported</dt><dd>{new Date(mod.provenance.importedAt * 1000).toLocaleString()}</dd></div>
									<div class="meta-row"><dt>Approval</dt><dd>{mod.provenance.approval}</dd></div>
								</dl>
								<details class="mod-details">
									<summary>{m.mod_host_integrity_label()}</summary>
									<code>{mod.provenance.digest}</code>
								</details>
							</div>
						{#if snapshot}
								{@const revision = snapshot.revision}
								{#if mod.settingsSchema && Object.keys(mod.settingsSchema).length}
									<ModSettingsForm schema={mod.settingsSchema} values={mod.settings} disabled={busy || !!mod.disabled}
										save={(settings) => { void runSnapshot(() => client.setSettings(mod.id, settings, revision)); }} />
								{/if}
							{/if}
						</div>
					</div>
				</div>
			</section>
		{/each}
		{#if snapshot}
			<section class="z-card mod-packages">
				<ZQuarter corner="tl" radius={48} />
				<h3 class="z-card__heading"><span class="z-num" aria-hidden="true"></span> {m.mod_host_packages_heading()}</h3>
				<div class="z-card__body package-grid" class:can-import={allowed}>
					{#if allowed && showImport}
						<ImportDialog {busy} revision={snapshot.revision} {installed}
							inspect={(path, accept) => { void run(() => client.inspectImport(path), accept); }}
							approve={approvePackage} close={() => { showImport = false; error = ''; }} />
					{:else if allowed}
						<div>{@render importButton()}</div>
					{/if}
					<ConfirmPurge blocked={busy} revision={snapshot.revision} {installed} purge={purgeData} />
				</div>
			</section>
		{/if}
	{/if}
	<ConfirmDialog open={pendingUninstall !== null} kicker="Mods" title="Uninstall mod?" confirmLabel="Uninstall" danger
		text={pendingUninstall ? `Uninstall ${pendingUninstall.id} ${pendingUninstall.version}? The mod is removed from Mod Host; its stored data and models stay until you purge them.` : ''}
		onCancel={() => (pendingUninstall = null)} onConfirm={confirmUninstall} />
</div>

<style>
	.mods-page { counter-reset: mod-card; }
	.mods-page .z-card { counter-increment: mod-card; }
	.z-num::before { content: counter(mod-card, decimal-leading-zero); }
	.mods-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
	.mods-heading { min-width: 0; }
	.header-actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
	.page-note { margin: 0; padding: 0 16px; font-size: 13px; line-height: 1.45; color: var(--text-secondary); }
	.empty-state { margin: 0; padding: 0 16px; font-size: 13px; color: var(--text-secondary); }
	.mod-group, .mod-card-body { display: grid; gap: 18px; }
	.mod-header { padding-inline-end: 76px; margin-bottom: 14px; }
	.mod-heading { min-width: 0; display: grid; gap: 4px; }
	.mod-heading h3 { margin: 0; font: inherit; overflow-wrap: anywhere; }
	.mod-version { color: var(--color-text-muted); text-transform: none; }
	.mod-detail-grid, .package-grid { display: grid; gap: 18px; grid-template-columns: minmax(0, 1fr); }
	.mod-detail-grid:has(.mod-runtime), .package-grid.can-import { grid-template-columns: repeat(2, minmax(0, 1fr)); }
	.mod-detail-grid h3, .mod-packages h3 { margin: 0 0 12px; }
	.mod-packages h3 { padding-inline-start: 36px; }
	.mod-runtime, .mod-integrity, .mod-packages { min-width: 0; }
	.mod-runtime :global(.process-section) { padding: 0; border: 0; background: transparent; box-shadow: none; }
	.package-grid.can-import > :global(:last-child) { border-inline-start: 2px dashed var(--color-line); padding-inline-start: 16px; }
	.mod-details summary:focus-visible { outline: var(--z-focus-width) solid var(--color-focus); outline-offset: var(--z-focus-offset); }
	.mod-disabled { margin: 0; padding: 10px 12px; background: var(--color-error-bg); color: var(--color-error-text); font-size: 13px; line-height: 1.45; }
	.mod-provenance { display: flex; flex-direction: column; gap: 8px; padding-block-end: 12px; }
	.meta-list { display: flex; flex-direction: column; margin: 0; }
	.meta-row { display: grid; grid-template-columns: minmax(72px, max-content) minmax(0, 1fr); gap: 12px; padding: 6px 0; font-size: 13px; line-height: 1.45; }
	.meta-row + .meta-row { border-top: 1px solid var(--border-subtle); }
	.meta-row dt { color: var(--text-secondary); }
	.meta-row dd { margin: 0; min-width: 0; color: var(--text-primary); overflow-wrap: anywhere; }
	.mod-details { margin: 0; font-size: 13px; color: var(--text-secondary); }
	.mod-details summary { cursor: pointer; }
	.mod-details code { display: block; margin-top: 8px; padding: 8px 10px; background: var(--control-bg); color: var(--text-primary); font-family: var(--font-mono); font-size: 12px; overflow-wrap: anywhere; }
	.mod-lifecycle { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
	.mod-lifecycle .mod-uninstall { color: var(--color-error-text); }
	.mod-lifecycle .mod-uninstall:hover:not(:disabled) { background: var(--color-error-bg); color: var(--color-error-text); }
	@media (max-width: 767px) { .mods-header { padding: 0; } .mod-detail-grid:has(.mod-runtime), .package-grid.can-import { grid-template-columns: minmax(0, 1fr); } .package-grid.can-import > :global(:last-child) { border-inline-start: 0; padding-inline-start: 0; border-block-start: 2px dashed var(--color-line); padding-block-start: 16px; } }
</style>
