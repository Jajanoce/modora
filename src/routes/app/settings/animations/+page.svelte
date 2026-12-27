<script lang="ts">
	import SettingsSection from '$lib/components/settings/SettingsSection.svelte';
	import AnimationRow from '$lib/components/settings/AnimationRow.svelte';
	import { Button, Icon } from '$lib/components/ui';
	import Select from '$lib/components/ui/Select.svelte';
	import { animationLibraryStore } from '$lib/stores/animation-library.svelte';
	import { BUILTIN_IDLES } from '$lib/stores/animation-library-parser';

	let fileInput = $state<HTMLInputElement>();
	let uploading = $state(false);
	let uploadError = $state('');
	const customEntries = $derived(animationLibraryStore.entries.filter((e) => e.kind === 'custom'));
	const builtinEntries = $derived(animationLibraryStore.entries.filter((e) => e.kind === 'emote'));

	// Mirror what actually plays: an empty or all-deleted pool runs every built-in idle
	const candidates = $derived(animationLibraryStore.idleCandidates);
	const checkedIds = $derived.by(() => {
		const ids = animationLibraryStore.base.idlePool.filter((id) => candidates.some((c) => c.id === id));
		return ids.length > 0 ? ids : BUILTIN_IDLES.map((e) => e.id);
	});
	let keepOneHint = $state(false);

	function togglePool(id: string, input: HTMLInputElement) {
		const next = input.checked ? [...checkedIds, id] : checkedIds.filter((x) => x !== id);
		if (next.length === 0) {
			input.checked = true;
			keepOneHint = true;
			return;
		}
		keepOneHint = false;
		animationLibraryStore.setIdlePool(next);
	}

	const thinkingOptions = $derived([
		{ value: 'none', label: 'None' },
		...[...candidates, ...builtinEntries].map((e) => ({ value: e.id, label: e.name }))
	]);
	const thinkingValue = $derived(
		thinkingOptions.some((o) => o.value === animationLibraryStore.base.thinkingId)
			? (animationLibraryStore.base.thinkingId ?? 'none')
			: 'none'
	);

	async function handleFile(input: HTMLInputElement) {
		const file = input.files?.[0];
		input.value = '';
		if (!file) return;
		uploading = true;
		uploadError = '';
		try {
			await animationLibraryStore.addFromFile(file);
		} catch (e) {
			uploadError = e instanceof Error ? e.message : "Couldn't add that animation.";
		} finally {
			uploading = false;
		}
	}
</script>

<div class="page animations-page z-settings-detail">
	<header class="page-header">
		<h2>Animations</h2>
		<p>Choose what the character does when nothing is happening.</p>
	</header>
	<div class="info-strip"><span class="tag">Preview</span><span>Play switches back to your companion to show the motion.</span></div>
	<div class="animation-sections settings-columns">
		<SettingsSection title="Base behavior">
			<div class="card-stack">
				<p class="field-hint">How she moves when nothing else is happening. Talking keeps the built-in motion.</p>
				<div class="field-group">
					<span class="field-label" id="idle-pool-label">Idle pool</span>
					<div class="check-grid" role="group" aria-labelledby="idle-pool-label">
						{#each candidates as entry (entry.id)}
							<label class="sq-check">
								<input
									type="checkbox"
									checked={checkedIds.includes(entry.id)}
									onchange={(e) => togglePool(entry.id, e.currentTarget)}
								/>
								<span class="box" aria-hidden="true"></span>
								<span class="ck-t">{entry.name}</span>
							</label>
						{/each}
					</div>
					<p class="field-hint">She cycles through the checked motions at random.</p>
					{#if keepOneHint}<p class="field-hint error-text" role="status">Keep at least one idle motion.</p>{/if}
				</div>
				<hr class="card-divider" />
				<div class="field-group">
					<span class="field-label">Thinking</span>
					<p class="field-hint">Plays while she is working on a reply, before the first words arrive.</p>
					<Select
						class="thinking-select"
						label="Thinking animation"
						value={thinkingValue}
						options={thinkingOptions}
						onchange={(value) => animationLibraryStore.setThinkingId(value === 'none' ? null : value)}
					/>
				</div>
			</div>
		</SettingsSection>
		<SettingsSection title="Your animations">
			{#snippet actions()}
				<span class="section-actions">
					<span class="section-meta">{customEntries.length} {customEntries.length === 1 ? 'FILE' : 'FILES'}</span>
					<Button variant="primary" size="sm" onclick={() => fileInput?.click()} disabled={uploading}>
						<Icon name="upload" size={14} />{uploading ? 'Checking...' : 'Upload'}
					</Button>
				</span>
				<input bind:this={fileInput} type="file" accept=".vrma" hidden onchange={(e) => handleFile(e.currentTarget)} />
			{/snippet}
			{#if uploadError}<p class="hint error" role="alert">{uploadError}</p>{/if}
			{#each customEntries as entry (entry.id)}
				<AnimationRow {entry} />
			{:else}
				<div class="empty">
					<b>No custom animations</b>
					<span>Upload a .vrma file to use it as an idle or an emote.</span>
				</div>
			{/each}
		</SettingsSection>
		<SettingsSection title="Built-in emotes" full>
			{#snippet actions()}
				<span class="section-meta">{builtinEntries.length} {builtinEntries.length === 1 ? 'CLIP' : 'CLIPS'}</span>
			{/snippet}
			{#each builtinEntries as entry (entry.id)}
				<AnimationRow {entry} />
			{/each}
		</SettingsSection>
	</div>
</div>

<style>
	.animations-page.page { gap: 24px; }
	.info-strip { display: flex; align-items: center; gap: 14px; padding: 11px 16px; border: 1px solid var(--hairline); border-left: 3px solid var(--signal); background: var(--l1); color: var(--ink-2); font: 400 12.5px/1.5 var(--font-ui); }
	.info-strip .tag { color: var(--color-signal-text); font: 700 9.5px/1.3 var(--font-display); letter-spacing: .14em; text-transform: uppercase; white-space: nowrap; }
	.animation-sections { gap: 30px 28px; }
	@container (min-width: 900px) {
		.animation-sections > :global(.settings-section[data-span='full']) { grid-column: 1 / -1; }
	}
	.card-stack { display: flex; flex-direction: column; gap: 16px; }
	.field-group { display: flex; flex-direction: column; gap: 7px; min-width: 0; }
	.field-label { font: 700 10px/1.3 var(--font-display); letter-spacing: .14em; text-transform: uppercase; color: var(--ink-3); }
	.field-hint { margin: 0; font: 400 12px/1.45 var(--font-ui); color: var(--ink-3); }
	.field-hint.error-text { color: var(--error-text); }
	.card-divider { width: 100%; margin: 0; border: 0; border-top: 1px solid var(--hairline); }
	.check-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px 14px; }
	.sq-check { position: relative; display: inline-flex; align-items: center; gap: 9px; min-width: 0; cursor: pointer; font: 400 13px/1.35 var(--font-ui); color: var(--ink-2); user-select: none; }
	.sq-check input { position: absolute; opacity: 0; pointer-events: none; }
	.sq-check .box { width: 18px; height: 18px; flex-shrink: 0; position: relative; background: var(--l3); border: 1px solid var(--in-edge); transition: background .1s ease; }
	.sq-check:hover .box { background: var(--l4); }
	.sq-check input:checked + .box { background: var(--color-signal); border-color: var(--act-edge); }
	.sq-check input:checked + .box::after { content: ''; position: absolute; left: 5px; top: 1px; width: 5px; height: 10px; border-right: 2px solid var(--color-on-signal); border-bottom: 2px solid var(--color-on-signal); transform: rotate(45deg); }
	.sq-check input:focus-visible + .box { outline: 3px solid var(--color-focus); outline-offset: 2px; }
	.sq-check input:disabled ~ .box { background: var(--l4); border-color: var(--in-edge); opacity: 1; }
	.sq-check input:disabled ~ .ck-t { color: var(--ink-2); }
	.sq-check input:checked ~ .ck-t { color: var(--ink); }
	.ck-t { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.page :global(.thinking-select) { width: 100%; }
	.section-actions { display: inline-flex; align-items: center; gap: 10px; }
	.section-meta { font: 700 9.5px/1.3 var(--font-display); letter-spacing: .14em; color: var(--ink-3); text-transform: uppercase; white-space: nowrap; }
	.animations-page :global(.settings-section > header .btn-primary) { height: 28px; min-height: 28px; padding: 0 10px; font-size: 11.5px; }
	.animations-page.z-settings-detail :global(.anim-row) { gap: 9px; }
	.animations-page.z-settings-detail :global(.anim-main) { flex-direction: row; align-items: center; flex-wrap: wrap; }
	.animations-page.z-settings-detail :global(.anim-title) { font-weight: 600; }
	.animations-page.z-settings-detail :global(.anim-head .anim-name) { height: 32px; max-width: 240px; padding: 0 11px; font: 600 13px/1.4 var(--font-ui); }
	.animations-page.z-settings-detail :global(.anim-row textarea.settings-field) { min-height: 58px; padding: 10px 11px; font: 400 13px/1.5 var(--font-ui); }
	.animations-page.z-settings-detail :global(.ui-switch) { flex-basis: 44px; width: 44px; height: 24px; padding: 0; }
	.animations-page.z-settings-detail :global(.ui-switch::before) { top: 0; height: 24px; border: 1px solid var(--switch-edge); background: var(--switch-track); box-shadow: var(--sh-btn); transition: background .12s ease, border-color .12s ease; }
	.animations-page.z-settings-detail :global(.ui-switch[data-state='checked']::before) { border-color: var(--switch-on-edge); background: var(--switch-on-track); }
	.animations-page.z-settings-detail :global(.ui-switch-thumb) { position: absolute; top: 3px; left: 3px; width: 16px; height: 16px; border: 0; background: var(--switch-thumb); box-shadow: none; z-index: 1; transition: left .15s ease, background .15s ease; }
	.animations-page.z-settings-detail :global(.ui-switch-thumb[data-state='checked']) { left: 23px; background: var(--switch-on-thumb); transform: none; }
	.animations-page.z-settings-detail :global(.ui-switch:disabled) { opacity: 1; cursor: not-allowed; }
	@media (prefers-reduced-motion: reduce) {
		.animations-page.z-settings-detail :global(.ui-switch::before), .animations-page.z-settings-detail :global(.ui-switch-thumb) { transition: none; }
	}
	.hint { margin: 0; font: 400 12px/1.5 var(--font-ui); color: var(--ink-3); }
	.hint.error { margin-bottom: 12px; color: var(--color-error); }
	.empty { border: 1px dashed var(--in-edge); padding: 22px 16px; text-align: center; color: var(--ink-3); font: 400 12.5px/1.5 var(--font-ui); }
	.empty b { display: block; margin-bottom: 3px; color: var(--ink); font-size: 13px; font-weight: 600; }
	@media (max-width: 640px) {
		.check-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
	}
</style>
