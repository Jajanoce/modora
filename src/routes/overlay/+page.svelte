<script lang="ts">
	import ScreenWakeLock from '$lib/components/display/ScreenWakeLock.svelte';
	import WakeLockIndicator from '$lib/components/display/WakeLockIndicator.svelte';
	import VrmScene from '$lib/components/vrm/VrmScene.svelte';
	import { pop } from '$lib/utils/motion';
	import McpConfirmDialog from '$lib/components/mcp/McpConfirmDialog.svelte';
	import SpeechBubble from '$lib/components/chat/SpeechBubble.svelte';
	import { shouldSuppress } from '$lib/stores/mod-host-logic';
	import { modHostStore } from '$lib/stores/mod-host.svelte';
	import FloatingChatIcon from '$lib/components/overlay/FloatingChatIcon.svelte';
	import QuickChatPopover from '$lib/components/overlay/QuickChatPopover.svelte';
	import FloatingMicButton from '$lib/components/overlay/FloatingMicButton.svelte';
	import HotkeyHandler from '$lib/components/overlay/HotkeyHandler.svelte';
	import CompanionStats from '$lib/components/ui/CompanionStats.svelte';
	import { goto } from '$app/navigation';
	import { onMount, tick } from 'svelte';
	import CameraSettingsPanel from '$lib/components/ui/CameraSettingsPanel.svelte';
	import FloatingStatIndicators from '$lib/components/ui/FloatingStatIndicators.svelte';
	import { EventScene } from '$lib/components/events';
	import { Icon } from '$lib/components/ui';
	import Toasts from '$lib/components/ui/Toasts.svelte';
	import { vrmStore } from '$lib/stores/vrm.svelte';
	import { chatStore } from '$lib/stores/chat.svelte';
	import { chatHintStore } from '$lib/stores/chat-hint.svelte';
	import { ttsStore } from '$lib/stores/tts.svelte';
	import { settingsStore } from '$lib/stores/settings.svelte';
	import { modulesStore } from '$lib/stores/modules.svelte';
	import { personaStore } from '$lib/stores/persona.svelte';
	import { overlayStore } from '$lib/stores/overlay.svelte';
	import { displayStore } from '$lib/stores/display.svelte';
	import { setOverlayNoBlur } from '$lib/services/overlay-blur';
	import { createOverlayAutoHide, type AutoHideState, type OverlayAutoHide } from './overlay-autohide';
	import { isTauri, startDragging } from '$lib/services/platform';
	import { createTwoStepConfirm } from '$lib/services/platform/quit-app';
	import { DEFAULT_SETTINGS_PATH, OPEN_SETTINGS_EVENT } from '$lib/services/platform/settings-nav';
	import {
		companionConversationFlags,
		connectCompanionConversation,
		sendCompanionMessage,
		type SendCompanionMessageOptions
	} from '$lib/services/chat/companion-chat';
	import { type ThinkingPhase } from '$lib/services/chat/chat-phase';
	import { type PreparedImage } from '$lib/services/storage/keepsakes';
	import { STORAGE_INVENTORY } from '$lib/db/storage-inventory';
	import { startCompanionSession } from '$lib/services/session/companion-session';
	import { createEventSession } from '$lib/services/session/event-session.svelte';

	let latestResponse = $state('');
	let isTyping = $state(false);
	let thinkingPhase = $state<ThinkingPhase>('thinking');
	// The docked bubble is rendered unconditionally; its content condition is the
	// same one SpeechBubble checks internally. The projection can only hide it.
	const suppressBubble = $derived(
		shouldSuppress(modHostStore.projection, Boolean(latestResponse || isTyping))
	);
	const events = createEventSession();

	let showCamera = $state(false);
	let windowError = $state('');
	let positionLocked = $state(false);
	let railCollapsed = $state(false);
	let autohide = $state<AutoHideState>({ enabled: false, focused: true, phase: 'idle', stage: 0 });
	let autohideController: OverlayAutoHide | undefined;

	const chatExpanded = $derived(overlayStore.chatExpanded);

	// Surface TTS playback failures through the same hint BottomChatBar raises
	// in the main window, so the overlay keeps the existing error feedback.
	$effect(() => {
		if (ttsStore.lastError) chatHintStore.showHint(ttsStore.lastError);
	});

	// --- Overlay window sizing & lock ---
	const SIZE_KEY = STORAGE_INVENTORY.localStorage.overlaySize;
	const LOCK_KEY = STORAGE_INVENTORY.localStorage.overlayLocked;

	// Restore lock preference and last window size
	$effect(() => {
		positionLocked = localStorage.getItem(LOCK_KEY) === 'true';
		if (!isTauri()) return;
		const saved = localStorage.getItem(SIZE_KEY);
		if (saved) {
			(async () => {
				try {
					const { w, h } = JSON.parse(saved);
					const { getCurrentWindow, LogicalSize } = await import('@tauri-apps/api/window');
					await getCurrentWindow().setSize(new LogicalSize(w, h));
				} catch (e) {
					console.error('Failed to restore overlay size:', e);
				}
			})();
		}
	});

	function toggleLock() {
		positionLocked = !positionLocked;
		localStorage.setItem(LOCK_KEY, String(positionLocked));
	}

	// Top-left corner-tab drag resize: the window stays anchored at its
	// bottom-right, so growing means moving the origin up/left while the size
	// increases. Pointer deltas are in logical px, same unit as Tauri's
	// Logical* types, so the math is direct.
	let resizing = false;
	let resizeStart = { x: 0, y: 0, w: 0, h: 0, wx: 0, wy: 0 };
	let lastRequested = { w: 0, h: 0, x: 0, y: 0 };
	let resizeRaf = 0;

	async function onResizeStart(e: PointerEvent) {
		if (!isTauri()) return;
		e.preventDefault();
		e.stopPropagation();
		// Capture so pointermove keeps firing when the cursor leaves the window
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
		resizeStart = { x: e.screenX, y: e.screenY, w: window.innerWidth, h: window.innerHeight, wx: 0, wy: 0 };
		try {
			const { getCurrentWindow } = await import('@tauri-apps/api/window');
			const win = getCurrentWindow();
			const pos = await win.outerPosition();
			const scale = await win.scaleFactor();
			resizeStart.wx = pos.x / scale;
			resizeStart.wy = pos.y / scale;
			resizing = true;
		} catch (err) {
			console.error('Failed to start overlay resize:', err);
		}
	}

	function onResizeMove(e: PointerEvent) {
		if (!resizing) return;
		const w = Math.min(900, Math.max(280, resizeStart.w - (e.screenX - resizeStart.x)));
		const h = Math.min(1400, Math.max(380, resizeStart.h - (e.screenY - resizeStart.y)));
		// Re-derive the origin from the clamped size so the bottom-right corner
		// never drifts, even at the size limits
		lastRequested = {
			w,
			h,
			x: resizeStart.wx + (resizeStart.w - w),
			y: resizeStart.wy + (resizeStart.h - h)
		};
		// Coalesce to one window update per frame
		if (resizeRaf) return;
		resizeRaf = requestAnimationFrame(async () => {
			resizeRaf = 0;
			try {
				const { getCurrentWindow, LogicalSize, LogicalPosition } = await import(
					'@tauri-apps/api/window'
				);
				const win = getCurrentWindow();
				await win.setSize(new LogicalSize(lastRequested.w, lastRequested.h));
				await win.setPosition(new LogicalPosition(lastRequested.x, lastRequested.y));
			} catch (err) {
				console.error('Failed to resize overlay:', err);
			}
		});
	}

	function onResizeEnd() {
		if (!resizing) return;
		resizing = false;
		if (lastRequested.w > 0) {
			localStorage.setItem(SIZE_KEY, JSON.stringify({ w: lastRequested.w, h: lastRequested.h }));
		}
	}

	onMount(() =>
		startCompanionSession({
			send: (content, options) => handleSend(content, [], options),
			onEvent: events.open
		})
	);

	// Read-only projection (ADR-001): the overlay never mutates or lists mod state.
	onMount(() => modHostStore.start());

	const BLUR_RETRY_MS = 400;

	// Apply the saved blur on mount (retry once if not mapped yet) and on focus,
	// since hide/show can remap the overlay window under a new Hyprland address.
	onMount(() => {
		let disposed = false;
		let retryTimer: ReturnType<typeof setTimeout> | undefined;
		let unlisten: (() => void) | undefined;
		const apply = async (retry: boolean) => {
			if (disposed) return;
			const applied = await setOverlayNoBlur(displayStore.disableBackgroundBlur);
			if (!applied && retry && isTauri() && !disposed)
				retryTimer = setTimeout(() => void apply(false), BLUR_RETRY_MS);
		};
		void apply(true);
		if (isTauri()) void import('@tauri-apps/api/window').then(async ({ getCurrentWindow }) => {
			const stop = await getCurrentWindow().onFocusChanged(({ payload }) => { if (payload) void apply(false); });
			if (disposed) stop(); else unlisten = stop;
		}).catch((error) => console.warn('[overlay-blur] focus listener unavailable', error));
		return () => { disposed = true; if (retryTimer) clearTimeout(retryTimer); void unlisten?.(); };
	});

	// Auto-hide chrome follows real window focus (Tauri event plus browser fallback).
	onMount(() => {
		const controller = createOverlayAutoHide({
			enabled: displayStore.autoHideControls,
			focused: document.hasFocus(),
			reducedMotion: () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
			onChange: (state) => (autohide = state)
		});
		autohideController = controller;
		autohide = controller.getState();
		const onFocus = () => controller.setFocused(true), onBlur = () => controller.setFocused(false);
		window.addEventListener('focus', onFocus);
		window.addEventListener('blur', onBlur);
		let disposed = false;
		let unlisten: (() => void) | undefined;
		if (isTauri()) void import('@tauri-apps/api/window').then(async ({ getCurrentWindow }) => {
			const win = getCurrentWindow();
			const stop = await win.onFocusChanged(({ payload }) => controller.setFocused(payload));
			if (disposed) stop(); else unlisten = stop;
			try {
				const focusProbe = controller.beginFocusProbe();
				const focused = await win.isFocused();
				if (!disposed && typeof focused === 'boolean') controller.applyFocusProbe(focusProbe, focused);
			} catch { /* focus events remain authoritative */ }
		}).catch((error) => console.warn('[overlay-autohide] focus listener unavailable', error));
		return () => {
			disposed = true;
			window.removeEventListener('focus', onFocus);
			window.removeEventListener('blur', onBlur);
			void unlisten?.();
			controller.dispose();
			autohideController = undefined;
		};
	});
	$effect(() => {
		const enabled = displayStore.autoHideControls;
		autohideController?.setEnabled(enabled);
	});

	// The host routes Wake Word intents to the active chat window; this window
	// also reports its own TTS/confirmation flags for the host suppression guard.
	let modConversation = $state.raw<ReturnType<typeof connectCompanionConversation>>();
	onMount(() => {
		const conversation = connectCompanionConversation(
			isTauri(),
			(text) => handleSend(text)
		);
		modConversation = conversation;
		return () => conversation.dispose();
	});
	$effect(() => {
		modConversation?.update(companionConversationFlags());
	});

	// Handle drag for Tauri window
	function handleDragStart(e: MouseEvent) {
		if (isTauri() && !positionLocked && !resizing) {
			startDragging();
		}
	}

	// Quit the whole app from the floating avatar: two clicks so a stray click on this small
	// window cannot end the app (INC-EXIT-001)
	let quitArmed = $state(false);
	const quitConfirm = createTwoStepConfirm(
		async () => {
			const { quitAppFromUi } = await import('$lib/services/platform/quit-app-ui');
			if (!(await quitAppFromUi())) windowError = 'Could not quit the app. Try again.';
		},
		(armed) => (quitArmed = armed)
	);

	// Open Settings in the main window while the floating avatar stays visible
	// (INC-OVERLAY-SETTINGS-001). Unlike exitToMain this never hides the overlay.
	async function openSettingsKeepOverlay(path: string = DEFAULT_SETTINGS_PATH) {
		windowError = '';
		if (!isTauri()) { await goto(path); return; }
		try {
			const { getAllWindows } = await import('@tauri-apps/api/window');
			const mainWindow = (await getAllWindows()).find((w) => w.label === 'main');
			if (!mainWindow) {
				windowError = 'The main window is unavailable. Your companion is still here.';
				return;
			}
			await mainWindow.show();
			await mainWindow.setFocus();
			await mainWindow.emitTo('main', OPEN_SETTINGS_EVENT, { path });
		} catch (e) {
			windowError = 'Could not open Settings. Try again.';
			console.error('Failed to open Settings from the overlay:', e);
		}
	}

	// Exit overlay and return to main window
	async function exitToMain(openSettings = false) {
		windowError = '';
		if (!isTauri()) { await goto(openSettings ? '/app/settings/persona?view=state' : '/app'); return; }
		try {
			const { getCurrentWindow, getAllWindows } = await import('@tauri-apps/api/window');

			const windows = await getAllWindows();
			const mainWindow = windows.find(w => w.label === 'main');

			if (!mainWindow) {
				// Main window was closed — don't hide overlay or user loses the app
				windowError = 'The main window is unavailable. Your companion is still here.';
				return;
			}

			await mainWindow.show();
			await mainWindow.setFocus();
			if (openSettings) await mainWindow.emitTo('main', 'modora-open-character-settings');

			const overlay = getCurrentWindow();
			await overlay.hide();
		} catch (e) {
			windowError = 'Could not open the main window. Try again.';
			console.error('Failed to exit overlay:', e);
		}
	}


	// Send a message through the shared companion pipeline. The overlay collapses
	// its chat on send and has no image path.
	async function handleSend(
		content: string,
		images: PreparedImage[] = [],
		options?: SendCompanionMessageOptions
	) {
		await sendCompanionMessage(content, images, {
			setTyping: (v) => (isTyping = v),
			setLatestResponse: (v) => (latestResponse = v),
			setActiveEvent: events.open,
			setPhase: (p) => (thinkingPhase = p),
			beforeStream: () => overlayStore.setChatExpanded(false)
		}, options);
	}

	function handleBubbleHide() {
		latestResponse = '';
	}

	function handleCharacterClick() {
		overlayStore.activate();
	}

	async function closeQuickChat() { overlayStore.setChatExpanded(false); await tick(); document.querySelector<HTMLButtonElement>('button[aria-label="Open chat"]')?.focus(); }
</script>

<svelte:window onkeydown={async event => {
	if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
	if ((event.target as HTMLElement).closest('[role="dialog"], [role="menu"], [role="listbox"]')) return;
	if (showCamera) { event.preventDefault(); showCamera = false; await tick(); document.querySelector<HTMLButtonElement>('[aria-label="Camera settings"]')?.focus(); }
	else if (chatExpanded) { event.preventDefault(); overlayStore.setChatExpanded(false); await tick(); document.querySelector<HTMLButtonElement>('[aria-label="Open chat"]')?.focus(); }
}} />
<ScreenWakeLock />
<McpConfirmDialog />
<div class="overlay-wake-status"><WakeLockIndicator companion /></div>
<div class="overlay-container" data-autohide={autohide.enabled ? 'on' : 'off'} data-focus={autohide.focused ? 'focused' : 'blurred'} data-phase={autohide.phase === 'idle' ? undefined : autohide.phase} data-stage={autohide.stage ? String(autohide.stage) : undefined}>
	<!-- VRM Scene (fills the overlay) - locked to prevent rotation when dragging -->
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div class="scene-container" onmousedown={handleDragStart}>
		<VrmScene overlay={true} locked={true} />
	</div>

	<!-- Hover chrome: outline and corner resize tab -->
	<div class="overlay-frame"></div>
	{#if isTauri()}
		<div class="resize-slot">
		<div
			class="resize-tab"
			onpointerdown={onResizeStart}
			onpointermove={onResizeMove}
			onpointerup={onResizeEnd}
			onpointercancel={onResizeEnd}
			role="separator"
			aria-label="Resize overlay"
			title="Drag to resize"
		></div>
		</div>
	{/if}

	<!-- Control rail (revealed on hover) -->
	<div class="overlay-rail" class:overlay-rail-collapsed={railCollapsed}>
		<div class="rail-slot">
		<button
			class="z-btn rail-btn rail-toggle"
			onclick={() => (railCollapsed = !railCollapsed)}
			aria-controls="overlay-rail-group"
			aria-expanded={!railCollapsed}
			aria-label={railCollapsed ? 'Expand bar' : 'Collapse bar'}
			title={railCollapsed ? 'Expand bar' : 'Collapse bar'}
		>
			<Icon name={railCollapsed ? 'chevron-right' : 'chevron-left'} size={16} />
		</button>
		</div>
		<div class="overlay-rail-group" id="overlay-rail-group">
			<div class="rail-slot">
			<button class="z-btn rail-btn" onclick={() => exitToMain()} aria-label="Exit to main app" title="Back to app">
				<Icon name="external-link" size={16} />
			</button>
			</div>
			<div class="rail-slot">
			<button
				class="z-btn rail-btn"
				onclick={() => openSettingsKeepOverlay()}
				aria-label="Open Settings, keep avatar visible"
				title="Settings (avatar stays)"
			>
				<Icon name="settings" size={16} />
			</button>
			</div>
			<div class="rail-slot">
			<button
				class="z-btn rail-btn"
				class:rail-btn-active={showCamera}
				onclick={() => (showCamera = !showCamera)}
				aria-label="Camera settings" aria-expanded={showCamera}
				title="Camera"
			>
				<Icon name="video" size={16} />
			</button>
			</div>
			<div class="rail-slot">
			<button
				class="z-btn rail-btn"
				class:rail-btn-active={positionLocked}
				onclick={toggleLock}
				aria-pressed={positionLocked}
				aria-label={positionLocked ? 'Unlock position' : 'Lock position'}
				title={positionLocked ? 'Position locked' : 'Lock position'}
			>
				<Icon name={positionLocked ? 'lock' : 'lock-open'} size={16} />
			</button>
			</div>
			{#if isTauri()}
				<div class="rail-slot">
				<button
					class="z-btn rail-btn"
					class:rail-btn-danger={quitArmed}
					onclick={() => quitConfirm.request()}
					onblur={() => quitConfirm.cancel()}
					aria-label={quitArmed ? 'Click again to quit Modora' : 'Quit Modora'}
					title={quitArmed ? 'Click again to quit' : 'Quit Modora'}
				>
					<Icon name="power" size={16} />
				</button>
				</div>
			{/if}
		</div>
	</div>

	{#if showCamera}
		<div class="overlay-camera-anchor">
			<CameraSettingsPanel profile="overlay" onclose={() => (showCamera = false)} />
		</div>
	{/if}

	<!-- Speech Bubble: docked as a dialog box — the window moves around, so a
	     head-tracking bubble is unreadable in overlay mode -->
	<SpeechBubble
		message={latestResponse}
		suppressed={suppressBubble}
		isTyping={isTyping}
		phase={thinkingPhase}
		onHide={handleBubbleHide}
		docked
	/>

	<!-- Floating stat change indicators -->
	<FloatingStatIndicators />

	<!-- Bottom dock (model/character selector + mic + quick chat) -->
	<div class="chat-controls">
		<div class="chat-controls-face">
		<CompanionStats onOpenSettings={() => openSettingsKeepOverlay('/app/settings/persona?view=state')} />
		<FloatingMicButton onTranscript={handleSend} />
		<FloatingChatIcon />
		</div>
	</div>

	<!-- Quick chat popover above the dock -->
	{#if chatExpanded}
		<div class="chat-bar-container" out:pop={{ base: 'translateX(-50%)', y: 10, duration: 180 }}>
			<QuickChatPopover onSend={handleSend} disabled={chatStore.isLoading} onClose={closeQuickChat} />
		</div>
	{/if}

	{#if windowError}<div class="window-error" role="alert"><span>{windowError}</span><button class="z-btn z-btn--small" aria-label="Dismiss window error" onclick={() => windowError = ''}><Icon name="x" size={14} /></button></div>{/if}
	<Toasts placement="bottom" />

	<!-- Event Scene Overlay -->
	{#if events.activeEvent?.scene}
		<EventScene
			scene={events.generatedScene ?? events.activeEvent.scene}
			pending={events.pending}
			eventName={events.activeEvent.name}
			eventType={events.activeEvent.type}
			companionName={personaStore.activeCard.name}
			overlay={true}
			onComplete={events.complete}
			onClose={events.close}
		/>
	{/if}

	<!-- Global hotkey handler (Tauri only) -->
	<HotkeyHandler onSendMessage={handleSend} />
</div>

<style>
	.overlay-container {
		position: relative;
		width: 100%;
		height: 100%;
		background: transparent;
	}

	.scene-container {
		position: absolute;
		inset: 0;
		cursor: grab;
	}

	.scene-container:active {
		cursor: grabbing;
	}

	/* The outline reveals the window bounds without veiling the avatar. */
	.overlay-frame {
		position: fixed;
		inset: 5px;
		border: 1px solid var(--z-ink);
		pointer-events: none;
		z-index: 45;
		box-shadow: 6px 6px 0 var(--z-shadow);
		opacity: 0;
		transition: opacity 0.2s ease;
	}

	/* Match the Night control edge used by the dock and camera panel. */
	:global(html.dark) .overlay-frame {
		border-color: var(--in-edge);
	}

	.overlay-container:hover .overlay-frame {
		opacity: 1;
	}

	/* Corner grab tab for resizing (top-left; the rail owns the top-right) */
	.resize-tab {
		position: fixed;
		left: 8px;
		top: 8px;
		width: 26px;
		height: 26px;
		z-index: 55;
		cursor: nwse-resize;
		touch-action: none;
		border: 1px solid var(--z-ink);
		background: var(--z-paper);
		box-shadow: var(--z-shadow-raised);
		opacity: 0;
		transition: opacity 0.2s ease, background 0.15s ease;
	}

	.resize-tab::before {
		content: '';
		position: absolute;
		left: 6px;
		top: 6px;
		width: 10px;
		height: 10px;
		border-left: 2px solid var(--text-secondary);
		border-top: 2px solid var(--text-secondary);
	}

	.overlay-container:hover .resize-tab {
		opacity: 1;
	}

	.resize-tab:hover {
		opacity: 1;
		background: var(--z-hi);
	}

	/* Night overlay buttons use the same --in-edge border as the dock controls. */
	:global(html.dark) .resize-tab {
		border-color: var(--in-edge);
	}

	/* Control rail: collapse + exit / settings / camera / lock / quit, revealed on hover */
	.overlay-rail {
		position: fixed;
		top: 12px;
		right: 14px;
		z-index: 50;
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		gap: 8px;
		padding: 0 3px 3px 0;
	}

	.overlay-rail-group {
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		gap: 8px;
	}

	.overlay-rail-collapsed .overlay-rail-group {
		display: none;
	}

	.rail-btn {
		width: 30px;
		height: 30px;
		padding: 0;
		border-width: 1px;
		opacity: 0;
		pointer-events: none;
		transition: opacity 0.15s ease, transform 80ms ease-out, box-shadow 80ms ease-out;
	}

	/* Night overlay buttons use the same --in-edge border as the dock controls. */
	:global(html.dark) .rail-btn:not(.rail-btn-danger):not(:hover) {
		border-color: var(--in-edge);
	}

	.rail-btn :global(svg) {
		width: 16px;
		height: 16px;
	}

	.overlay-container:hover .rail-btn, .overlay-rail:focus-within .rail-btn,
	.rail-btn:focus-visible {
		opacity: 1;
		pointer-events: auto;
	}

	/* Armed quit confirmation stays visible until it expires or is confirmed */
	.rail-btn-danger,
	.overlay-container:hover .rail-btn-danger {
		opacity: 1;
		pointer-events: auto;
		background: var(--color-error-bg);
		color: var(--color-error-text);
		border-color: currentColor;
	}

	/* Active states (camera panel open, position locked) stay visible */
	.rail-btn-active,
	.overlay-container:hover .rail-btn-active {
		opacity: 1;
		pointer-events: auto;
		background: var(--z-hi);
		color: var(--color-signal-text);
	}

	.rail-btn:hover:not(.rail-btn-danger) {
		background: var(--color-signal);
		border-color: var(--color-signal);
		color: var(--color-on-signal);
	}

	.overlay-camera-anchor { position: fixed; top: 14px; right: 56px; z-index: 62; width: min(296px, calc(100vw - 80px)); max-height: calc(100vh - 28px); overflow: auto; }

	.chat-controls {
		position: fixed;
		bottom: 18px;
		left: 50%;
		transform: translateX(-50%);
		z-index: 40;
		display: flex;
		gap: 6px;
		align-items: center;
		max-width: calc(100% - 24px);
		padding: 6px;
		background: var(--l2);
		border: 1px solid var(--edge);
		box-shadow: var(--sh-card);
	}

	.chat-controls :global(.companion-stats-trigger) {
		height: 30px;
		min-height: 30px;
		padding: 0 10px;
		gap: 8px;
		background: var(--l3);
		border: 1px solid var(--in-edge);
		color: var(--ink);
		box-shadow: none;
		font: 700 10.5px/1 var(--font-display);
		letter-spacing: 0.04em;
	}

	.chat-controls :global(.companion-stats-trigger:hover) {
		background: var(--l4);
		color: var(--ink);
	}

	.chat-controls :global(.companion-stats-trigger[data-state='open']) {
		background: var(--color-action);
		color: var(--color-on-action);
	}

	.chat-controls :global(.companion-stats-trigger .z-chip__indicator) {
		width: 8px;
		height: 8px;
		border: 1px solid var(--ink-2);
	}

	.chat-controls :global(.companion-stats-trigger > svg) {
		width: 11px;
		height: 11px;
	}

	.chat-bar-container {
		position: fixed;
		bottom: 82px;
		left: 50%;
		transform: translateX(-50%);
		width: min(380px, calc(100% - 40px));
		z-index: 35;
		animation: slideUp 0.2s ease-out;
	}

	/* V3.2 paper card inside the overlay anchor; shared component keeps its markup. */
	:global(html:has(.overlay-app) .overlay-container .overlay-camera-anchor .camera-panel) { width: 100%; max-height: none; overflow: visible; border: 1px solid var(--edge); border-radius: 0; background: var(--l2); box-shadow: var(--sh-card); backdrop-filter: none; -webkit-backdrop-filter: none; }

	/* V3.2 docked speech bubble: centered above the dock with a square tail. */
	:global(html:has(.overlay-app) .overlay-container .speech-bubble-container.docked) { bottom: 112px; max-width: min(340px, 86vw); }
	:global(html:has(.overlay-app) .overlay-container .speech-bubble-container.docked .speech-bubble) { padding: 10px 14px; background: var(--l2); border: 1px solid var(--ink-2); border-radius: 0; box-shadow: var(--sh-card); font-size: 13px; line-height: 1.5; color: var(--ink); text-align: center; }
	:global(html:has(.overlay-app) .overlay-container .speech-bubble-container.docked .speech-bubble-content) { padding: 0; max-height: 150px; }
	:global(html:has(.overlay-app) .overlay-container .speech-bubble-container.docked .bubble-tail-down) { left: 50%; bottom: -7px; width: 12px; height: 12px; background: var(--l2); border: 0; border-right: 1px solid var(--ink-2); border-bottom: 1px solid var(--ink-2); transform: translateX(-50%) rotate(45deg); }

	@keyframes slideUp {
		from {
			opacity: 0;
			transform: translateX(-50%) translateY(10px);
		}
		to {
			opacity: 1;
			transform: translateX(-50%) translateY(0);
		}
	}

	.overlay-wake-status { position: fixed; top: 46px; left: 16px; z-index: 5; }
	.window-error { position: fixed; top: 12px; left: 12px; right: 64px; padding: 10px; display: flex; align-items: center; gap: 8px; background: var(--color-error-bg); border: var(--z-stroke-width) solid var(--color-error-text); color: var(--color-error-text); box-shadow: var(--z-shadow-raised); font-size: 13px; z-index: 100; }
	/* Auto-hide "shadow decoupling" layers: wireframe (::before), plate (::after), solid face. */
	.resize-slot { position: fixed; left: 8px; top: 8px; width: 26px; height: 26px; z-index: 55; pointer-events: none; }
	.rail-slot { position: relative; display: flex; flex: none; isolation: isolate; pointer-events: none; --ah-delay: 0ms; --ah-plate: 3px; }
	.overlay-rail-group > .rail-slot:nth-child(2) { --ah-delay: 8ms; }
	.overlay-rail-group > .rail-slot:nth-child(3) { --ah-delay: 16ms; }
	.overlay-rail-group > .rail-slot:nth-child(4) { --ah-delay: 24ms; }
	.overlay-rail-group > .rail-slot:nth-child(5) { --ah-delay: 32ms; }
	.overlay-rail-group > .rail-slot:nth-child(6) { --ah-delay: 40ms; }
	.resize-slot::before, .resize-slot::after, .rail-slot::before, .rail-slot::after,
	.chat-controls::before, .chat-controls::after, .overlay-frame::before, .overlay-frame::after { content: ''; position: absolute; inset: 0; pointer-events: none; opacity: 0; z-index: 0; }
	.overlay-frame::before, .overlay-frame::after { inset: -1px; }
	.resize-slot::before, .rail-slot::before, .chat-controls::before, .overlay-frame::before { border: 1px solid var(--z-ink); z-index: 2; }
	.chat-controls::before { border-color: var(--edge); }
	:global(html.dark) .resize-slot::before, :global(html.dark) .rail-slot::before, :global(html.dark) .overlay-frame::before { border-color: var(--in-edge); }
	.resize-slot::after, .rail-slot::after, .chat-controls::after { background: var(--plate); box-shadow: 1px 1px 0 0 var(--seam); }
	.resize-slot::after, .rail-slot::after { transform: translate(var(--ah-plate), var(--ah-plate)); }
	.chat-controls::after { --ah-plate: 5px; transform: translate(5px, 5px); }
	.overlay-frame::after { background: transparent; border: 1px solid var(--z-shadow); transform: translate(6px, 6px); }
	.chat-controls-face { display: flex; align-items: center; gap: 6px; min-width: 0; }
	.overlay-container[data-autohide='on'] .chat-controls { padding: 0; border-width: 0; background: transparent; box-shadow: none; }
	.overlay-container[data-autohide='on'] .chat-controls-face { position: relative; z-index: 1; padding: 6px; border: 1px solid var(--edge); background: var(--l2); box-shadow: var(--sh-card); }
	.overlay-container[data-autohide='on'] .rail-slot > .rail-btn { position: relative; z-index: 1; }
	.overlay-container[data-autohide='on'][data-focus='focused']:not([data-phase]) .overlay-frame, .overlay-container[data-autohide='on'][data-focus='focused']:not([data-phase]) .resize-tab, .overlay-container[data-autohide='on'][data-focus='focused']:not([data-phase]) .rail-slot > .rail-btn,
	.overlay-container[data-autohide='on'][data-focus='focused']:not([data-phase]) .chat-controls { opacity: 1; }
	.overlay-container[data-autohide='on'][data-focus='focused']:not([data-phase]) .resize-tab, .overlay-container[data-autohide='on'][data-focus='focused']:not([data-phase]) .rail-slot > .rail-btn,
	.overlay-container[data-autohide='on'][data-focus='focused']:not([data-phase]) .chat-controls { pointer-events: auto; }
	.overlay-container[data-autohide='on'][data-focus='blurred'] .resize-tab, .overlay-container[data-autohide='on'][data-focus='blurred'] .rail-slot, .overlay-container[data-autohide='on'][data-focus='blurred'] .rail-slot > .rail-btn,
	.overlay-container[data-autohide='on'][data-focus='blurred'] .chat-controls { pointer-events: none; }
	.overlay-container[data-autohide='on'][data-focus='blurred']:not([data-phase]) .overlay-frame,
	.overlay-container[data-autohide='on'][data-focus='blurred']:not([data-phase]) .chat-controls { opacity: 0; }
	.overlay-container[data-autohide='on'][data-focus='blurred']:not([data-phase]) .resize-tab, .overlay-container[data-autohide='on'][data-phase='leaving'] .resize-tab,
	.overlay-container[data-autohide='on'][data-phase='entering'][data-stage='1'] .resize-tab { transform: translate(-14px, -14px); opacity: 0; }
	.overlay-container[data-autohide='on'][data-focus='blurred']:not([data-phase]) .rail-slot > .rail-btn, .overlay-container[data-autohide='on'][data-phase='leaving'] .rail-slot > .rail-btn,
	.overlay-container[data-autohide='on'][data-phase='entering'][data-stage='1'] .rail-slot > .rail-btn { transform: translate(16px, 0); opacity: 0; }
	.overlay-container[data-autohide='on'][data-focus='blurred']:not([data-phase]) .chat-controls-face, .overlay-container[data-autohide='on'][data-phase='leaving'] .chat-controls-face,
	.overlay-container[data-autohide='on'][data-phase='entering'][data-stage='1'] .chat-controls-face { transform: translateY(16px); opacity: 0; }
	.overlay-container[data-autohide='on'][data-phase='leaving'][data-stage='1'] .resize-tab { transition: transform 160ms ease-out, opacity 160ms ease-out; }
	.overlay-container[data-autohide='on'][data-phase='leaving'][data-stage='1'] .rail-slot > .rail-btn { transition: transform 120ms ease-out var(--ah-delay), opacity 120ms ease-out var(--ah-delay); }
	.overlay-container[data-autohide='on'][data-phase='leaving'][data-stage='1'] .chat-controls-face { transition: transform 160ms ease-out, opacity 160ms ease-out; }
	.overlay-container[data-autohide='on'][data-phase='leaving'][data-stage='1'] .overlay-frame { opacity: 1; }
	.overlay-container[data-autohide='on'][data-phase='leaving'][data-stage='1'] .overlay-frame::before, .overlay-container[data-autohide='on'][data-phase='leaving'][data-stage='1'] .overlay-frame::after, .overlay-container[data-autohide='on'][data-phase='leaving'][data-stage='1'] :is(.resize-slot, .rail-slot, .chat-controls)::before,
	.overlay-container[data-autohide='on'][data-phase='leaving'][data-stage='1'] :is(.resize-slot, .rail-slot, .chat-controls)::after { opacity: 1; transition: none; }
	.overlay-container[data-autohide='on'][data-phase='leaving'][data-stage='2'] .overlay-frame { opacity: 0; transition: opacity 200ms ease-in; }
	.overlay-container[data-autohide='on'][data-phase='leaving'][data-stage='2'] .overlay-frame::before { opacity: 0; transition: opacity 200ms ease-in; }
	.overlay-container[data-autohide='on'][data-phase='leaving'][data-stage='2'] .overlay-frame::after { transform: translate(0, 0); opacity: 0; transition: transform 200ms ease-in, opacity 200ms ease-in; }
	.overlay-container[data-autohide='on'][data-phase='leaving'][data-stage='2'] :is(.resize-slot, .rail-slot, .chat-controls)::before { opacity: 0; transition: opacity 200ms ease-in; }
	.overlay-container[data-autohide='on'][data-phase='leaving'][data-stage='2'] :is(.resize-slot, .rail-slot, .chat-controls)::after { transform: translate(0, 0); opacity: 0; transition: transform 200ms ease-in, opacity 200ms ease-in; }
	.overlay-container[data-autohide='on'][data-phase='entering'][data-stage='1'] .overlay-frame { opacity: 1; transition: opacity 160ms ease-out; }
	.overlay-container[data-autohide='on'][data-phase='entering'][data-stage='1'] .overlay-frame::before,
	.overlay-container[data-autohide='on'][data-phase='entering'][data-stage='1'] .overlay-frame::after { opacity: 1; transition: opacity 160ms ease-out; }
	.overlay-container[data-autohide='on'][data-phase='entering'][data-stage='1'] .overlay-frame::after { transform: translate(6px, 6px); transition: transform 160ms ease-out, opacity 160ms ease-out; }
	.overlay-container[data-autohide='on'][data-phase='entering'][data-stage='1'] :is(.resize-slot, .rail-slot, .chat-controls)::before,
	.overlay-container[data-autohide='on'][data-phase='entering'][data-stage='1'] :is(.resize-slot, .rail-slot, .chat-controls)::after { opacity: 1; transition: opacity 160ms ease-out; }
	.overlay-container[data-autohide='on'][data-phase='entering'][data-stage='1'] :is(.resize-slot, .rail-slot, .chat-controls)::after { transform: translate(var(--ah-plate), var(--ah-plate)); transition: transform 160ms ease-out, opacity 160ms ease-out; }
	.overlay-container[data-autohide='on'][data-phase='entering'][data-stage='2'] .overlay-frame { opacity: 1; }
	.overlay-container[data-autohide='on'][data-phase='entering'][data-stage='2'] .overlay-frame::before,
	.overlay-container[data-autohide='on'][data-phase='entering'][data-stage='2'] .overlay-frame::after { opacity: 1; }
	.overlay-container[data-autohide='on'][data-phase='entering'][data-stage='2'] .resize-tab { transform: none; opacity: 1; transition: transform 200ms ease-out, opacity 200ms ease-out; }
	.overlay-container[data-autohide='on'][data-phase='entering'][data-stage='2'] .rail-slot > .rail-btn { transform: none; opacity: 1; transition: transform 160ms ease-out var(--ah-delay), opacity 160ms ease-out var(--ah-delay); }
	.overlay-container[data-autohide='on'][data-phase='entering'][data-stage='2'] .chat-controls-face { transform: none; opacity: 1; transition: transform 200ms ease-out, opacity 200ms ease-out; }
	.overlay-container[data-autohide='on'][data-phase='entering'][data-stage='2'] :is(.resize-slot, .rail-slot, .chat-controls)::before { opacity: 0; transition: opacity 200ms ease-out; }
	.overlay-container[data-autohide='on'][data-phase='entering'][data-stage='2'] :is(.resize-slot, .rail-slot, .chat-controls)::after { opacity: 1; }
	.overlay-container[data-autohide='on'][data-phase] .overlay-frame,
	.overlay-container[data-autohide='on'][data-focus='blurred']:not([data-phase]) .overlay-frame { border-color: transparent; box-shadow: none; }
	.overlay-container[data-autohide='on'][data-phase='entering'][data-stage='1'] .resize-tab, .overlay-container[data-autohide='on'][data-phase='entering'][data-stage='1'] .rail-slot > .rail-btn,
	.overlay-container[data-autohide='on'][data-phase='entering'][data-stage='1'] .chat-controls { pointer-events: none; }
	.overlay-container[data-autohide='on'][data-phase='entering'][data-stage='2'] .resize-tab, .overlay-container[data-autohide='on'][data-phase='entering'][data-stage='2'] .rail-slot > .rail-btn,
	.overlay-container[data-autohide='on'][data-phase='entering'][data-stage='2'] .chat-controls { pointer-events: auto; }
	@media (hover: none), (pointer: coarse) { .rail-btn { opacity: 1; pointer-events: auto; width: 44px; height: 44px; } .overlay-camera-anchor { right: 68px; } }
	@media (prefers-reduced-motion: reduce) {
		.rail-btn, .overlay-frame, .resize-tab { transition: none; }
		.overlay-container[data-autohide='on'] :is(.overlay-frame, .resize-slot, .rail-slot, .resize-tab, .rail-btn, .chat-controls, .chat-controls-face), .overlay-container[data-autohide='on'] :is(.resize-slot, .rail-slot, .chat-controls, .overlay-frame)::before,
		.overlay-container[data-autohide='on'] :is(.resize-slot, .rail-slot, .chat-controls, .overlay-frame)::after { transition: none !important; }
		.chat-bar-container, .overlay-container .overlay-camera-anchor :global(.camera-panel) { animation: none; }
	}
</style>
