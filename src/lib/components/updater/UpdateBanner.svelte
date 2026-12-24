<script lang="ts">
	import { onMount } from 'svelte';
	import { Icon } from '$lib/components/ui';
	import { pop, fadeFast } from '$lib/utils/motion';
	import { isTauri } from '$lib/services/platform/platform';
	import { updaterStore } from '$lib/stores/updater.svelte';

	// Quiet check on launch — only surfaces if an update is actually waiting.
	onMount(() => {
		if (isTauri()) updaterStore.check({ silent: true });
	});

	const status = $derived(updaterStore.status);

	const visible = $derived(
		isTauri() &&
			!updaterStore.dismissed &&
			(status === 'available' ||
				status === 'downloading' ||
				status === 'ready' ||
				(status === 'error' && !!updaterStore.availableVersion))
	);
</script>

{#if visible}
	<div
		class="update-banner"
		transition:pop={{ base: 'translateX(-50%)', y: -14, duration: 260 }}
		role="status"
		aria-live="polite"
	>
		<div class="banner-icon">
			{#key status}
				<span class="banner-swap" in:fadeFast={{ duration: 200 }}>
					{#if status === 'error'}
						<Icon name="x" size={18} />
					{:else if status === 'ready'}
						<Icon name="check" size={18} />
					{:else}
						<Icon name="download" size={18} />
					{/if}
				</span>
			{/key}
		</div>

		<div class="banner-body">
			{#key status}
				<div class="banner-body-inner" in:fadeFast={{ duration: 200 }}>
					{#if status === 'available'}
						<span class="banner-title">Update available</span>
						<span class="banner-sub">Modora {updaterStore.availableVersion} is ready to install</span>
					{:else if status === 'downloading'}
						<span class="banner-title">Downloading update…</span>
						<div class="progress-track">
							<div class="progress-fill" style="width: {updaterStore.progress}%"></div>
						</div>
					{:else if status === 'ready'}
						<span class="banner-title">Update installed</span>
						<span class="banner-sub">Restarting…</span>
					{:else if status === 'error'}
						<span class="banner-title">Update failed</span>
						<span class="banner-sub">{updaterStore.errorMessage ?? 'Please try again later.'}</span>
					{/if}
				</div>
			{/key}
		</div>

		{#if status === 'available'}
			<div class="banner-actions">
				<button class="btn btn-ghost" onclick={() => updaterStore.dismiss()}>Later</button>
				<button class="btn btn-primary" onclick={() => updaterStore.install()}>
					<span>Install &amp; Restart</span>
				</button>
			</div>
		{:else if status === 'error'}
			<div class="banner-actions">
				<button class="btn btn-ghost" onclick={() => updaterStore.dismiss()}>Dismiss</button>
				<button class="btn btn-primary" onclick={() => updaterStore.install()}>
					<span>Retry</span>
				</button>
			</div>
		{/if}
	</div>
{/if}

<style>
	.update-banner {
		position: fixed;
		top: calc(1.25rem + env(safe-area-inset-top, 0px));
		left: 50%;
		transform: translateX(-50%);
		z-index: 900;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 14px;
		flex-wrap: wrap;
		max-width: min(540px, calc(100vw - 2rem));
		padding: 9px 12px 9px 14px;
		background: var(--l2);
		border: 1px solid var(--edge);
		border-left: 3px solid var(--signal);
		box-shadow: var(--sh-btn);
		font-size: 12.5px;
		color: var(--ink-2);
	}

	.banner-swap {
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.banner-body-inner {
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
		min-width: 0;
	}

	.banner-icon {
		flex-shrink: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		width: 20px;
		height: 20px;
		color: var(--ink-2);
	}

	.banner-body {
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
		min-width: 0;
		flex: 1;
	}

	.banner-title {
		font-size: 12.5px;
		font-weight: 700;
		color: var(--ink);
		line-height: 1.3;
	}

	.banner-sub {
		font-size: 12.5px;
		color: var(--ink-2);
		line-height: 1.35;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.progress-track {
		margin-top: 4px;
		width: 200px;
		max-width: 100%;
		height: 4px;
		background: var(--l4);
		overflow: hidden;
	}

	.progress-fill {
		height: 100%;
		background: var(--signal);
		transition: width 0.2s ease-out;
	}

	.banner-actions {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-shrink: 0;
	}

	@media (max-width: 520px) {
		.update-banner {
			flex-wrap: wrap;
			max-width: calc(100vw - 1.5rem);
		}

		.banner-actions {
			width: 100%;
			justify-content: flex-end;
		}
	}
</style>
