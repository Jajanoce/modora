<script lang="ts">
	import { onDestroy } from 'svelte';
	import Button from './Button.svelte';
	import Icon from './Icon.svelte';

	let { text, label = 'Copy' }: { text: string; label?: string } = $props();
	let status = $state<'idle' | 'copying' | 'copied' | 'error'>('idle');
	let resetTimer: ReturnType<typeof setTimeout> | undefined;
	let disposed = false;

	onDestroy(() => {
		disposed = true;
		clearTimeout(resetTimer);
	});

	async function copy() {
		clearTimeout(resetTimer);
		status = 'copying';
		try {
			await navigator.clipboard.writeText(text);
			if (!disposed) status = 'copied';
		} catch {
			if (!disposed) status = 'error';
		}
		if (!disposed && status === 'copied') {
			resetTimer = setTimeout(() => (status = 'idle'), 2000);
		}
	}
</script>

<div class="copy-action">
	<Button
		variant="ghost"
		size="sm"
		onclick={copy}
		disabled={status === 'copying'}
		aria-label={label}
		title={status === 'copied' ? 'Copied' : label}
	>
		<Icon name={status === 'copied' ? 'check' : 'copy'} size={13} />
	</Button>
	<span class:copy-error={status === 'error'} class:sr-only={status !== 'error'} role="status">
		{status === 'error'
			? 'Could not copy. Select the message text to copy it manually.'
			: status === 'copied'
				? 'Copied to clipboard.'
				: ''}
	</span>
</div>

<style>
	.copy-action {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		max-width: 100%;
	}
	.copy-action :global(button.btn-ghost) {
		width: 22px;
		height: 20px;
		min-width: 0;
		min-height: 0;
		padding: 0;
		border: 0;
		border-radius: 0;
		background: transparent;
		color: var(--ink-3);
		box-shadow: none;
		opacity: 0.8;
	}
	.copy-action :global(button.btn-ghost:hover:not(:disabled)),
	.copy-action :global(button.btn-ghost:focus-visible) {
		background: transparent;
		color: var(--color-signal-text);
		opacity: 1;
	}
	.copy-action :global(button.btn-ghost svg) {
		width: 13px;
		height: 13px;
		fill: none;
		stroke: currentColor;
		stroke-width: 1.8;
		stroke-linecap: square;
	}
	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		padding: 0;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
	.copy-error {
		color: var(--text-secondary);
		font-size: 0.75rem;
		max-width: 28ch;
	}
	@media (pointer: coarse) {
		.copy-action :global(button.btn-ghost) {
			min-height: 44px;
			min-width: 44px;
		}
	}
</style>
