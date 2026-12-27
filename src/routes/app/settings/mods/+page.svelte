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
	import { Icon } from '$lib/components/ui';
	import Switch from '$lib/components/ui/Switch.svelte';
	import { localPath } from '$lib/config/links';
	import { subscribeModHostProcess } from '$lib/services/mod-host/process-events';
	import { isProcessView, mergeProcessView } from '$lib/services/mod-host/process';
	import type { ImportCandidate, ModHostSnapshot, ModView, ProcessView } from '$lib/services/mod-host/types';
	import { isTauri } from '$lib/services/platform/platform';
	import { modScreenHref } from './screen-entry.ts';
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
	<button type="button" class="z-btn z-btn--small" disabled={busy || !snapshot} onclick={() => { showImport = true; }}>
		<Icon name="upload" size={14} /><span>Import package</span>
	</button>
{/snippet}

<div class="page mods-page">
	<header class="page-header mods-header">
		<div class="page-title-row">
			<h2>Mods</h2>
			<button type="button" class="z-btn z-btn--small" disabled={!allowed || busy} onclick={refresh}>
				<Icon name="refresh" size={14} /><span>Refresh</span>
			</button>
		</div>
		<p>Manage local mod packages and inspect their provenance.</p>
	</header>
	{#if !modsDeveloperMode.enabled}
		<div class="info-strip">
			<span class="tag">Developer setting</span>
			<span>Enable <b>Mods administration</b> in Developer settings to manage packages here.</span>
			<a class="z-btn z-btn--small info-action" href={localPath('app', '/settings/developer')}>Open Developer</a>
		</div>
	{:else if !mainWindow}
		<p class="page-note">Mods administration is available only in the main desktop window.</p>
	{:else}
		<section class="mods-section">
			<div class="section-header-outside">
				<div class="section-title-group"><span class="section-index">01</span><h2 class="section-label">INSTALLED MODS</h2></div>
				<span class="section-meta">{snapshot?.mods.length ?? 0} {(snapshot?.mods.length ?? 0) === 1 ? 'PACKAGE' : 'PACKAGES'}</span>
			</div>
		{#if error}<p role="alert">{error}</p>{/if}
		{#if snapshot?.mods.length === 0}<p class="empty-state">No installed mods.</p>{/if}
		{#each snapshot?.mods ?? [] as mod, index (mod.id)}
			<section class="mod-group" aria-label={mod.id}>
				<div class="mod-card">
					<header class="mod-head">
						<div class="mod-main">
							<div class="mod-name">
								<span class="section-index" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
								<h3>{mod.id}</h3>
								<span class="tagchip">v{mod.version}</span>
								<span class="tagchip">{mod.kind}</span>
							</div>
						</div>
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
					</header>
					<div class="mod-body">
						{#if mod.disabled}<p class="mod-disabled">{m[modHostErrorMessageKey(mapModHostError(mod.disabled))]()}</p>{/if}
						{#if mod.id === WAKE_BARGE_IN_MOD_ID}
							<div class="mod-section">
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
							</div>
						{/if}
						{#if mod.kind === 'screens'}
							{@const screenHref = modScreenHref(mod)}
							<div class="mod-section">
							{#if mod.active}
								{#if screenHref}
									<a class="z-btn z-btn--small mod-open-screen" href={screenHref}>Open Screen →</a>
								{:else}
									<ScreenPanel id={mod.id} />
								{/if}
							{:else}
								<p class="hint">{m.mod_host_screen_inactive()}</p>
							{/if}
							</div>
						{/if}
					{#if mod.kind === 'process'}
						{@const view = processes[mod.id] ?? mod.process}
						{#if view}
							<div class="mod-section">
								<div class="mod-section-head"><span class="mod-section-title">{m.mod_host_runtime_heading()}</span></div>
									<ProcessControls process={view} active={mod.active} blocked={busy} pending={!!pendingProcess[mod.id]}
										error={processErrors[mod.id] ?? ''}
										start={() => { void processAction(mod.id, client.processStart); }}
										stop={() => { void processAction(mod.id, client.processStop); }}
										pause={() => { void processAction(mod.id, client.processPause); }}
										resume={() => { void processAction(mod.id, client.processResume); }} />
							</div>
						{/if}
					{/if}
					<div class="mod-section">
						<div class="mod-section-head"><span class="mod-section-title">{m.mod_host_settings_integrity_heading()}</span></div>
							<div class="mod-provenance">
								<dl class="prov-inline">
									<div><dt>Source</dt><dd>{mod.provenance.source}</dd></div>
									<div><dt>Imported</dt><dd>{new Date(mod.provenance.importedAt * 1000).toLocaleString()}</dd></div>
									<div><dt>Approval</dt><dd>{mod.provenance.approval}</dd></div>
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
		</section>
		{#if snapshot}
			<section class="mods-section">
				<div class="section-header-outside">
					<div class="section-title-group"><span class="section-index">02</span><h2 class="section-label">PACKAGES</h2></div>
					<span class="section-meta">IMPORT &middot; PURGE</span>
				</div>
				<div class="pkg-card">
					<div class="pkg-block">
						{#if allowed && showImport}
							<ImportDialog {busy} revision={snapshot.revision} {installed}
								inspect={(path, accept) => { void run(() => client.inspectImport(path), accept); }}
								approve={approvePackage} close={() => { showImport = false; error = ''; }} />
						{:else if allowed}
							<div>{@render importButton()}</div>
						{/if}
					</div>
					<div class="pkg-block">
						<ConfirmPurge blocked={busy} revision={snapshot.revision} {installed} purge={purgeData} />
					</div>
				</div>
			</section>
		{/if}
	{/if}
	<ConfirmDialog open={pendingUninstall !== null} kicker="Mods" title="Uninstall mod?" confirmLabel="Uninstall" danger
		text={pendingUninstall ? `Uninstall ${pendingUninstall.id} ${pendingUninstall.version}? The mod is removed from Mod Host; its stored data and models stay until you purge them.` : ''}
		onCancel={() => (pendingUninstall = null)} onConfirm={confirmUninstall} />
</div>

<style>
	.mods-page { gap: 24px; }
	.mods-header { display: flex; flex-direction: column; gap: 8px; }
	.page-title-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
	.page-title-row h2 { margin: 0; }
	.page-title-row .z-btn { gap: 7px; }
	.mods-page :global(.z-btn) { border: 1px solid var(--btn-edge); }
	.mods-page :global(.z-btn:hover:not(:disabled)) { border-color: var(--btn-hover-edge); }
	.info-strip { display: flex; align-items: center; gap: 14px; padding: 11px 16px; border: 1px solid var(--hairline); border-left: 3px solid var(--signal); background: var(--l1); color: var(--ink-2); font: 400 12.5px/1.5 var(--font-ui); }
	.info-strip .tag { color: var(--color-signal-text); font: 700 9.5px/1.3 var(--font-display); letter-spacing: .14em; text-transform: uppercase; white-space: nowrap; }
	.info-strip b { color: var(--ink); }
	.info-action { margin-left: auto; text-decoration: none; }
	.page-note { margin: 0; padding: 0 16px; font-size: 13px; line-height: 1.45; color: var(--text-secondary); }
	.empty-state { margin: 0; padding: 0; font-size: 13px; color: var(--text-secondary); }
	.section-header-outside { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; min-height: 28px; margin-bottom: 12px; padding-right: 5px; }
	.section-title-group { display: flex; align-items: baseline; gap: 9px; min-width: 0; }
	.section-index { flex: none; color: var(--color-signal-text); font: 700 11px/1.3 var(--font-display); letter-spacing: .08em; }
	.section-label { margin: 0; color: var(--ink); font: 700 12px/1.3 var(--font-display); letter-spacing: .14em; text-transform: uppercase; }
	.section-meta { color: var(--ink-3); font: 700 9.5px/1.3 var(--font-display); letter-spacing: .14em; text-transform: uppercase; white-space: nowrap; }
	.mod-group + .mod-group { margin-top: 20px; }
	.mod-card { background: var(--l2); border: 1px solid var(--edge); box-shadow: var(--sh-card); margin-right: var(--o-card); margin-bottom: var(--o-card); display: flex; flex-direction: column; min-width: 0; }
	.mod-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px 20px; flex-wrap: wrap; padding: 16px 18px 14px; }
	.mod-main { min-width: 0; flex: 1 1 300px; }
	.mod-name { display: flex; align-items: center; gap: 9px; flex-wrap: wrap; }
	.mod-name h3 { margin: 0; color: var(--ink); font: 700 14px/1.25 var(--font-display); letter-spacing: .02em; overflow-wrap: anywhere; }
	.tagchip { display: inline-block; padding: 3px 7px; border: 1px solid var(--in-edge); background: var(--l3); color: var(--ink-2); font: 700 9.5px/1.3 var(--font-display); letter-spacing: .1em; text-transform: uppercase; white-space: nowrap; }
	.mod-body { border-top: 1px solid var(--hairline); padding: 0 18px 2px; }
	.mod-section { padding: 15px 0; border-bottom: 1px solid var(--hairline); display: flex; flex-direction: column; gap: 10px; }
	.mod-section:last-child { border-bottom: 0; }
	.mod-section-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
	.mod-section-title { color: var(--ink-2); font: 700 10px/1.3 var(--font-display); letter-spacing: .14em; text-transform: uppercase; }
	.mod-section :global(.process-section) { padding: 0; border: 0; background: transparent; box-shadow: none; }
	.mod-open-screen { align-self: flex-start; text-decoration: none; }
	.mods-page .pkg-block :global(.mod-import), .mods-page .pkg-block :global(.mod-purge) { gap: 10px; }
	.mods-page .pkg-block :global(.import-preview) { padding: 11px 14px; background: var(--l1); border: 0; border-left: 1px solid var(--signal); }
	.mods-page .pkg-block :global(.purge-confirm) { flex-direction: row; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px 14px; padding: 10px 0 2px; border: 0; border-top: 1px dashed var(--hairline); background: transparent; }
	.mods-page .pkg-block :global(.purge-confirm p) { color: var(--color-error-text); font-size: 12px; }
	.mods-page .mod-section :global(ul) { gap: 0; }
	.mods-page .mod-section :global(li) { border: 0; border-top: 1px solid var(--hairline); border-radius: 0; background: transparent; padding: 10px 0; }
	.mods-page .mod-section :global(li:first-child) { border-top: 0; }
	.mod-provenance { display: flex; flex-direction: column; gap: 8px; }
	.prov-inline { display: flex; gap: 8px 28px; flex-wrap: wrap; margin: 0; }
	.prov-inline > div { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
	.prov-inline dt { color: var(--ink-3); font: 700 9.5px/1.3 var(--font-display); letter-spacing: .14em; text-transform: uppercase; }
	.prov-inline dd { margin: 0; color: var(--ink); font-size: 13px; overflow-wrap: anywhere; }
	.mod-details { margin: 0; font-size: 13px; color: var(--text-secondary); }
	.mod-details summary { cursor: pointer; }
	.mod-details summary:focus-visible { outline: var(--z-focus-width) solid var(--color-focus); outline-offset: var(--z-focus-offset); }
	.mod-details code { display: block; margin-top: 8px; padding: 8px 10px; background: var(--control-bg); color: var(--text-primary); font-family: var(--font-mono); font-size: 12px; overflow-wrap: anywhere; }
	.mod-lifecycle { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; justify-content: flex-end; }
	.mod-lifecycle .z-stamp { font: 700 10px/1.3 var(--font-display); letter-spacing: .1em; text-transform: uppercase; }
	.mod-lifecycle .z-stamp__frame { padding: 1px; background: var(--btn-edge); }
	.mod-lifecycle .z-stamp__face { padding: 5px 10px; gap: 6px; --z-cut: calc(var(--z-stamp-cut) - 1px); }
	.mod-lifecycle .z-stamp__dot { width: 6px; height: 6px; border-width: 1px; }
	.mod-lifecycle .mod-uninstall { color: var(--color-error-text); border-color: var(--color-error-text); }
	.mod-lifecycle .mod-uninstall:hover:not(:disabled) { background: var(--color-error-bg); color: var(--color-error-text); border-color: var(--color-error-text); }
	.pkg-card { display: flex; flex-direction: column; gap: 0; padding: 2px 18px 4px; background: var(--l2); border: 1px solid var(--edge); box-shadow: var(--sh-card); margin-right: var(--o-card); margin-bottom: var(--o-card); }
	.pkg-block { display: flex; flex-direction: column; gap: 10px; padding: 16px 0; border-bottom: 1px solid var(--hairline); }
	.pkg-block:last-child { border-bottom: 0; }
	.mods-page .pkg-block :global(h3) { margin: 0 0 4px; color: var(--ink-2); font: 700 10px/1.3 var(--font-display); letter-spacing: .14em; text-transform: uppercase; }
	.mods-page .pkg-block :global(.hint) { margin: 0; font-size: 12px; line-height: 1.45; color: var(--ink-3); }
	@media (max-width: 767px) { .mod-head { padding: 14px; } .mod-body { padding: 0 14px 2px; } .mod-lifecycle { justify-content: flex-start; } }
</style>
