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

<section class="z-card process-section" aria-label="Process">
	<div class="z-runtime">
		<span class="z-num z-runtime__number" aria-hidden="true">R01</span>
		<div class="z-runtime__readout">
			<h4 class="z-runtime__label">Process</h4>
			<div class="z-runtime__status" data-state={stateKey} aria-live="polite">
				<span class="z-runtime__dot" aria-hidden="true"></span>
				{processLabel(process)}
			</div>
		</div>
		<div class="z-runtime__actions">
			<button type="button" class="z-btn z-btn--small" disabled={locked || !active || !actions.start} onclick={start}>Start process</button>
			<button type="button" class="z-btn z-btn--small" disabled={locked || !actions.stop} onclick={stop}>Stop process</button>
		</div>
	</div>
	<div class="z-rule--dashed" aria-hidden="true"></div>
	<div class="z-runtime">
		<span class="z-num z-runtime__number" aria-hidden="true">R02</span>
		<div class="z-runtime__status" data-state={process.mic}>
			<span class="z-runtime__dot" aria-hidden="true"></span>
			<span class="z-runtime__label">Microphone:</span> {micLabel(process.mic)}
		</div>
		<div class="z-runtime__actions">
			<button type="button" class="z-btn z-btn--small" disabled={locked || !actions.pause} onclick={pause}>Pause microphone</button>
			<button type="button" class="z-btn z-btn--small" disabled={locked || !actions.resume} onclick={resume}>Resume microphone</button>
		</div>
	</div>
	{#if process.failures > 0}<p class="process-detail">Consecutive failures: {process.failures}</p>{/if}
	{#if lastErrorMessage}<p class="process-detail">Last error: {lastErrorMessage}</p>{/if}
	{#if process.state === 'disabled'}
		<p class="hint">The Mod Host disabled this process. Check the last error, then start it again to reset it.</p>
	{/if}
	{#if !active}<p class="hint">Activate this mod to start its process.</p>{/if}
	{#if error}<p role="alert">{error}</p>{/if}
</section>

<style>
	.process-section { display: flex; flex-direction: column; gap: 10px; }
	.process-detail { margin: 0; font-size: 13px; line-height: 1.45; color: var(--text-secondary); }
	.hint { margin: 0; color: var(--text-secondary); }
	p[role='alert'] { margin: 0; font-size: 13px; color: var(--color-error); }
</style>
