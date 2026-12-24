<script lang="ts">
	import Icon from './Icon.svelte';

	interface Props {
		message: string | null;
		/** Errors interrupt as alerts; everything else is a polite status. */
		variant?: 'status' | 'error';
		duration?: number;
		onDismiss: () => void;
	}

	let { message, variant = 'status', duration = 6000, onDismiss }: Props = $props();

	let hovered = $state(false);
	let focused = $state(false);

	// Hover or focus holds the toast; leaving restarts the full timer.
	$effect(() => {
		if (!message) {
			hovered = focused = false;
			return;
		}
		if (hovered || focused) return;
		const timer = setTimeout(onDismiss, duration);
		return () => clearTimeout(timer);
	});
</script>

{#if message}
	<div
		class="toast"
		class:error={variant === 'error'}
		role={variant === 'error' ? 'alert' : 'status'}
		aria-live={variant === 'error' ? 'assertive' : 'polite'}
		onpointerenter={() => (hovered = true)}
		onpointerleave={() => (hovered = false)}
		onfocusin={() => (focused = true)}
		onfocusout={() => (focused = false)}
	>
		<Icon name={variant === 'error' ? 'alert' : 'info'} size={16} />
		<span class="toast-text">{message}</span>
		<button type="button" class="btn btn-ghost btn-icon toast-dismiss" aria-label="Dismiss" onclick={onDismiss}>
			<Icon name="x" size={14} />
		</button>
	</div>
{/if}

<style>
	@keyframes tIn {
		from { opacity: 0; transform: translateY(-8px); }
		to { opacity: 1; transform: none; }
	}

	.toast {
		display: flex;
		align-items: center;
		gap: 9px;
		max-width: 100%;
		padding: 9px 13px;
		border: 1px solid var(--edge);
		background: var(--l2);
		color: var(--ink);
		font-size: 12px;
		box-shadow: var(--sh-btn);
		pointer-events: auto;
		animation: tIn 0.2s ease both;
	}

	.toast.error {
		border-color: var(--danger);
	}

	.toast :global(svg) {
		flex-shrink: 0;
	}

	.toast-text {
		flex: 1;
		overflow-wrap: anywhere;
	}

	.toast .toast-dismiss {
		width: 24px;
		height: 24px;
		min-height: 24px;
		padding: 0;
		border: 0;
		background: transparent;
		color: var(--ink-2);
		box-shadow: none;
	}

	@media (pointer: coarse) {
		.toast .toast-dismiss { width: 44px; height: 44px; min-height: 44px; }
	}
</style>
