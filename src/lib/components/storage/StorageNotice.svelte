<script lang="ts">
	import { Button } from '$lib/components/ui';
	import { storageStatus } from '$lib/stores/storage-status.svelte';
</script>

{#if $storageStatus.notice}
	<div class="storage-notice" role="alert">
		<p>{$storageStatus.notice}</p>
		<div class="storage-notice-actions">
			<Button
				size="sm"
				variant="secondary"
				disabled={$storageStatus.retrying}
				onclick={() => void storageStatus.retryStorage()}>{$storageStatus.retrying ? 'Retrying...' : 'Retry'}</Button
			>
			<Button size="sm" variant="ghost" onclick={() => storageStatus.clearStorageFailure()}>Dismiss</Button>
		</div>
	</div>
{/if}

<style>
	.storage-notice {
		position: fixed;
		top: calc(14px + env(safe-area-inset-top, 0px));
		left: 50%;
		transform: translateX(-50%);
		z-index: 140;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 10px 14px;
		max-width: min(720px, calc(100vw - 32px));
		padding: 10px 14px;
		border: 1px solid var(--hairline);
		border-left: 3px solid var(--danger);
		border-radius: 0;
		background: var(--color-error-bg);
		color: var(--color-error-text);
		box-shadow: var(--sh-card);
		font: 600 12px/1.45 var(--font-ui);
	}
	.storage-notice p {
		margin: 0;
	}
	.storage-notice-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}
</style>
