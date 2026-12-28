<script lang="ts">
	import { Icon } from '$lib/components/ui';
	import ModalFrame from './ModalFrame.svelte';
	import { onMount } from 'svelte';
	import { GITHUB_REPO } from '$lib/config/site';
	import { isTauri } from '$lib/services/platform/platform';
	import { updaterStore } from '$lib/stores/updater.svelte';

	interface Props {
		onClose: () => void;
	}

	let { onClose }: Props = $props();

	const version = `v${import.meta.env.VITE_APP_VERSION}`;

	const updateStatusText = $derived.by(() => {
		switch (updaterStore.status) {
			case 'checking':
				return 'Checking for updates…';
			case 'uptodate':
				return "You're on the latest version";
			case 'available':
				return `Update available: Modora ${updaterStore.availableVersion}`;
			case 'downloading':
				return `Downloading… ${updaterStore.progress}%`;
			case 'ready':
				return 'Update installed. Restarting…';
			case 'error':
				return updaterStore.errorMessage ?? 'Update check failed';
			default:
				return '';
		}
	});

	const updateBusy = $derived(
		updaterStore.status === 'checking' || updaterStore.status === 'downloading'
	);

	// System info
	let sttSupport = $state('Checking...');
	let webglSupport = $state('Checking...');
	let storageStatus = $state('Checking...');

	const statusClass = (value: string, ok: string) =>
		value === 'Checking...' ? 'status-inline off' : value === ok ? 'status-inline' : 'status-inline err';

	onMount(() => {
		const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
		sttSupport = SpeechRecognition ? 'Supported' : 'Unsupported';

		try {
			const canvas = document.createElement('canvas');
			const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
			webglSupport = gl ? 'Supported' : 'Unsupported';
		} catch {
			webglSupport = 'Unsupported';
		}

		storageStatus = 'indexedDB' in window ? 'Available' : 'Unavailable';
	});

	// Open the repository; on desktop route it to the system browser.
	function handleGithubClick(e: MouseEvent) {
		if (isTauri()) {
			e.preventDefault();
			import('@tauri-apps/plugin-opener').then(({ openUrl }) => openUrl(GITHUB_REPO));
		}
	}
</script>

<ModalFrame open={true} kicker="About Modora" title="About Modora" description="App information, repository link, and device support." panelClass="info-modal" focusClose onCancel={onClose}>
	<div class="info-logo">
		<img src="/brand-assets/logo.svg" alt="Modora" class="logo-day" />
		<img src="/brand-assets/logo-dark.svg" alt="" aria-hidden="true" class="logo-night" />
	</div>
	<p class="info-tagline">Open-source AI companion</p>
	<div class="info-version-row">
		<span class="info-version">{version}</span>
		{#if isTauri()}
			<button class="info-update-btn" type="button" onclick={() => updaterStore.status === 'available' ? updaterStore.install() : updaterStore.check()} disabled={updateBusy}>
				<Icon name={updaterStore.status === 'available' ? 'download' : 'refresh-cw'} size={14} />
				<span>{updaterStore.status === 'available' ? 'Install & restart' : 'Check for updates'}</span>
			</button>
		{/if}
	</div>
	<p class="info-status" role="status">{isTauri() ? updateStatusText : ''}</p>
	<nav class="info-links" aria-label="Links">
		<a href={GITHUB_REPO} target="_blank" rel="noopener" onclick={handleGithubClick} class="info-link">
			<span class="row-icon"><Icon name="github" size={18} /></span>
			<span class="row-label">GitHub</span>
			<span class="row-ext info-link-ext"><Icon name="external-link" size={14} /></span>
		</a>
	</nav>
	<div class="info-system">
		<div class="field-label info-system-label">System</div>
		{#each [{ name: 'Speech recognition', value: sttSupport, ok: 'Supported' }, { name: '3D graphics', value: webglSupport, ok: 'Supported' }, { name: 'Local storage', value: storageStatus, ok: 'Available' }] as row (row.name)}
			<div class="sys-row"><span>{row.name}</span><span class={statusClass(row.value, row.ok)}><span class="led-square"></span>{row.value}</span></div>
		{/each}
	</div>
</ModalFrame>
