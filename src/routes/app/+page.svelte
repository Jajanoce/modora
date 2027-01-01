<script lang="ts">
	import WakeLockIndicator from '$lib/components/display/WakeLockIndicator.svelte';
	import VrmScene from '$lib/components/vrm/VrmScene.svelte';
	import ZStageArcs from '$lib/components/visual-identity/ZStageArcs.svelte';
	import FloatingStatIndicators from '$lib/components/ui/FloatingStatIndicators.svelte';
	import { TopRightButtons, InfoModal, Icon } from '$lib/components/ui';
	import ConfirmDialog from '$lib/components/ui/ConfirmDialog.svelte';
	import Toasts from '$lib/components/ui/Toasts.svelte';
	import BottomChatBar from '$lib/components/chat/BottomChatBar.svelte';
	import McpConfirmDialog from '$lib/components/mcp/McpConfirmDialog.svelte';
	import PhotoModeDock from '$lib/components/photomode/PhotoModeDock.svelte';
	import PhotoStrip from '$lib/components/photomode/PhotoStrip.svelte';
	import PhotoStickerLayer from '$lib/components/photomode/PhotoStickerLayer.svelte';
	import PhotoFramePreview from '$lib/components/photomode/PhotoFramePreview.svelte';
	import { photomodeStore, PHOTO_FILTERS } from '$lib/stores/photomode.svelte';
	import { backgroundToCss, MODORA_GRID, type SceneBackground } from '$lib/services/scene-backgrounds';

	// Live preview filter shared with the capture composite
	const photoFilterCss = $derived(
		photomodeStore.active && photomodeStore.filterId !== 'none'
			? PHOTO_FILTERS[photomodeStore.filterId].css
			: undefined
	);

	// The backdrop behind the (then transparent) GL canvas: a photo-mode
	// override wins while posing; otherwise the persistent scene background.
	const effectiveBackdrop = $derived.by((): SceneBackground | null => {
		if (photomodeStore.active && photomodeStore.background.type !== 'room') {
			return photomodeStore.background as SceneBackground;
		}
		if (displayStore.sceneBackground.type !== 'default') return displayStore.sceneBackground;
		return null;
	});
	// Legacy unset records still resolve to the Modora grid preset; S13 treats
	// both it and the Default preset as the stage's own default background.
	const defaultStageBackdrop = $derived(
		!effectiveBackdrop ||
			(effectiveBackdrop.type === 'pattern' && effectiveBackdrop.value === MODORA_GRID)
	);
	const backdropLayer = $derived(
		(photomodeStore.active || !defaultStageBackdrop) && effectiveBackdrop ? effectiveBackdrop : null
	);
	import SpeechBubble from '$lib/components/chat/SpeechBubble.svelte';
	import { fullAvatarView, type FullAvatarEntry } from '$lib/components/chat/last-message';
	import {
		AVATAR_STAGE_REFERENCE_EVENT,
		computeFullAvatarLayout,
		FULL_AVATAR_MIN_CARD_WIDTH,
		liveAvatarReferenceKey,
		sanitizeAvatarStageReference,
		type AvatarStageReference
	} from '$lib/components/chat/full-avatar-layout';
	import { expoOut } from 'svelte/easing';
	import type { TransitionConfig } from 'svelte/transition';
	import { renderMarkdown } from '$lib/components/chat/render-markdown';
	import ZChatLabel from '$lib/components/visual-identity/ZChatLabel.svelte';
	import { shouldSuppress } from '$lib/stores/mod-host-logic';
	import { modHostStore } from '$lib/stores/mod-host.svelte';
	import ChatWindow from '$lib/components/chat/ChatWindow.svelte';
	import { type ThinkingPhase } from '$lib/services/chat/chat-phase';
	import ThinkingImages from '$lib/components/chat/ThinkingImages.svelte';
	import Photoboard from '$lib/components/chat/Photoboard.svelte';
	import { EventScene } from '$lib/components/events';
	import { OnboardingModal } from '$lib/components/onboarding';
	import { goto } from '$app/navigation';
	import { localPath } from '$lib/config/links';
	import { vrmStore } from '$lib/stores/vrm.svelte';
	import { chatStore } from '$lib/stores/chat.svelte';
	import { modulesStore } from '$lib/stores/modules.svelte';
	import { characterStore } from '$lib/stores/character.svelte';
	import { personaStore } from '$lib/stores/persona.svelte';
	import { displayStore, type ChatWindowSplit } from '$lib/stores/display.svelte';
	import { startWaitTone, stopWaitTone, destroyWaitTone } from '$lib/utils/wait-tone';
	import { getLLMProvider } from '$lib/services/providers/registry';
	import { isLocalLLMProvider } from '$lib/services/providers/local-endpoints';
	import { settingsStore } from '$lib/stores/settings.svelte';
	import { onDestroy, onMount } from 'svelte';
	import {
		companionConversationFlags,
		connectCompanionConversation,
		sendCompanionMessage,
		type SendCompanionMessageOptions
	} from '$lib/services/chat/companion-chat';
	import { reminderStore } from '$lib/stores/reminders.svelte';
	import { type PreparedImage } from '$lib/services/storage/keepsakes';
	import { isTauri } from '$lib/services/platform';
	import { browser } from '$app/environment';
	import { fadeFast } from '$lib/utils/motion';
	import { startCompanionSession } from '$lib/services/session/companion-session';
	import { createEventSession } from '$lib/services/session/event-session.svelte';


	let canvasRef: HTMLCanvasElement | null = null;

	const events = createEventSession();

	// Info modal state
	let showInfoModal = $state(false);
	let showBoard = $state(false);
	let showClearConfirm = $state(false);
	// Her impression from the latest turn, attached to a kept photo as its note.
	let lastNewMemory: string | undefined;

	// Onboarding state
	let showOnboarding = $state(false);
	let onboardingDismissed = $state(false);

	// Speech bubble state
	let latestResponse = $state('');
	let dismissedBubbleId = $state<string | null>(null);
	let isTyping = $state(false);
	// What she's doing this turn, for the shimmer label
	let thinkingPhase = $state<ThinkingPhase>('thinking');
	// Typing dots visibility — delayed by typingIndicatorDelayMs
	let typingDotsVisible = $state(false);
	$effect(() => {
		if (!isTyping) {
			typingDotsVisible = false;
			return;
		}
		typingDotsVisible = false;
		const delay = displayStore.typingIndicatorDelayMs;
		if (delay <= 0) {
			typingDotsVisible = true;
			return;
		}
		const timer = setTimeout(() => {
			typingDotsVisible = true;
		}, delay);
		return () => clearTimeout(timer);
	});

	// Wait tone — starts/stops with typing dots
	$effect(() => {
		if (typingDotsVisible && displayStore.waitToneEnabled) {
			startWaitTone();
		} else {
			stopWaitTone();
		}
	});

	// T6a/S4a: Immersive hides every message box (Modora and user); only full
	// avatar keeps the latest-response bubble. The projection can only hide it.
	const showBubble = $derived(
		displayStore.chatDisplayMode === 'sidebar' && displayStore.chatWindowSplit === 'full'
	);
	// T6b/S4a(2)+L25 + Part 5 T2/L2 + Part 7 T1/S1: full avatar shows at most
	// the last three eligible messages, oldest above newest, selected read-only
	// from stored history: Modora left with typing dots, clean incremental
	// streaming text or the settled reply, user right.
	const turnInFlight = $derived(isTyping || chatStore.isLoading);
	const avatarEntries = $derived(
		fullAvatarView(chatStore.messages, { turnInFlight, isTyping, typingDotsVisible })
	);
	const hasModoraContent = $derived(
		avatarEntries.some(
			(entry) =>
				entry.kind === 'typing' ||
				((entry.kind === 'streaming' || entry.kind === 'reply') && entry.content.trim().length > 0)
		)
	);
	// A bubble with real content: non-empty text or a visible typing indicator, the
	// same condition that renders it natively. The projection can only hide one.
	const hasRealContent = $derived(Boolean(latestResponse || hasModoraContent));
	const suppressBubble = $derived(shouldSuppress(modHostStore.projection, hasRealContent));
	// Suppression and dismissal only filter Modora entries; the selection never
	// backfills an older archived message into the stack.
	const visibleAvatarEntries = $derived(
		showBubble
			? avatarEntries.filter(
					(entry) =>
						entry.kind === 'user' ||
						!(suppressBubble || (entry.id !== null && entry.id === dismissedBubbleId))
				)
			: []
	);
	let frameWidth = $state(0);
	let frameHeight = $state(0);
	let stackHeight = $state(0);
	let stackElement = $state<HTMLDivElement | null>(null);
	type StackExitBox = { left: number; top: number; width: number; height: number };
	const stackExitBoxes = new Map<string, StackExitBox>();
	let latestAvatarReference: AvatarStageReference | null = null;
	let frozenLiveReferenceKey = '';
	let cardMinWidths = $state({
		modora: FULL_AVATAR_MIN_CARD_WIDTH,
		user: FULL_AVATAR_MIN_CARD_WIDTH
	});

	function measureNaturalCardWidth(
		container: Element | null,
		cardSelector: string
	): number {
		if (!container || !container.parentElement) return FULL_AVATAR_MIN_CARD_WIDTH;
		const clone = container.cloneNode(true) as HTMLElement;
		clone.style.position = 'absolute';
		clone.style.left = '-10000px';
		clone.style.top = '0';
		clone.style.visibility = 'hidden';
		clone.style.pointerEvents = 'none';
		clone.style.width = 'max-content';
		clone.style.maxWidth = 'none';
		container.parentElement.appendChild(clone);
		const card = clone.matches(cardSelector) ? clone : clone.querySelector(cardSelector);
		const width = card ? card.getBoundingClientRect().width : 0;
		clone.remove();
		if (!Number.isFinite(width) || width <= 0) return FULL_AVATAR_MIN_CARD_WIDTH;
		return Math.min(FULL_AVATAR_MIN_CARD_WIDTH, width);
	}

	// L18: short single-line cards keep their intrinsic width; long cards use
	// the ~200px readable minimum. Measure off-flow so layout never constrains
	// before the natural width is known.
	$effect(() => {
		if (!browser) return;
		const entries = visibleAvatarEntries;
		const stack = stackElement;
		void entries
			.map((entry) => `${entry.kind}:${entry.content}`)
			.join('|');
		if (!stack || entries.length === 0) {
			if (
				cardMinWidths.modora !== FULL_AVATAR_MIN_CARD_WIDTH ||
				cardMinWidths.user !== FULL_AVATAR_MIN_CARD_WIDTH
			) {
				cardMinWidths = {
					modora: FULL_AVATAR_MIN_CARD_WIDTH,
					user: FULL_AVATAR_MIN_CARD_WIDTH
				};
			}
			return;
		}
		const modoraWidth = measureNaturalCardWidth(
			stack.querySelector('.full-avatar-entry--modora .speech-bubble-container'),
			'.speech-bubble'
		);
		const userWidth = measureNaturalCardWidth(
			stack.querySelector('.full-avatar-entry--user .full-avatar-user-message'),
			'.bubble'
		);
		if (modoraWidth !== cardMinWidths.modora || userWidth !== cardMinWidths.user) {
			cardMinWidths = { modora: modoraWidth, user: userWidth };
		}
	});

	function layoutFor(reference: AvatarStageReference | null, measuredStackHeight?: number) {
		if (!showBubble || visibleAvatarEntries.length === 0) return null;
		const width = frameWidth || (browser ? window.innerWidth : 0);
		const height = frameHeight || (browser ? window.innerHeight : 0);
		if (width <= 0 || height <= 0) return null;
		const liveHeight =
			measuredStackHeight ??
			(stackElement ? Math.max(stackHeight, stackElement.getBoundingClientRect().height) : stackHeight);
		return computeFullAvatarLayout({
			viewportWidth: width,
			viewportHeight: height,
			reference,
			modelKey: vrmStore.effectiveModelUrl ?? '',
			stackHeight: liveHeight,
			cardCount: visibleAvatarEntries.length,
			compact: width <= 760,
			avatarAbsent: !vrmStore.vrm && !vrmStore.isLoading,
			cardMinWidths: { modora: cardMinWidths.modora, user: cardMinWidths.user }
		});
	}

	function applyLayoutStyles(stack: HTMLDivElement, layout: NonNullable<ReturnType<typeof layoutFor>>) {
		stack.style.setProperty('--full-avatar-modora-right', `${layout.modoraRight}px`);
		stack.style.setProperty('--full-avatar-user-left', `${layout.userLeft}px`);
		stack.style.setProperty('--full-avatar-side-margin', `${layout.sideMargin}px`);
		stack.style.setProperty('--full-avatar-bottom', `${layout.bottom}px`);
		stack.style.setProperty('--full-avatar-card-max-height', `${layout.cardMaxHeight}px`);
		stack.style.setProperty('--full-avatar-row-gap', `${layout.rowGap}px`);
		stack.dataset.modoraAnchor = layout.modoraAnchor;
		stack.dataset.userAnchor = layout.userAnchor;
	}

	function applyLayout(reference: AvatarStageReference | null) {
		const stack = stackElement;
		let layout = layoutFor(reference);
		if (!stack || !layout) return;
		applyLayoutStyles(stack, layout);
		// Card width changes can re-wrap text and change the real stack height;
		// re-measure synchronously before paint so the chest band stays bounded.
		for (let pass = 0; pass < 3; pass += 1) {
			const measuredHeight = stack.getBoundingClientRect().height;
			const next = layoutFor(reference, measuredHeight);
			if (!next) break;
			const bandChanged = Math.abs(next.stackBottom - layout.stackBottom) > 0.01;
			layout = next;
			applyLayoutStyles(stack, layout);
			if (!bandChanged) break;
		}
	}

	// The Scene publishes one stable pose envelope per model/viewport/mode.
	// Freeze live card placement: ignore animation-driven reference updates with
	// the same viewport/model/band identity. Summary fixtures (no bands) remain
	// immediate for deterministic geometry tests.
	$effect(() => {
		if (!browser) return;
		const onReference = (event: Event) => {
			const reference = sanitizeAvatarStageReference((event as CustomEvent<unknown>).detail);
			if (!reference) return;
			const liveKey = liveAvatarReferenceKey(reference);
			if (liveKey !== null && liveKey === frozenLiveReferenceKey) return;
			latestAvatarReference = reference;
			frozenLiveReferenceKey = liveKey ?? '';
			applyLayout(latestAvatarReference);
		};
		window.addEventListener(AVATAR_STAGE_REFERENCE_EVENT, onReference);
		return () => window.removeEventListener(AVATAR_STAGE_REFERENCE_EVENT, onReference);
	});

	const avatarEntrySignature = $derived(visibleAvatarEntries.map((entry) => entry.key).join('|'));

	// S7/T4: capture each rendered entry's last visual box before the keyed stack
	// updates, so the evicted row can fade pinned there instead of staying in flow
	// or jumping when the flex column collapses to its final three rows.
	$effect.pre(() => {
		if (!browser) return;
		void avatarEntrySignature;
		const stack = stackElement;
		if (!stack) return;
		stackExitBoxes.clear();
		for (const node of stack.querySelectorAll<HTMLElement>('.full-avatar-entry')) {
			const key = node.dataset.entryKey;
			if (!key) continue;
			const rect = node.getBoundingClientRect();
			stackExitBoxes.set(key, {
				left: rect.left,
				top: rect.top,
				width: rect.width,
				height: rect.height
			});
		}
	});
	let lastViewportTrigger = '';
	let lastModelTrigger = '';
	let lastEntryTrigger = '';
	let lastShowBubbleTrigger = false;
	let lastLoadedVrm: unknown = null;

	// Re-apply the latest measured geometry only on discrete layout triggers:
	// resize, display mode entry/exit, avatar change or a new message entering
	// the stack. While frozen, animation frames never reach this path.
	$effect(() => {
		if (!browser) return;
		const viewportTrigger = `${frameWidth}x${frameHeight}`;
		const modelTrigger = vrmStore.effectiveModelUrl ?? '';
		const entryTrigger = avatarEntrySignature;
		const loadedVrm = vrmStore.vrm;
		const entryChanged = entryTrigger !== lastEntryTrigger;
		if (viewportTrigger !== lastViewportTrigger) {
			lastViewportTrigger = viewportTrigger;
			frozenLiveReferenceKey = '';
		}
		if (modelTrigger !== lastModelTrigger || loadedVrm !== lastLoadedVrm) {
			lastModelTrigger = modelTrigger;
			lastLoadedVrm = loadedVrm;
			latestAvatarReference = null;
			frozenLiveReferenceKey = '';
		}
		if (entryChanged) {
			lastEntryTrigger = entryTrigger;
			frozenLiveReferenceKey = '';
		}
		if (showBubble !== lastShowBubbleTrigger) {
			lastShowBubbleTrigger = showBubble;
			latestAvatarReference = null;
			frozenLiveReferenceKey = '';
		}
		void stackHeight;
		void visibleAvatarEntries.length;
		void stackElement;
		void cardMinWidths.modora;
		void cardMinWidths.user;
		if (!showBubble) return;
		applyLayout(latestAvatarReference);
		if (entryChanged) animateStackRise();
	});

	// Part 5 T1/S1+L11: route-local avatar-relative placement for the full-avatar
	// stack. The deterministic fallback renders before the first measurement.
	const fullAvatarLayout = $derived.by(() => layoutFor(null));

	const windowMode = $derived(displayStore.chatDisplayMode === 'sidebar');
	import { m } from '$lib/paraglide/messages';

	const dockedChat = $derived(windowMode && !photomodeStore.active);
	// S11: one split control cycles full avatar → 50/50 → 70/30 over the persisted split.
	const CHAT_LAYOUT_CLASS: Record<ChatWindowSplit, string> = {
		full: 'full',
		'50-50': 'balanced',
		'70-30': 'avatar'
	};
	const NEXT_CHAT_SPLIT: Record<ChatWindowSplit, ChatWindowSplit> = {
		full: '50-50',
		'50-50': '70-30',
		'70-30': 'full'
	};
	const chatLayout = $derived(CHAT_LAYOUT_CLASS[displayStore.chatWindowSplit]);
	const nextChatSplit = $derived(NEXT_CHAT_SPLIT[displayStore.chatWindowSplit]);
	// Accessible name states the state the next activation opens.
	const chatSplitLabel = $derived(
		displayStore.chatWindowSplit === 'full'
			? m.chat_layout_to_balanced()
			: displayStore.chatWindowSplit === '50-50'
				? m.chat_layout_to_avatar()
				: m.chat_layout_to_full()
	);
	// Full points toward where the panel opens; 50/50 and 70/30 point toward the avatar.
	// Both are mirrored when the chat is docked on the left.
	const chatSplitArrow = $derived(
		(displayStore.chatWindowSplit === 'full') !== (displayStore.sidebarPosition === 'left')
			? 'chevron-left'
			: 'chevron-right'
	);

	function cycleChatSplit() {
		displayStore.setChatWindowSplit(nextChatSplit);
	}
	// Images she's currently being shown, floated above her head while she thinks
	let thinkingImages = $state<{ id: string; url: string }[]>([]);

	// Photos go to the separate vision model when it's on, else the chat model
	const imageModule = $derived(modulesStore.isModuleEnabled('vision') ? 'vision' : 'consciousness');

	// Can the model that gets photos see them? Gates the "show" affordance. A
	// separate vision model that isn't set up yet stays enabled, so the send
	// fails with a pointer to settings instead of silently hiding.
	const visionCapable = $derived.by(() => {
		const { activeProvider, activeModel } = modulesStore.getModuleSettings(imageModule);
		if (imageModule === 'vision' && (!activeProvider || !activeModel)) return true;
		if (!activeProvider) return false;
		return settingsStore.resolveModelVision(activeProvider, activeModel).capable;
	});

	// Provider info for the one-time "where do photos go" disclosure.
	const imageProvider = $derived.by(() => {
		const provider = modulesStore.getModuleSettings(imageModule).activeProvider;
		return {
			label: getLLMProvider(provider)?.name ?? 'your AI provider',
			isLocal: provider ? isLocalLLMProvider(provider) : false
		};
	});

	// Check for first-run (onboarding). ?onboarding=1 force-opens it for testing
	// without resetting the companion.
	$effect(() => {
		if (characterStore.isReady && !onboardingDismissed) {
			const forced = browser && new URLSearchParams(window.location.search).has('onboarding');
			const { lastInteraction, totalInteractions } = characterStore.state;
			// Completion updates state before its save resolves. Let onComplete
			// close setup only after that save has finished.
			if (forced || (lastInteraction === null && totalInteractions === 0)) showOnboarding = true;
		}
	});

	onMount(() =>
		startCompanionSession({
			send: (content, options) => handleSend(content, [], options),
			onEvent: events.open
		})
	);

	// Read-only bubble projection (ADR-001): this window never mutates mod state.
	onMount(() => modHostStore.start());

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

	// Shown-image previews are blob: URLs (shared between the chat history and the
	// thinking overlay). Free them all when leaving the app so a long session's
	// images don't linger in memory.
	onDestroy(() => {
		for (const m of chatStore.messages) {
			for (const img of m.images ?? []) URL.revokeObjectURL(img.url);
		}
		for (const img of thinkingImages) URL.revokeObjectURL(img.url);
		stopWaitTone();
		destroyWaitTone();
	});


	// Send a message through the shared companion pipeline.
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
			onShownImages: (shown) => (thinkingImages = shown),
			onNewMemory: (m) => (lastNewMemory = m)
		}, options);
	}

	// Handle speech bubble hide
	function handleBubbleHide(entry: FullAvatarEntry) {
		latestResponse = '';
		dismissedBubbleId = entry.id;
	}

	function prefersReducedMotion() {
		return (
			typeof window !== 'undefined' &&
			window.matchMedia('(prefers-reduced-motion: reduce)').matches
		);
	}

	function baseRiseDuration() {
		return prefersReducedMotion() ? 0 : 240;
	}

	// S9/S11: rise existing rows only when the stack membership changes, not on
	// every streaming chunk or content-driven reflow. Svelte's animate:flip
	// restarted a WAAPI transform animation on every keyed each update; WebKitGTK
	// could skip painting the user card for a frame on those restarts.
	function animateStackRise() {
		const stack = stackElement;
		if (!stack || !browser) return;
		const duration = baseRiseDuration();
		if (duration <= 0) return;
		const steps = 18;
		const activeKeys = new Set(avatarEntrySignature.split('|'));
		for (const node of stack.querySelectorAll<HTMLElement>('.full-avatar-entry')) {
			if (node.inert) continue;
			const key = node.dataset.entryKey;
			if (!key || !activeKeys.has(key)) continue;
			const from = stackExitBoxes.get(key);
			if (!from) continue;
			for (const animation of node.getAnimations()) animation.cancel();
			const to = node.getBoundingClientRect();
			const dx = from.left - to.left;
			const dy = from.top - to.top;
			if (Math.abs(dx) < 0.05 && Math.abs(dy) < 0.05) continue;
			const keyframes: Keyframe[] = [];
			for (let step = 0; step <= steps; step += 1) {
				const remaining = 1 - expoOut(step / steps);
				keyframes.push({
					transform: `translate(${(dx * remaining).toFixed(3)}px, ${(dy * remaining).toFixed(3)}px)`
				});
			}
			node.animate(keyframes, { duration, easing: 'linear', fill: 'none' });
		}
	}

	// S7/T4: full-avatar stack exit only. Pin the outgoing row to its last box
	// (CSS applies while Svelte marks it inert) and keep its fade unchanged.
	// Shared fadeFast and its other callers stay untouched.
	function fadeStackEntry(
		node: HTMLElement,
		{ duration = 180, key }: { duration?: number; key?: string } = {}
	): TransitionConfig {
		if (prefersReducedMotion()) return { duration: 0 };
		const box = key ? stackExitBoxes.get(key) : undefined;
		if (box) {
			node.style.setProperty('--full-avatar-exit-left', `${box.left}px`);
			node.style.setProperty('--full-avatar-exit-top', `${box.top}px`);
			node.style.setProperty('--full-avatar-exit-width', `${box.width}px`);
			node.style.setProperty('--full-avatar-exit-height', `${box.height}px`);
			for (const animation of node.getAnimations()) animation.cancel();
		}
		return {
			duration,
			easing: expoOut,
			css: (t) => `opacity: ${t};`
		};
	}

	// Clear lives in the docked top-right toolbar (S19), never in the panel.
	function handleClearChat() { if (!browser) return; showClearConfirm = true; }

	function confirmClearChat() { showClearConfirm = false; chatStore.clearMessages(); }

	const hasVisibleChatMessages = $derived(chatStore.messages.some((msg) => msg.role !== 'system'));
</script>

<svelte:head>
	<meta name="description" content="Chat with your AI companion: a 3D VRM avatar with voice, memory, and moods, running in your browser." />
</svelte:head>

<div class="app-container">
	<div class="wake-status" class:photo-hidden={photomodeStore.active}><WakeLockIndicator companion /></div>
{#if !photomodeStore.active}
		<TopRightButtons
			onOpenMemoryGraph={() => goto(localPath('app', '/settings/memory?view=graph'))}
			onBoardClick={() => showBoard = true}
			onInfoClick={() => showInfoModal = true}
			onClearChat={dockedChat && displayStore.chatWindowSplit !== 'full' ? handleClearChat : undefined}
			clearChatDisabled={!hasVisibleChatMessages}
			upcomingReminders={reminderStore.upcoming}
			onDeleteReminder={reminderStore.deleteReminder}
			recentFired={reminderStore.recentFired}
			onDismissRecentFired={reminderStore.dismissRecentFired}
		/>
	{/if}
	{#if showInfoModal}
		<InfoModal onClose={() => showInfoModal = false} />
	{/if}
	<McpConfirmDialog />
	<ConfirmDialog open={showClearConfirm} kicker="Chat" title="Delete all messages?"
		text="This clears the whole conversation on this device. It cannot be undone."
		confirmLabel="Clear chat" danger onCancel={() => (showClearConfirm = false)} onConfirm={confirmClearChat} />
	{#if showBoard}
		<Photoboard onClose={() => showBoard = false} />
	{/if}

	<main class="main-content {dockedChat ? `layout-${chatLayout}` : ''}" class:docked-chat={dockedChat} class:dock-left={displayStore.sidebarPosition === 'left'}>
		<div class="character-frame" aria-hidden="true" bind:clientWidth={frameWidth} bind:clientHeight={frameHeight}></div>
		<!-- VRM Stage (Full Background) -->
		<div class="stage-container" class:companion-stage={!photomodeStore.active}>
			{#if !photomodeStore.active}
				<div class="companion-stage-art" class:custom-backdrop={!!backdropLayer}
					aria-hidden="true">
					{#if !backdropLayer}
						<div class="companion-stage-grid"></div>
					{/if}
					<ZStageArcs />
				</div>
				{#if personaStore.activeCard.name?.trim()}
					<p class="companion-stage-name">{personaStore.activeCard.name}</p>
				{/if}
			{/if}
			{#if vrmStore.isLoading || !vrmStore.effectiveModelUrl}
				<div class="loading-dots" out:fadeFast={{ duration: 300 }}>
					<span class="dot"></span>
					<span class="dot"></span>
					<span class="dot"></span>
				</div>
			{/if}

			<!-- Backdrop behind the transparent GL canvas: the persistent scene
			     background in daily use, or the photo-mode override while posing.
			     Captures composite the identical background. -->
			{#if backdropLayer}
				<div
					class="photo-bg-layer"
					style:filter={photoFilterCss}
					style:background={backgroundToCss(backdropLayer, displayStore.activeBackgroundImage?.url)}
				></div>
			{/if}

			<!-- The avatar resolves into focus once the model is ready -->
			<div
				class="vrm-stage"
				class:is-loading={vrmStore.isLoading || !vrmStore.effectiveModelUrl}
				style:filter={photoFilterCss}
			>
				<VrmScene framing={{ width: frameWidth, height: frameHeight, left: displayStore.sidebarPosition === 'left' }} />
			</div>

			{#if photomodeStore.active && photomodeStore.vignette}
				<div class="photo-vignette" aria-hidden="true"></div>
			{/if}

			{#if photomodeStore.active && photomodeStore.frameId !== 'none'}
				<PhotoFramePreview />
			{/if}

			{#if photomodeStore.active}
				<PhotoStickerLayer />
			{/if}

			{#if photomodeStore.active && photomodeStore.showGrid}
				<div class="photo-grid" aria-hidden="true"></div>
			{/if}
		</div>

		<!-- Hidden (not unmounted) during photo mode so component-local state
		     like a typed chat draft survives the session -->
		<div style:display={photomodeStore.active ? 'none' : 'contents'}>
			<!-- Floating Stat Indicators -->
			<FloatingStatIndicators />

		<!-- T6a/S4a: shown in full avatar only, never in Immersive; kept gated by
		     the Mod Host projection.
		     T6b/S4a(2)+L25 + Part 5 T2/L2 + Part 7 T1/S1: at most the last three
		     eligible messages stacked oldest above newest; Modora left (typing dots,
		     clean streaming partial, settled reply), user right. -->
		{#if showBubble && visibleAvatarEntries.length > 0}
			<div
				class="full-avatar-stack"
				data-full-avatar-stack
				bind:this={stackElement}
				data-modora-anchor={fullAvatarLayout?.modoraAnchor}
				data-user-anchor={fullAvatarLayout?.userAnchor}
				bind:clientHeight={stackHeight}
			>
				{#each visibleAvatarEntries as entry, index (entry.key)}
					<div
						class="full-avatar-entry"
						class:full-avatar-entry--user={entry.kind === 'user'}
						class:full-avatar-entry--modora={entry.kind !== 'user'}
						data-entry-key={entry.key}
						data-entry-kind={entry.kind}
						out:fadeStackEntry={{ duration: 180, key: entry.key }}
					>
						{#if entry.kind === 'user'}
							<div class="full-avatar-user-message">
								<ZChatLabel kind="user" />
								<div class="bubble z-chat-bubble z-chat-bubble--user">
									<p>{@html renderMarkdown(entry.content)}</p>
								</div>
							</div>
						{:else}
							<SpeechBubble
								stacked
								message={entry.kind === 'streaming' || entry.kind === 'reply' ? entry.content : ''}
								isTyping={entry.kind === 'typing'}
								streaming={entry.kind === 'streaming'}
								phase={thinkingPhase}
								onHide={() => handleBubbleHide(entry)}
							/>
						{/if}
					</div>
				{/each}
			</div>
		{/if}

		{#if dockedChat}
			{#if displayStore.chatWindowSplit !== 'full'}<span class="layout-divider" aria-hidden="true"></span>{/if}
			<button type="button" class="split-btn" data-state={displayStore.chatWindowSplit}
				aria-label={chatSplitLabel} title={chatSplitLabel} onclick={cycleChatSplit}
			><Icon name={chatSplitArrow} size={14} /></button>
		{/if}

		<!-- Chat window (hides with the rest of the chat UI in photo mode) -->
			<ChatWindow
				open={windowMode}
				isTyping={isTyping && typingDotsVisible}
				phase={thinkingPhase}
				onSend={handleSend}
				disabled={chatStore.isLoading}
				{visionCapable}
			/>

			<!-- The image she's being shown, floated above her head while she considers it -->
			<ThinkingImages images={thinkingImages} show={isTyping} />

			<!-- Bottom Chat Bar (its input docks into the chat window while open) -->
			<BottomChatBar
				onSend={handleSend}
				disabled={chatStore.isLoading}
				{visionCapable}
				providerLabel={imageProvider.label}
				providerIsLocal={imageProvider.isLocal}
				barHidden={windowMode}
			/>
		</div>
		{#if photomodeStore.active}
			<PhotoStrip />
			<PhotoModeDock />
		{/if}

		<Toasts />

		<!-- Event Scene Overlay (deferred while posing; renders on exit) -->
		{#if events.activeEvent?.scene && !photomodeStore.active}
			<EventScene
				scene={events.generatedScene ?? events.activeEvent.scene}
				pending={events.pending}
				eventName={events.activeEvent.name}
				eventType={events.activeEvent.type}
				companionName={personaStore.activeCard.name}
				onComplete={events.complete}
				onClose={events.close}
			/>
		{/if}
	</main>

	<!-- Onboarding Modal (first-run) -->
	{#if showOnboarding}
		<OnboardingModal onComplete={() => {
			onboardingDismissed = true;
			showOnboarding = false;
		}} />
	{/if}
</div>

<style>
	.app-container {
		/* The chat column keeps a reading measure; spare width is divided by
		   --chat-gutter-divisor, so each side's gutter takes one quarter of it. */
		--companion-gutter: 1rem;
		--chat-measure: 42rem;
		--chat-gutter-divisor: 4;
		--chat-dock-width: 50vw;
		--chat-gutter: max(clamp(12px, 2vw, 24px), calc((var(--chat-dock-width) - var(--chat-measure)) / var(--chat-gutter-divisor)));
		--chat-frame-color: var(--z-ink);
		--chat-frame-width: 2px;
		--chat-frame-radius: 0;
		display: flex;
		flex-direction: column;
		height: 100%;
		overflow: hidden;
	}

	:global(html.dark) .app-container { --chat-frame-color: var(--color-signal); }
	.app-container:has(.layout-avatar) { --chat-dock-width: 30vw; }
	.app-container:has(.layout-full) { --chat-gutter: var(--companion-gutter); }
	@media (max-width: 760px) {
		.app-container { --chat-gutter: var(--companion-gutter); }
	}

	.main-content {
		min-height: 0;
		flex: 1;
		display: flex;
		position: relative;
		overflow: hidden;
	}

	.character-frame { position: absolute; inset: 0; pointer-events: none; }

	.stage-container {
		position: absolute;
		inset: 0;
		z-index: 0;
	}

	@media (width > 760px) {
		.docked-chat:not(.layout-full) {
			--stage-left: 0px;
			--stage-right: var(--chat-dock-width);
		}
		.docked-chat.dock-left:not(.layout-full) {
			--stage-left: var(--chat-dock-width);
			--stage-right: 0px;
		}
		.docked-chat:not(.layout-full) :is(.stage-container, .character-frame) {
			inset: 0 var(--stage-right) 0 var(--stage-left);
		}
	}

	.layout-divider { position: absolute; z-index: 46; inset-block: 0; left: calc(100% - var(--chat-dock-width)); width: 1px; background: var(--ink-2); opacity: 0.85; pointer-events: none; }
	.split-btn {
		position: absolute; z-index: 46; top: 50%; left: calc(100% - var(--chat-dock-width));
		margin: -13px 0 0 -13px; box-sizing: border-box; width: 26px; height: 26px; padding: 0;
		display: inline-flex; align-items: center; justify-content: center; background: var(--l1); color: var(--color-signal-text);
		border: 1px solid var(--color-signal); border-radius: 0; box-shadow: var(--z-shadow-raised); cursor: pointer; transition: background 100ms ease;
	}
	.split-btn :global(svg) { width: 14px; height: 14px; stroke-width: 2.4; }
	.split-btn:hover { background: var(--color-signal); color: var(--color-on-signal); }
	.split-btn:active { box-shadow: none; transform: translate(3px, 3px); }
	.split-btn:focus-visible { outline: var(--z-focus-width) solid var(--color-focus); outline-offset: var(--z-focus-offset); }
	.dock-left :is(.layout-divider, .split-btn) { left: var(--chat-dock-width); }
	/* Full screen has no divider: the button waits 10px inside the edge the chat returns to. */
	.layout-full .split-btn { left: auto; right: 10px; margin-left: 0; }
	.layout-full.dock-left .split-btn { left: 10px; right: auto; margin-left: 0; }

	/* S15/T9m: Avatar completo uses the floating composer geometry: bottom 20px,
	   width min(600px, calc(100% - 48px)), centered inside the full-width panel. */
	.main-content.layout-full :global(.chat-window.docked) { padding: 16px 24px 20px; }

	.companion-stage-art {
		position: absolute;
		inset: 0;
		z-index: 1;
		overflow: hidden;
		pointer-events: none;
		background-color: var(--z-stage);
	}

	.companion-stage-grid {
		position: absolute;
		inset: 0;
		background-image:
			linear-gradient(var(--z-grid-2) 1px, transparent 1px),
			linear-gradient(90deg, var(--z-grid-2) 1px, transparent 1px),
			linear-gradient(var(--z-grid) 1px, transparent 1px),
			linear-gradient(90deg, var(--z-grid) 1px, transparent 1px);
		background-size: 192px 192px, 192px 192px, 48px 48px, 48px 48px;
		background-position: -1px -1px;
	}

	.companion-stage-grid::after {
		content: "";
		position: absolute;
		inset: 0;
		background: radial-gradient(ellipse at 50% 55%, transparent 30%, var(--l0) 100%);
		opacity: 0.7;
	}

	/* Night: WebKitGTK composites a stage-colored radial overlay with 1-level
	   rounding bands (faint dark rings across the background). Fade the grid
	   lines with a mask on the grid itself so the solid stage background is
	   never recomposited. Day keeps the original vignette. */
	:global(html.dark) .companion-stage-grid::after {
		content: none;
		background: none;
	}

	:global(html.dark) .companion-stage-grid {
		-webkit-mask-image: radial-gradient(ellipse at 50% 55%, #000 30%, rgba(0, 0, 0, 0.3) 100%);
		mask-image: radial-gradient(ellipse at 50% 55%, #000 30%, rgba(0, 0, 0, 0.3) 100%);
	}

	/* D1/T6b + Part 5 T1/S1+L11+L14+L18 + T2/L2 + Part 6 T3/S5: route-local
	   rest-pose avatar-relative stack at chest/shoulder height, always drawn
	   above the avatar canvas (z-index above .vrm-stage). Each side sits 20px
	   outside the rest torso contour; when the lane cannot hold a readable card,
	   the card keeps its minimum readable width pinned to the window gutter
	   instead of shrinking, wrapping letter-by-letter or transforming the avatar. */
	.full-avatar-stack {
		position: absolute;
		top: auto;
		left: 0;
		right: 0;
		bottom: var(--full-avatar-bottom, 45%);
		z-index: 10;
		display: flex;
		flex-direction: column;
		gap: var(--full-avatar-row-gap, 29px);
		width: auto;
		pointer-events: none;
		transition: none !important;
	}
	.full-avatar-entry {
		display: flex;
		width: auto;
		min-width: 0;
		pointer-events: none;
		/* The global reduced-motion rule clamps every transition to 0.01ms;
		   without this, width changes from live pose tracking lag one frame. */
		transition: none !important;
	}
	/* S7/T4: while Svelte runs the exit transition it marks the row inert.
	   Keep that outgoing row at its last on-screen box, out of the flex flow,
	   so the remaining rows rise once to their final rows. */
	.full-avatar-entry:global([inert]) {
		position: fixed !important;
		left: var(--full-avatar-exit-left, 0px) !important;
		top: var(--full-avatar-exit-top, 0px) !important;
		width: var(--full-avatar-exit-width, auto) !important;
		height: var(--full-avatar-exit-height, auto) !important;
		margin: 0 !important;
		transform: none !important;
	}
	.full-avatar-entry--modora {
		margin-left: var(--full-avatar-side-margin, 24px);
		width: calc(var(--full-avatar-modora-right, 50%) - var(--full-avatar-side-margin, 24px));
		justify-content: flex-end;
	}
	.full-avatar-entry--user {
		margin-left: var(--full-avatar-user-left, 50%);
		width: calc(100% - var(--full-avatar-user-left, 50%) - var(--full-avatar-side-margin, 24px));
		justify-content: flex-start;
	}
	/* Insufficient lane: pin the card to the minimum window gutter while the
	   entry keeps the readable slot width returned by the layout. */
	.full-avatar-stack[data-modora-anchor="gutter"] .full-avatar-entry--modora { justify-content: flex-start; }
	.full-avatar-stack[data-user-anchor="gutter"] .full-avatar-entry--user { justify-content: flex-end; }
	/* Part 5 T5/S5: centered text, equal padding on all four sides, intrinsic
	   width up to the moderate cap; the speaker label sits outside the card so
	   it never offsets or displaces the message text. */
	.app-container :global(.speech-bubble-container:not(.docked)) { position: relative; top: auto !important; left: auto !important; right: auto !important; bottom: auto !important; transform: none; z-index: 10; width: max-content; max-width: min(440px, 100%); min-width: 0; pointer-events: auto; text-align: center; }
	.app-container :global(.speech-bubble-container:not(.docked) > span:first-child) { position: absolute; top: auto; bottom: calc(100% + 1px); left: 0; z-index: 1; pointer-events: none; line-height: 1; }
	.app-container :global(.speech-bubble-container:not(.docked) .speech-bubble) { width: auto; max-width: 100%; max-height: var(--full-avatar-card-max-height, 190px); min-width: 0; overflow: auto; padding: 12px; background: var(--l2); border: 1px solid var(--ink-2); border-radius: 0; box-shadow: var(--sh-card); color: var(--ink); font: 400 13.5px/1.5 var(--font-ui); text-align: center; }
	.app-container :global(.speech-bubble-container:not(.docked) .speech-bubble:hover) { transform: none; }
	.app-container :global(.speech-bubble-container:not(.docked) .speech-bubble-content) { max-height: none; overflow: visible; padding: 0; }
	.app-container :global(.speech-bubble-container:not(.docked) .message) { font: inherit; color: inherit; }
	.app-container :global(.speech-bubble-container:not(.docked) :is(.z-bubble-seam, .z-bubble-plate, .z-flap)) { display: none; }
	.app-container :global(.speech-bubble-container:not(.docked) .speech-bubble::before), .app-container :global(.speech-bubble-container:not(.docked) .speech-bubble::after) { display: none; }
	.full-avatar-user-message {
		position: relative;
		top: auto;
		right: auto;
		bottom: auto;
		z-index: 10;
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		width: max-content;
		max-width: min(440px, 100%);
		pointer-events: auto;
		text-align: left;
	}
	.full-avatar-user-message > :global(span:first-child) { position: absolute; top: auto; bottom: calc(100% + 1px); right: 0; z-index: 1; pointer-events: none; line-height: 1; }
	.full-avatar-user-message .z-chat-bubble--user {
		max-width: 100%;
		max-height: var(--full-avatar-card-max-height, 190px);
		overflow: auto;
		white-space: pre-line;
		user-select: text;
		-webkit-user-select: text;
		padding: 12px;
		text-align: center;
	}
	.full-avatar-user-message p { margin: 0; }

	.custom-backdrop { background-color: transparent; }
	/* S19/T9l + T9m: Immersive and Avatar completo have no stage name label; it
	   stays only in the narrow ≤760 docked fallback. */
	.main-content:not(.docked-chat) .companion-stage-name { display: none; }
	@media (width > 760px) { .docked-chat .companion-stage-name { display: none; } }
	.companion-stage .vrm-stage { z-index: 3; }

	.companion-stage-name {
		position: absolute;
		z-index: 4;
		inset: auto 16px 8px;
		margin: 0;
		pointer-events: none;
		overflow-wrap: anywhere;
		text-align: center;
		font: 800 11px/1.25 var(--font-display);
		color: var(--color-text-muted);
	}

	@media (prefers-reduced-motion: reduce) {
		.companion-stage .vrm-stage { transition: none; }
		.companion-stage .loading-dots .dot { animation: none; }
	}

	/* Photo-mode background preview sits behind the transparent GL canvas */
	.photo-bg-layer {
		position: absolute;
		inset: 0;
		z-index: 0;
	}

	/* Vignette preview matching the capture composite */
	.photo-vignette {
		position: absolute;
		inset: 0;
		z-index: 5;
		pointer-events: none;
		background: radial-gradient(ellipse at center, rgba(0, 0, 0, 0) 55%, rgba(0, 0, 0, 0.38) 100%);
	}

	/* Rule-of-thirds composition guide (preview only, never captured) */
	.photo-grid {
		position: absolute;
		inset: 0;
		z-index: 6;
		pointer-events: none;
		background:
			linear-gradient(to right, transparent calc(33.33% - 0.5px), rgba(255, 255, 255, 0.35) 33.33%, transparent calc(33.33% + 0.5px)),
			linear-gradient(to right, transparent calc(66.66% - 0.5px), rgba(255, 255, 255, 0.35) 66.66%, transparent calc(66.66% + 0.5px)),
			linear-gradient(to bottom, transparent calc(33.33% - 0.5px), rgba(255, 255, 255, 0.35) 33.33%, transparent calc(33.33% + 0.5px)),
			linear-gradient(to bottom, transparent calc(66.66% - 0.5px), rgba(255, 255, 255, 0.35) 66.66%, transparent calc(66.66% + 0.5px));
		mix-blend-mode: difference;
	}

	/* The scene sits blurred and dimmed while the model loads, then resolves
	   into focus. Base state carries no filter so nothing lingers after. */
	.vrm-stage {
		position: relative;
		z-index: 1; /* above the photo background layer */
		height: 100%;
		transition:
			opacity 0.9s cubic-bezier(0.16, 1, 0.3, 1),
			filter 0.9s cubic-bezier(0.16, 1, 0.3, 1);
	}

	.vrm-stage.is-loading {
		opacity: 0;
		filter: blur(14px);
	}

	.loading-dots {
		position: absolute;
		inset: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 0.5rem;
		z-index: 20;
	}

	.loading-dots .dot {
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: var(--text-tertiary);
		animation: bounce 1.4s ease-in-out infinite;
	}

	.loading-dots .dot:nth-child(2) {
		animation-delay: 0.16s;
	}

	.loading-dots .dot:nth-child(3) {
		animation-delay: 0.32s;
	}

	@keyframes bounce {
		0%, 80%, 100% {
			opacity: 0.3;
			transform: scale(0.8);
		}
		40% {
			opacity: 1;
			transform: scale(1);
		}
	}

	@media (max-width: 760px) {
		.main-content { --portrait-clearance: min(148px, 25%); }
		.split-btn, .layout-divider { display: none; }
		.character-frame:has(+ .companion-stage) {
			inset-block: var(--portrait-clearance);
		}
		.companion-stage .vrm-stage {
			top: var(--portrait-clearance);
			height: calc(100% - 2 * var(--portrait-clearance));
		}
	}

	.wake-status { position: fixed; top: 50px; left: 14px; z-index: 46; }
	.wake-status.photo-hidden { display: none; }
</style>
