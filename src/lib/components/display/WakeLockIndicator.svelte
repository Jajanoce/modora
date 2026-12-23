<script lang="ts">
	import { Icon } from '$lib/components/ui';
	import { displayStore } from '$lib/stores/display.svelte';
	import { wakeLockStore } from '$lib/stores/wake-lock.svelte';
	const labels = {
		active: 'Screen awake',
		requesting: 'Requesting screen wake lock',
		inactive: 'Screen wake lock inactive',
		unsupported: 'Screen wake lock unavailable',
		off: 'Screen wake lock off'
	};
	const label = $derived(labels[wakeLockStore.status]);
	interface Props { companion?: boolean; }
	let { companion = false }: Props = $props();
</script>

{#if displayStore.keepScreenAwake}
	<button
		class="wake-indicator{companion ? ' wake-indicator--companion' : ' btn btn-secondary btn-sm'}"
		class:active={wakeLockStore.status === 'active'}
		aria-label={`${label}. Turn off keep screen awake`}
		title={`${label}. Click to turn off.`}
		onclick={() => displayStore.setKeepScreenAwake(false)}
	>
		<Icon name="sun" size={companion ? 12 : 16} />
		<span>{wakeLockStore.status === 'active' ? 'Awake' : 'Inactive'}</span>
	</button>
{/if}

<style>
	.wake-indicator.active { color: var(--color-signal-text); }

	.wake-indicator.wake-indicator--companion {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 5px 8px;
		font-family: var(--font-mono);
		font-size: 9.5px;
		letter-spacing: 0.1em;
		text-transform: uppercase;
		color: var(--color-signal-text);
		background: var(--l2);
		border: 1px solid var(--act-edge);
		border-radius: 0;
		box-shadow: var(--sh-seg);
		cursor: pointer;
	}

	.wake-indicator.wake-indicator--companion:not(.active) {
		color: var(--ink-3);
		border-color: var(--in-edge);
	}
</style>
