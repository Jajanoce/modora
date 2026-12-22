<script lang="ts">
	import { goto } from '$app/navigation';
	import { Icon } from '$lib/components/ui';
	import TopLeftButtons from './TopLeftButtons.svelte';
	import CameraSettingsPanel from '$lib/components/ui/CameraSettingsPanel.svelte';
	import ArUnsupportedModal from '$lib/components/ui/ArUnsupportedModal.svelte';
	import { localPath } from '$lib/config/links';
	import { isTauri } from '$lib/services/platform';
	import { arStore } from '$lib/stores/ar.svelte';
	import { getColorMode, cycleColorMode, type ColorMode } from '$lib/utils/color-mode';
	import { onMount, tick } from 'svelte';
	import type { Reminder } from '$lib/types/memory';

	interface Props {
		onOpenMemoryGraph?: () => void;
		onBoardClick?: () => void;
		onInfoClick: () => void;
		onClearChat?: () => void;
		clearChatDisabled?: boolean;
		upcomingReminders?: Reminder[];
		onDeleteReminder?: (id: number) => void;
		recentFired?: Reminder[];
		onDismissRecentFired?: (id: number) => void;
	}

	let {
		onOpenMemoryGraph,
		onBoardClick,
		onInfoClick,
		onClearChat,
		clearChatDisabled = false,
		upcomingReminders = [],
		onDeleteReminder,
		recentFired = [],
		onDismissRecentFired
	}: Props = $props();
	let showOverlayBtn = $state(false);
	let clusterOpen = $state(false);
	let remindersOpen = $state(false);
	let showCamera = $state(false);
	let colorMode = $state<ColorMode>('system');
	let rootEl = $state<HTMLDivElement | null>(null);
	let showArModal = $state(false);

	function focusControls() {
		rootEl?.querySelector<HTMLButtonElement>('.cluster-trigger')?.focus();
	}

	function closeMenu(focusTrigger = true) {
		clusterOpen = false;
		if (focusTrigger) focusControls();
	}

	function focusCameraOrigin() {
		const origin = clusterOpen
			? rootEl?.querySelector<HTMLButtonElement>('button[aria-label="Camera settings"]')
			: null;
		(origin ?? rootEl?.querySelector<HTMLButtonElement>('.cluster-trigger'))?.focus();
	}

	function closeCamera() {
		showCamera = false;
		focusCameraOrigin();
	}

	function toggleCameraFromMenu() {
		const opening = !showCamera;
		closeMenu(false);
		showCamera = opening;
		if (opening) void tick().then(() => rootEl?.querySelector<HTMLElement>('.camera-panel')?.focus());
		else focusControls();
	}

	function handleArClick() {
		closeMenu();
		if (!arStore.supported) {
			showArModal = true;
			return;
		}
		if (arStore.active) void arStore.exit();
		else void arStore.enter();
	}

	const themeIcon = $derived(
		colorMode === 'system' ? 'monitor' : colorMode === 'light' ? 'sun' : 'moon'
	);
	const themeLabel = $derived(
		colorMode === 'system' ? 'Theme: System' : colorMode === 'light' ? 'Theme: Light' : 'Theme: Dark'
	);

	type MenuItem = { key: string; icon: string; label: string; title: string; onclick: () => unknown; expanded?: boolean; pressed?: boolean };
	function menuItems(): MenuItem[] {
		const items: MenuItem[] = [
			{ key: 'settings', icon: 'settings', label: 'Settings', title: 'Settings', onclick: () => { clusterOpen = false; goto(localPath('app', '/settings')); } },
			{ key: 'camera', icon: 'video', label: 'Camera settings', title: 'Camera', onclick: toggleCameraFromMenu, expanded: showCamera },
			{ key: 'theme', icon: themeIcon, label: themeLabel, title: themeLabel, onclick: () => { closeMenu(); colorMode = cycleColorMode(); } },
			{ key: 'ar', icon: 'cube', label: arStore.active ? 'Exit AR' : 'Enter AR', title: arStore.active ? 'Exit AR' : 'View in AR', onclick: handleArClick, pressed: arStore.active }
		];
		if (isTauri()) items.push({ key: 'quit', icon: 'power', label: 'Quit Modora', title: 'Quit Modora', onclick: () => { closeMenu(); return handleQuit(); } });
		return items;
	}

	onMount(() => {
		showOverlayBtn = isTauri();
		colorMode = getColorMode();

		// Close dropdowns when clicking anywhere outside the root element
		const onPointerDown = (e: PointerEvent) => {
			if (!rootEl || rootEl.contains(e.target as Node)) return;
			clusterOpen = false;
			remindersOpen = false;
			showCamera = false;
		};
		const onKeydown = (event: KeyboardEvent) => {
			if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
			if (event.target instanceof Element && event.target.closest('[role="dialog"]:not(.camera-panel)')) return;
			if (showCamera) {
				event.preventDefault();
				closeCamera();
				return;
			}
			if (remindersOpen) {
				event.preventDefault();
				remindersOpen = false;
				rootEl?.querySelector<HTMLButtonElement>('.reminder-trigger')?.focus();
				return;
			}
			if (clusterOpen) {
				event.preventDefault();
				closeMenu();
			}
		};
		document.addEventListener('pointerdown', onPointerDown);
		document.addEventListener('keydown', onKeydown);
		return () => {
			document.removeEventListener('pointerdown', onPointerDown);
			document.removeEventListener('keydown', onKeydown);
		};
	});

	function toggleCluster() {
		clusterOpen = !clusterOpen;
		remindersOpen = false;
	}

	function formatTimeLabel(date: Date): string {
		const now = new Date();
		const diffMs = date.getTime() - now.getTime();
		const diffMin = Math.max(0, Math.ceil(diffMs / 60000));
		if (diffMin < 60) return `in ${diffMin} min`;
		const diffH = Math.ceil(diffMin / 60);
		return `in ${diffH} h`;
	}

	function deleteReminder(id?: number) {
		if (id === undefined) return;
		remindersOpen = false;
		onDeleteReminder?.(id);
	}

	function dismissRecentFired(id?: number) {
		if (id === undefined) return;
		onDismissRecentFired?.(id);
	}

	async function launchOverlay() {
		try {
			const { invoke } = await import('@tauri-apps/api/core');
			const { getCurrentWindow } = await import('@tauri-apps/api/window');

			// Show overlay and hide main window
			await invoke('show_overlay');
			const mainWindow = getCurrentWindow();
			await mainWindow.hide();
		} catch (e) {
			console.error('Failed to launch overlay:', e);
		}
	}

	async function handleQuit() {
		const { quitAppFromUi } = await import('$lib/services/platform/quit-app-ui');
		await quitAppFromUi();
	}
</script>

<div class="top-toolbar" bind:this={rootEl}>
	<TopLeftButtons {onOpenMemoryGraph} {onBoardClick} />
	<div class="toolbar-right">
		<div class="button-row">
			{#if onClearChat}
				<button
					class="toolbar-icon clear-chat-btn"
					disabled={clearChatDisabled}
					onclick={(event) => { event.currentTarget.focus(); onClearChat(); }}
					aria-label="Clear chat history"
					title="Clear chat history"
				>
					<Icon name="trash" size={15} />
				</button>
			{/if}
			<div class="reminder-wrapper">
				<button
					class="toolbar-icon reminder-trigger"
					aria-expanded={remindersOpen}
					onclick={() => (remindersOpen = !remindersOpen)}
					aria-label={upcomingReminders.length > 0 ? `Open reminders, ${upcomingReminders.length} open` : 'Open reminders'}
					title="Open reminders"
				>
					<Icon name="bell" size={15} />
					{#if upcomingReminders.length > 0}
						<span class="reminder-badge">{upcomingReminders.length}</span>
					{/if}
				</button>
				{#if remindersOpen}
					<div class="reminder-dropdown z-card">
						<div class="reminder-header">Open tasks</div>
						{#if upcomingReminders.length === 0}
							<div class="reminder-empty">No open tasks or timers</div>
						{:else}
							<ul class="reminder-list">
								{#each upcomingReminders as reminder (reminder.id)}
									<li class="reminder-item">
										<div class="reminder-text">
											<span class="reminder-content">{reminder.content}</span>
											<span class="reminder-time">{formatTimeLabel(reminder.triggerAt)}</span>
										</div>
										<button
											class="reminder-delete z-btn"
											onclick={() => deleteReminder(reminder.id)}
											aria-label="Delete reminder"
											title="Delete reminder"
										>
											<Icon name="trash" size={14} />
										</button>
									</li>
								{/each}
							</ul>
						{/if}

						{#if recentFired.length > 0}
							<div class="reminder-header reminder-header--fired">Fired or missed</div>
							<ul class="reminder-list">
								{#each recentFired as reminder (reminder.id)}
									<li class="reminder-item reminder-item--fired">
										<div class="reminder-text">
											<span class="reminder-content">{reminder.content}</span>
											<span class="reminder-time">{formatTimeLabel(reminder.triggerAt)}</span>
										</div>
										<button
											class="reminder-delete z-btn"
											onclick={() => dismissRecentFired(reminder.id)}
											aria-label="Dismiss reminder"
											title="Dismiss reminder"
										>
											<Icon name="check" size={14} />
										</button>
									</li>
								{/each}
							</ul>
						{/if}
					</div>
				{/if}
			</div>
			{#if showOverlayBtn}
				<button class="toolbar-icon overlay-btn accent" onclick={launchOverlay} aria-label="Launch overlay" title="Launch Overlay Mode">
					<Icon name="monitor" size={15} />
				</button>
			{/if}
			<button class="toolbar-icon" onclick={(event) => { event.currentTarget.focus(); onInfoClick(); }} aria-label="App info" title="App info">
				<Icon name="info" size={15} />
			</button>
			<button
				class="toolbar-icon cluster-trigger"
				aria-expanded={clusterOpen}
				aria-label="Controls"
				title="Controls"
				onclick={toggleCluster}
			>
				<Icon name={clusterOpen ? 'x' : 'bars'} size={15} />
			</button>
			{#if clusterOpen}
				<div class="cluster">
					{#each menuItems() as item (item.key)}
						<button
							class="toolbar-icon cluster-item"
							aria-expanded={item.expanded}
							aria-pressed={item.pressed}
							onclick={item.onclick}
							aria-label={item.label}
							title={item.title}
						>
							<Icon name={item.icon} size={15} />
						</button>
					{/each}
				</div>
			{/if}
		</div>
	</div>
	{#if clusterOpen}
		<div class="corner-scrim" aria-hidden="true"><div class="glow"></div></div>
	{/if}
	{#if showCamera}
		<div class="camera-anchor">
			<CameraSettingsPanel onclose={closeCamera} />
		</div>
	{/if}
</div>

{#if showArModal}
	<ArUnsupportedModal onclose={() => (showArModal = false)} />
{/if}

<style>
	.top-toolbar {
		position: fixed;
		top: 14px;
		left: 14px;
		right: 14px;
		z-index: 50;
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		pointer-events: none;
	}

	.top-toolbar :global(.top-left-buttons),
	.toolbar-right {
		position: relative;
		z-index: 2;
		pointer-events: auto;
	}

	.button-row {
		position: relative;
		display: flex;
		align-items: flex-start;
		gap: 8px;
		padding-right: 3px;
	}

	.top-toolbar :global(.toolbar-icon) {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 28px;
		height: 28px;
		padding: 0;
		background: var(--l2);
		border: 1px solid var(--btn-edge);
		color: var(--ink-2);
		box-shadow: var(--sh-seg);
		cursor: pointer;
		transition: transform 80ms ease-out, background 100ms ease, color 100ms ease, border-color 100ms ease;
	}

	.top-toolbar :global(.toolbar-icon svg) { width: 15px; height: 15px; }

	.top-toolbar :global(.toolbar-icon:hover),
	.top-toolbar :global(.toolbar-icon.accent),
	.top-toolbar :global(.cluster-trigger[aria-expanded="true"]) {
		background: var(--signal);
		border-color: var(--act-edge);
		color: var(--on-signal);
	}

	.top-toolbar :global(.toolbar-icon:active) {
		transform: translate(var(--o-btn), var(--o-btn));
		box-shadow: none;
	}

	.top-toolbar :global(.toolbar-icon:disabled) {
		opacity: 0.4;
		cursor: default;
	}

	.top-toolbar :global(.toolbar-icon:disabled:hover) {
		background: var(--l2);
		border-color: var(--btn-edge);
		color: var(--ink-2);
	}

	@media (prefers-reduced-motion: reduce) {
		.top-toolbar :global(.toolbar-icon) { transition: none; }
	}

	.cluster {
		position: absolute;
		top: calc(100% + 8px);
		right: 0;
		left: auto;
		z-index: 20;
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		gap: 8px;
		padding: 0 3px 3px 0;
		background: none;
		border: 0;
		filter: drop-shadow(0 10px 14px var(--z-menu-drop, rgba(0, 0, 0, 0.3)));
	}

	.corner-scrim {
		position: fixed;
		top: 0;
		right: 0;
		width: 400px;
		height: 400px;
		z-index: 1;
		pointer-events: none;
		-webkit-mask-image: radial-gradient(circle 400px at 100% 0, #000 0, #000 45%, transparent 100%);
		mask-image: radial-gradient(circle 400px at 100% 0, #000 0, #000 45%, transparent 100%);
	}

	.corner-scrim .glow {
		position: absolute;
		inset: 0;
		background: radial-gradient(
			circle 400px at 100% 0,
			rgba(var(--z-scrim-ink), var(--z-scrim-a)) 0,
			rgba(var(--z-scrim-ink), calc(var(--z-scrim-a) * 0.62)) 28%,
			rgba(var(--z-scrim-ink), calc(var(--z-scrim-a) * 0.22)) 58%,
			rgba(var(--z-scrim-ink), 0) 100%
		);
	}

	.camera-anchor {
		position: fixed;
		top: 50px;
		left: 50px;
		z-index: 60;
		pointer-events: auto;
	}


	.reminder-wrapper {
		position: relative;
	}

	.reminder-badge {
		position: absolute;
		top: -2px;
		right: -2px;
		min-width: 18px;
		height: 18px;
		padding: 0 5px;
		background: var(--color-error-fill);
		color: var(--color-error-contrast);
		font-size: 10px;
		font-weight: 700;
		border-radius: 0;
		font-family: var(--font-display);
		display: flex;
		align-items: center;
		justify-content: center;
		box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25);
	}

	.reminder-dropdown {
		position: fixed;
		top: 50px;
		right: 14px;
		left: auto;
		width: min(280px, calc(100vw - 28px));
		max-height: 320px;
		overflow-y: auto;
		padding: 0.75rem;
		z-index: 60;
	}

	.reminder-header { font: 800 11px/1.3 var(--font-display); color: var(--text-secondary); margin-bottom: 8px; padding: 0 4px; }

	.reminder-header--fired {
		margin-top: 0.75rem;
		color: var(--color-error);
	}

	.reminder-empty {
		font-size: 0.85rem;
		color: var(--text-secondary);
		padding: 0.75rem 0.25rem;
		text-align: center;
	}

	.reminder-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
	}

	.reminder-item {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		padding: 0.5rem;
		background: var(--bg-secondary);
		border-radius: 0;
		transition: background 0.15s ease;
	}

	.reminder-item:hover {
		background: var(--bg-primary);
	}

	.reminder-text {
		display: flex;
		flex-direction: column;
		gap: 0.1rem;
		min-width: 0;
		flex: 1;
	}

	.reminder-content {
		font-size: 0.85rem;
		color: var(--text-primary);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.reminder-time {
		font-size: 0.75rem;
		color: var(--text-secondary);
	}

	.reminder-delete {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 28px;
		height: 28px;
		padding: 0;
		flex-shrink: 0;
	}

	.reminder-delete:hover {
		color: var(--color-error);
		background: color-mix(in srgb, var(--color-error) 10%, transparent);
	}
</style>
