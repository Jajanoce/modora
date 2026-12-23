<script lang="ts">
	import { goto } from '$app/navigation';
	import { localPath } from '$lib/config/links';
	import { Button, Icon } from '$lib/components/ui';
	import ConfirmDialog from '$lib/components/ui/ConfirmDialog.svelte';
	import Switch from '$lib/components/ui/Switch.svelte';
	import { animationLibraryStore, type AnimationEntry } from '$lib/stores/animation-library.svelte';
	import { MAX_DESCRIPTION_LENGTH, MAX_NAME_LENGTH } from '$lib/stores/animation-library-parser';
	import { vrmStore } from '$lib/stores/vrm.svelte';
	import { removeAnimation } from '$lib/services/animation-actions';

	let { entry }: { entry: AnimationEntry } = $props();
	let confirmingDelete = $state(false);

	const meta = $derived(
		[entry.kind === 'emote' ? entry.id : null, entry.durationSec !== undefined ? `${entry.durationSec.toFixed(1)} s` : null]
			.filter(Boolean)
			.join(' · ')
	);

	// Settings has no avatar, so preview on the companion page
	function play() {
		vrmStore.setCurrentAnimation(entry.url);
		void goto(localPath('app'));
	}

	async function remove() { confirmingDelete = false; await removeAnimation(entry.id); }

	function rename(input: HTMLInputElement) {
		animationLibraryStore.update(entry.id, { name: input.value });
		// A blank name is ignored, so put the saved one back
		input.value = animationLibraryStore.get(entry.id)?.name ?? input.value;
	}
</script>

<div class="anim-row">
	<div class="anim-head">
		<div class="anim-main">
			{#if entry.kind === 'custom'}
				<input
					class="settings-field anim-name"
					aria-label="Animation name"
					maxlength={MAX_NAME_LENGTH}
					value={entry.name}
					onchange={(e) => rename(e.currentTarget)}
				/>
			{:else}
				<span class="anim-title">{entry.name}</span>
			{/if}
			{#if meta}<span class="duration">{meta}</span>{/if}
		</div>
		<div class="anim-actions">
			<Button variant="secondary" size="sm" onclick={play} aria-label="Play {entry.name}">
				<Icon name="play" size={14} />Play
			</Button>
			{#if entry.kind === 'custom'}
				<Button variant="ghost" size="sm" onclick={() => (confirmingDelete = true)} aria-label="Delete {entry.name}">
					<Icon name="trash" size={14} />Delete
				</Button>
			{/if}
		</div>
	</div>
	<textarea
		class="settings-field"
		rows="2"
		maxlength={MAX_DESCRIPTION_LENGTH}
		placeholder="What does this motion look like?"
		aria-label="Description of {entry.name}"
		value={entry.description}
		onchange={(e) => animationLibraryStore.update(entry.id, { description: e.currentTarget.value })}
	></textarea>
	<div class="anim-foot">
		<span class="anim-hint">Companion can use</span>
		<span class="anim-toggle-state" class:on={entry.llmEnabled} aria-hidden="true">{entry.llmEnabled ? 'ON' : 'OFF'}</span>
		<Switch
			label="Companion can use {entry.name}"
			checked={entry.llmEnabled}
			onchange={(checked) => animationLibraryStore.update(entry.id, { llmEnabled: checked })}
		/>
	</div>
	<ConfirmDialog open={confirmingDelete} kicker="Animations" title={`Delete "${entry.name}"?`}
		text="This can't be undone." confirmLabel="Delete" danger
		onCancel={() => (confirmingDelete = false)} onConfirm={() => void remove()} />
</div>

<style>
	.anim-row { display: flex; flex-direction: column; gap: 8px; padding: 11px 0; min-width: 0; }
	.anim-row:first-child { padding-top: 0; }
	.anim-row:last-child { padding-bottom: 0; }
	:global(.z-settings-detail .anim-row) + .anim-row { border-top: 1px solid var(--hairline); }
	.anim-head { display: flex; align-items: center; gap: 12px; min-width: 0; }
	.anim-main { display: flex; flex-direction: column; gap: 2px; flex: 1; min-width: 0; }
	.anim-title { font: 500 13px/1.35 var(--font-ui); color: var(--ink); overflow-wrap: anywhere; }
	.anim-name { flex: 1; min-width: 0; max-width: 320px; }
	.duration { font: 400 11.5px/1.35 var(--font-display); color: var(--ink-3); font-variant-numeric: tabular-nums; white-space: nowrap; }
	.anim-actions { display: flex; gap: 8px; margin-left: auto; flex-shrink: 0; }
	.anim-actions :global(.btn) { display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 10px; font-size: 11.5px; }
	.anim-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
	.anim-toggle-state { min-width: 24px; text-align: right; color: var(--ink-3); font: 700 10.5px/1.3 var(--font-display); letter-spacing: .12em; }
	.anim-toggle-state.on { color: var(--color-signal-text); }
	.anim-hint { margin-right: auto; font: 400 12px/1.45 var(--font-ui); color: var(--ink-3); }
	@media (max-width: 480px) {
		.anim-head { flex-wrap: wrap; }
		.anim-main { flex-basis: 100%; }
		.anim-name { max-width: none; }
	}
</style>
