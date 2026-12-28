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

<section class="mod-import" aria-label="Import local package">
	<header class="card-header">
		<h3>Import local package</h3>
		<p class="hint">Enter the local path to a JSON package.</p>
	</header>
	<div class="ai-fields">
		<label class="z-field">
			<span class="z-field__label">Package path</span>
			<input type="text" class="z-field__input" value={path} oninput={(e) => setPath(e.currentTarget.value)} disabled={busy} />
		</label>
	</div>
	<div class="form-actions">
		<button type="button" class="z-btn z-btn--small z-btn--signal" disabled={busy || !path.trim()} onclick={inspectPath}>Inspect package</button>
		<button type="button" class="z-btn z-btn--small" disabled={busy} onclick={close}>Cancel import</button>
	</div>
	{#if current}
		{@const candidate = current.candidate}
		<div class="import-preview">
			<h4>{candidate.id}</h4>
			<dl class="meta-list">
				<div class="meta-row"><dt>Version</dt><dd>{candidate.version}</dd></div>
				<div class="meta-row"><dt>Capabilities</dt><dd>{candidate.capabilities.join(', ') || 'None'}</dd></div>
				<div class="meta-row"><dt>Exclusive capability</dt><dd>{candidate.exclusive ? 'Yes' : 'No'}</dd></div>
			</dl>
			<details class="mod-details">
				<summary>{m.mod_host_integrity_label()}</summary>
				<code>{candidate.digest}</code>
			</details>
			{#if candidate.requiresConsent}
				<label class="consent-row"><input type="checkbox" bind:checked={consent} disabled={busy} /> <span>Consent to changed capabilities</span></label>
			{/if}
			<div class="preview-actions">
				<button type="button" class="z-btn z-btn--small z-btn--signal" disabled={busy || (candidate.requiresConsent && !consent)} onclick={approvePreview}>
					{installed(candidate.id) ? 'Approve and update' : 'Approve and install'}
				</button>
			</div>
		</div>
	{/if}
</section>

<style>
	.mod-import { display: flex; flex-direction: column; gap: 16px; }
	.card-header h3 { margin: 0 0 4px; font-size: 15px; font-weight: 600; line-height: 1.3; color: var(--text-primary); }
	.hint { margin: 0; color: var(--text-secondary); }
	.form-actions { display: flex; flex-wrap: wrap; gap: 8px; }
	.import-preview { display: flex; flex-direction: column; gap: 12px; padding: 14px; border: 1px solid var(--border-subtle); background: var(--bg-secondary); }
	.import-preview h4 { margin: 0; font-size: 14px; font-weight: 600; color: var(--text-primary); overflow-wrap: anywhere; }
	.meta-list { display: flex; flex-direction: column; margin: 0; }
	.meta-row { display: grid; grid-template-columns: minmax(96px, max-content) minmax(0, 1fr); gap: 12px; padding: 6px 0; font-size: 13px; line-height: 1.45; }
	.meta-row + .meta-row { border-top: 1px solid var(--border-subtle); }
	.meta-row dt { color: var(--text-secondary); }
	.meta-row dd { margin: 0; min-width: 0; color: var(--text-primary); overflow-wrap: anywhere; }
	.mod-details { margin: 0; font-size: 13px; color: var(--text-secondary); }
	.mod-details summary { cursor: pointer; }
	.mod-details summary:focus-visible { outline: var(--z-focus-width) solid var(--color-focus); outline-offset: var(--z-focus-offset); }
	.mod-details code { display: block; margin-top: 8px; padding: 8px 10px; background: var(--control-bg); color: var(--text-primary); font-family: var(--font-mono); font-size: 12px; overflow-wrap: anywhere; }
	.consent-row { display: flex; align-items: flex-start; gap: 8px; font-size: 13px; line-height: 1.45; color: var(--text-primary); cursor: pointer; }
	.preview-actions { display: flex; justify-content: flex-end; }
</style>
