<script lang="ts">
	interface Props {
		blocked: boolean;
		revision: number;
		installed: (id: string) => boolean;
		purge: (id: string, revision: number) => void;
	}
	let { blocked, revision, installed, purge }: Props = $props();
	let id = $state('');
	let reviewed = $state.raw<{ id: string; revision: number } | null>(null);
	const target = $derived(id.trim());
	const eligible = $derived(!!target && !installed(target));
	const confirmed = $derived(reviewed?.id === target && reviewed.revision === revision && eligible);

	function confirm() {
		if (!confirmed || !reviewed || blocked) return;
		const selection = reviewed;
		reviewed = null;
		purge(selection.id, selection.revision);
	}
</script>

<section class="section mod-purge" aria-label="Purge retained mod data">
	<header class="card-header">
		<h3>Purge retained mod data</h3>
		<p class="hint">Uninstall keeps local settings and any data the mod stored, including models. Purge permanently deletes the retained data for an uninstalled mod, including any models stored there.</p>
	</header>
	<div class="ai-fields">
		<label class="ai-field">
			<span class="settings-label">Uninstalled mod ID</span>
			<input type="text" class="settings-field" bind:value={id} oninput={() => { reviewed = null; }} disabled={blocked} />
		</label>
	</div>
	<div class="form-actions">
		<button type="button" class="btn btn-sm btn-secondary" disabled={blocked || !eligible}
			onclick={() => { reviewed = { id: target, revision }; }}>Review data purge</button>
	</div>
	{#if confirmed}
		<div class="purge-confirm">
			<p>Permanently delete all retained data for <strong>{target}</strong>?</p>
			<div class="form-actions">
				<button type="button" class="btn btn-sm btn-secondary" disabled={blocked} onclick={() => { reviewed = null; }}>Cancel purge</button>
				<button type="button" class="btn btn-sm btn-danger" disabled={blocked} onclick={confirm}>Permanently purge data</button>
			</div>
		</div>
	{/if}
</section>

<style>
	.section.mod-purge { border-color: color-mix(in srgb, var(--color-warning) 32%, transparent); }
	.mod-purge { display: flex; flex-direction: column; gap: 16px; }
	.card-header h3 { margin: 0 0 4px; font-size: 15px; font-weight: 600; line-height: 1.3; color: var(--text-primary); }
	.hint { margin: 0; color: var(--text-secondary); }
	.form-actions { display: flex; flex-wrap: wrap; gap: 8px; }
	.purge-confirm { display: flex; flex-direction: column; gap: 12px; padding: 14px; border: 1px solid color-mix(in srgb, var(--color-warning) 28%, transparent); border-radius: var(--radius-control); background: color-mix(in srgb, var(--color-warning) 8%, transparent); }
	.purge-confirm p { margin: 0; font-size: 13px; line-height: 1.45; color: var(--text-primary); }
</style>
