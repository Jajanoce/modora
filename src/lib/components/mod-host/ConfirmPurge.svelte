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

<section class="section" aria-label="Purge retained mod data">
	<h3>Purge retained mod data</h3>
	<p class="hint">Uninstall keeps local settings and any data the mod stored, including models. Purge permanently deletes the retained data for an uninstalled mod, including any models stored there.</p>
	<label>Uninstalled mod ID <input type="text" class="settings-field" bind:value={id} oninput={() => { reviewed = null; }} disabled={blocked} /></label>
	<button type="button" class="btn btn-sm btn-secondary" disabled={blocked || !eligible}
		onclick={() => { reviewed = { id: target, revision }; }}>Review data purge</button>
	{#if confirmed}
		<p>Permanently delete all retained data for <strong>{target}</strong>?</p>
		<button type="button" class="btn btn-sm btn-secondary" disabled={blocked} onclick={() => { reviewed = null; }}>Cancel purge</button>
		<button type="button" class="btn btn-sm btn-danger" disabled={blocked} onclick={confirm}>Permanently purge data</button>
	{/if}
</section>
