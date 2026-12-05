<script lang="ts">
	import { micLabel, processActions, processLabel } from '$lib/services/mod-host/process';
	import type { ProcessView } from '$lib/services/mod-host/types';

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
</script>

<section aria-label="Process">
	<h4>Process</h4>
	<p><span aria-live="polite">{processLabel(process)}</span></p>
	<p>Microphone: {micLabel(process.mic)}</p>
	{#if process.failures > 0}<p>Consecutive failures: {process.failures}</p>{/if}
	{#if process.lastError}<p>Last error: <code>{process.lastError}</code></p>{/if}
	{#if process.state === 'disabled'}
		<p class="hint">The Mod Host disabled this process. Check the last error, then start it again to reset it.</p>
	{/if}
	{#if !active}<p class="hint">Activate this mod to start its process.</p>{/if}
	{#if error}<p role="alert">{error}</p>{/if}
	<button type="button" class="btn btn-sm btn-secondary" disabled={locked || !active || !actions.start} onclick={start}>Start process</button>
	<button type="button" class="btn btn-sm btn-secondary" disabled={locked || !actions.stop} onclick={stop}>Stop process</button>
	<button type="button" class="btn btn-sm btn-secondary" disabled={locked || !actions.pause} onclick={pause}>Pause microphone</button>
	<button type="button" class="btn btn-sm btn-secondary" disabled={locked || !actions.resume} onclick={resume}>Resume microphone</button>
</section>
