<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import type { ImportCandidate } from '$lib/services/mod-host/types';

	interface Props {
		busy: boolean;
		revision: number;
		installed: (id: string) => boolean;
		inspect: (path: string, accept: (candidate: ImportCandidate) => void) => void;
		approve: (path: string, candidate: ImportCandidate, revision: number, consent: boolean) => void;
		close: () => void;
	}
	let { busy, revision, installed, inspect, approve, close }: Props = $props();
	let path = $state('');
	let preview = $state.raw<{ candidate: ImportCandidate; path: string; revision: number } | null>(null);
	let consent = $state(false);
	const current = $derived(preview?.revision === revision ? preview : null);

	function setPath(value: string) {
		if (busy) return;
		path = value;
		preview = null;
		consent = false;
	}

	function inspectPath() {
		const input = path.trim();
		if (!input || busy) return;
		const inspectedAt = revision;
		preview = null;
		consent = false;
		inspect(input, (candidate) => { preview = { candidate, path: input, revision: inspectedAt }; });
	}

	function approvePreview() {
		if (!current || busy || (current.candidate.requiresConsent && !consent)) return;
		const { path, candidate, revision } = current;
		preview = null;
		approve(path, candidate, revision, consent);
	}
</script>

<section class="section" aria-label="Import local package">
	<h3>Import local package</h3>
	<p class="hint">Enter the local path to a JSON package.</p>
	<label>Package path <input type="text" class="settings-field" value={path} oninput={(e) => setPath(e.currentTarget.value)} disabled={busy} /></label>
	<button type="button" class="btn btn-sm btn-secondary" disabled={busy || !path.trim()} onclick={inspectPath}>Inspect package</button>
	<button type="button" class="btn btn-sm btn-secondary" disabled={busy} onclick={close}>Cancel import</button>
	{#if current}
		{@const candidate = current.candidate}
		<h4>{candidate.id}</h4>
		<p>Version: {candidate.version}</p>
		<p>Capabilities: {candidate.capabilities.join(', ') || 'None'}</p>
		<p>Exclusive capability: {candidate.exclusive ? 'Yes' : 'No'}</p>
		<details>
			<summary>{m.mod_host_integrity_label()}</summary>
			<code>{candidate.digest}</code>
		</details>
		{#if candidate.requiresConsent}
			<label><input type="checkbox" bind:checked={consent} disabled={busy} /> Consent to changed capabilities</label>
		{/if}
		<button type="button" class="btn btn-sm btn-primary" disabled={busy || (candidate.requiresConsent && !consent)} onclick={approvePreview}>
			{installed(candidate.id) ? 'Approve and update' : 'Approve and install'}
		</button>
	{/if}
</section>

<style>
	code { overflow-wrap: anywhere; }
</style>
