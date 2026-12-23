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
					class:attn={upcomingReminders.length > 0}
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
					<div class="rem-dropdown">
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
											class="reminder-delete"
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
											class="reminder-delete"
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
					<Icon name="overlay" size={15} />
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
							class:cluster-item--quit={item.key === 'quit'}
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

	.cluster-item--quit {
		position: relative;
	}

	.cluster-item--quit::before {
		content: "";
		position: absolute;
		top: -5px;
		left: 50%;
		width: 22px;
		height: 1px;
		background: var(--hairline);
		transform: translateX(-50%);
		pointer-events: none;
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
		top: 54px;
		left: 50px;
		z-index: 78;
		pointer-events: auto;
	}

	@media (max-width: 760px) {
		.camera-anchor { top: 50px; left: 8px; }
	}


	.reminder-wrapper {
		position: relative;
	}

	.reminder-trigger.attn::after {
		content: "";
		position: absolute;
		top: -3px;
		right: -3px;
		width: 7px;
		height: 7px;
		background: var(--signal);
		border: 1px solid var(--l0);
	}

	.reminder-badge {
		position: absolute;
		top: -4px;
		right: -4px;
		min-width: 15px;
		height: 15px;
		padding: 0 3px;
		background: var(--signal);
		color: var(--on-signal);
		font-size: 9px;
		font-weight: 700;
		line-height: 1;
		border: 1px solid var(--l0);
		border-radius: 0;
		font-family: var(--font-display);
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.rem-dropdown {
		position: fixed;
		top: 50px;
		right: 14px;
		left: auto;
		width: min(300px, calc(100vw - 28px));
		max-height: 320px;
		overflow-y: auto;
		padding: 10px 12px 12px;
		z-index: 24;
		background: var(--l2);
		border: 1px solid var(--edge);
		border-radius: 0;
		box-shadow: var(--sh-card);
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.reminder-header {
		font: 700 9.5px/1.3 var(--font-mono);
		letter-spacing: 0.14em;
		text-transform: uppercase;
		color: var(--ink-3);
		padding: 4px 0 6px;
	}

	.reminder-header--fired {
		margin-top: 6px;
		padding-top: 10px;
		border-top: 1px solid var(--hairline);
		color: #FFB020;
	}

	.reminder-empty {
		font-size: 12px;
		color: var(--ink-3);
		padding: 6px 0 8px;
	}

	.reminder-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
	}

	.reminder-item {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		padding: 7px 0;
		border-bottom: 1px dashed var(--hairline);
	}

	.reminder-item:last-child {
		border-bottom: 0;
	}

	.reminder-text {
		display: flex;
		flex-direction: column;
		gap: 0;
		min-width: 0;
		flex: 1;
	}

	.reminder-content {
		font-size: 12.5px;
		color: var(--text-primary);
		font-weight: 500;
		overflow-wrap: anywhere;
	}

	.reminder-time {
		font-family: var(--font-mono);
		font-size: 10px;
		color: var(--ink-3);
		margin-top: 2px;
	}

	.reminder-item--fired .reminder-time {
		color: #FFB020;
	}

	.reminder-delete {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 24px;
		height: 24px;
		padding: 0;
		flex-shrink: 0;
		background: transparent;
		border: 1px solid transparent;
		color: var(--ink-2);
		box-shadow: none;
	}

	.reminder-delete:hover {
		color: var(--ink);
	}
</style>
