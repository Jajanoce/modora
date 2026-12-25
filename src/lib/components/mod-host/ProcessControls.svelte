<script lang="ts">
	import { micLabel, processActions, processErrorMessageKey, processLabel } from '$lib/services/mod-host/process';
	import type { ProcessView } from '$lib/services/mod-host/types';
	import * as m from '$lib/paraglide/messages';

	interface Props {
		process: ProcessView;
		active: boolean;
		blocked: boolean;
		pending: boolean;
		error: string;
		start: () => void;
		stop: () => void;
		pause: () => void;
		resume: () => void;
	}
	let { process, active, blocked, pending, error, start, stop, pause, resume }: Props = $props();
	const actions = $derived(processActions(process));
	const locked = $derived(blocked || pending);
	const lastErrorKey = $derived(processErrorMessageKey(process.lastError));
	const lastErrorMessage = $derived(lastErrorKey === null ? null : m[lastErrorKey]());
	const stateKey = $derived(process.state === 'running' && process.mic === 'paused' ? 'paused' : process.state);
</script>

<section class="process-section" aria-label="Process">
	<h4>Process</h4>
	<div class="process-status">
		<span class="ui-badge process-badge process-state" data-state={stateKey} aria-live="polite">{processLabel(process)}</span>
		<span class="ui-badge process-badge">Microphone: {micLabel(process.mic)}</span>
	</div>
	{#if process.failures > 0}<p class="process-detail">Consecutive failures: {process.failures}</p>{/if}
	{#if lastErrorMessage}<p class="process-detail">Last error: {lastErrorMessage}</p>{/if}
	{#if process.state === 'disabled'}
		<p class="hint">The Mod Host disabled this process. Check the last error, then start it again to reset it.</p>
	{/if}
	{#if !active}<p class="hint">Activate this mod to start its process.</p>{/if}
	{#if error}<p role="alert">{error}</p>{/if}
	<div class="process-actions">
		<button type="button" class="btn btn-sm btn-secondary" disabled={locked || !active || !actions.start} onclick={start}>Start process</button>
		<button type="button" class="btn btn-sm btn-secondary" disabled={locked || !actions.stop} onclick={stop}>Stop process</button>
		<button type="button" class="btn btn-sm btn-secondary" disabled={locked || !actions.pause} onclick={pause}>Pause microphone</button>
		<button type="button" class="btn btn-sm btn-secondary" disabled={locked || !actions.resume} onclick={resume}>Resume microphone</button>
	</div>
</section>

<style>
	.process-section { display: flex; flex-direction: column; gap: 10px; padding: 14px; border: 1px solid var(--border-subtle); border-radius: var(--radius-control); background: var(--bg-secondary); }
	.process-section h4 { margin: 0; font-size: 13px; font-weight: 500; color: var(--text-secondary); }
	.process-status { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
	.process-section .process-badge { min-height: 20px; padding: 0 8px; border-radius: var(--radius-full); }
	.process-section .process-state[data-state='running'] { background: color-mix(in srgb, var(--color-success) 14%, transparent); color: var(--color-success); }
	.process-section .process-state[data-state='crashed'] { background: var(--color-error-bg); color: var(--color-error-text); }
	.process-section .process-state:is([data-state='paused'], [data-state='disabled']) { background: color-mix(in srgb, var(--color-warning) 16%, transparent); color: var(--text-primary); }
	.process-detail { margin: 0; font-size: 13px; line-height: 1.45; color: var(--text-secondary); }
	.hint { margin: 0; color: var(--text-secondary); }
	p[role='alert'] { margin: 0; font-size: 13px; color: var(--color-error); }
	.process-actions { display: flex; flex-wrap: wrap; gap: 8px; }
</style>
