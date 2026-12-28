<script lang="ts">
	import { rangeProgress } from '$lib/utils/range-progress';
	import { tick } from 'svelte';
	import Switch from '$lib/components/ui/Switch.svelte';
	import Tabs from '$lib/components/ui/Tabs.svelte';
	import SegmentedControl from '$lib/components/ui/SegmentedControl.svelte';
	import { Icon } from '$lib/components/ui';
	import {
		photomodeStore,
		PHOTO_FILTERS,
		type PhotoBackground,
		type PhotoFilterId,
		type PhotoFrameId
	} from '$lib/stores/photomode.svelte';
	import { displayStore, CAMERA_LIMITS } from '$lib/stores/display.svelte';
	import { vrmStore } from '$lib/stores/vrm.svelte';
	import { modHostStore } from '$lib/stores/mod-host.svelte';
	import { chatHintStore } from '$lib/stores/chat-hint.svelte';
	import { loadPoseManifest, type PoseEntry } from '$lib/services/poses';
	import { resolveCompanionPoses } from '$lib/services/animation-projection';
	import { companionWarningMessageKey } from '$lib/services/mod-host/screens';
	import * as m from '$lib/paraglide/messages';
	import { keepImage } from '$lib/services/storage/keepsakes';
	import { saveToDownloads } from '$lib/utils/save-to-downloads';
	import { BACKGROUND_PRESETS, presetSwatch } from '$lib/services/scene-backgrounds';

	const TABS = [
		{ value: 'camera', label: 'Camera' },
		{ value: 'pose', label: 'Pose' },
		{ value: 'face', label: 'Face' },
		{ value: 'scene', label: 'Scene' },
		{ value: 'sticker', label: 'Sticker' }
	];

	let tab = $state('camera');
	let collapsed = $state(false);
	let manifest = $state<PoseEntry[]>([]);
	let manifestReady = $state(false);
	let warnedPoses = '';
	let capturing = $state(false);
	let flash = $state(false);
	let captureStatus = $state('');
	let statusTimer: ReturnType<typeof setTimeout> | undefined;
	let timerOn = $state(false);
	let countdown = $state(0);

	const HIDDEN_EXPRESSIONS = new Set([
		'aa', 'ih', 'ou', 'ee', 'oh',
		'blink', 'blinkLeft', 'blinkRight',
		'lookUp', 'lookDown', 'lookLeft', 'lookRight',
		'neutral'
	]);
	const expressions = $derived(
		(vrmStore.availableExpressions ?? []).filter((name) => !HIDDEN_EXPRESSIONS.has(name))
	);

	// Shared preset library; 'default' means "the scene as it is", which in
	// photo terms is the room. Patterns and pastels included.
	const BACKGROUNDS = BACKGROUND_PRESETS.map((preset) => ({
		id: preset.id,
		label: preset.id === 'default' ? 'Room' : preset.label,
		bg: (preset.bg.type === 'default' ? { type: 'room' } : preset.bg) as PhotoBackground,
		swatch: presetSwatch(preset)
	}));

	const FRAMES: Array<{ value: PhotoFrameId; label: string }> = [
		{ value: 'none', label: 'None' },
		{ value: 'polaroid', label: 'Polaroid' },
		{ value: 'film', label: 'Film' }
	];

	const FILTERS = (Object.keys(PHOTO_FILTERS) as PhotoFilterId[]).map((id) => ({
		value: id,
		label: PHOTO_FILTERS[id].label
	}));

	const STICKERS: Array<{ id: string; label: string; src: string }> = [
		{ id: 'modora-logo', label: 'Modora logo', src: '/brand-assets/logo.svg' }
	];

	const activeBackgroundId = $derived(
		BACKGROUNDS.find(
			(b) =>
				b.bg.type === photomodeStore.background.type &&
				b.bg.value === photomodeStore.background.value
		)?.id ?? 'custom'
	);

	$effect(() => {
		let cancelled = false;
		loadPoseManifest().then((entries) => {
			if (!cancelled) { manifest = entries; manifestReady = true; }
		});
		return () => {
			cancelled = true;
		};
	});

	// A projection with a poses role replaces the base catalog (blank = none).
	const poseResolution = $derived(
		manifestReady
			? resolveCompanionPoses(modHostStore.companionView?.roles, { status: 'ready', entries: manifest })
			: { status: 'base' as const, ids: [], entries: manifest, warnings: [] }
	);
	const poses = $derived(poseResolution.status === 'base' ? manifest : poseResolution.entries);
	$effect(() => {
		const resolution = poseResolution;
		if (!manifestReady) return;
		if (resolution.warnings.length === 0) { warnedPoses = ''; return; }
		const key = `${modHostStore.companionView?.revision ?? 0}:${resolution.warnings.map((warning) => warning.id).join(',')}`;
		if (key === warnedPoses) return;
		warnedPoses = key;
		chatHintStore.showHint(m[companionWarningMessageKey(resolution.warnings[0].code)]());
	});

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') photomodeStore.exit();
	}

	async function setCollapsed(value: boolean) {
		collapsed = value;
		await tick();
		document.querySelector<HTMLElement>(value ? '.photo-pill' : '.photo-panel .collapse-btn')?.focus();
	}

	function announce(message: string) {
		captureStatus = message;
		clearTimeout(statusTimer);
		statusTimer = setTimeout(() => (captureStatus = ''), 2400);
	}

	function resetFraming() {
		// Clear the session lens and re-fit; the user's saved camera profile is
		// never touched from photo mode
		photomodeStore.setPhotoFov(null);
		photomodeStore.requestReframe();
	}

	async function takePhoto(scale: number) {
		if (capturing) return;
		capturing = true;
		try {
			if (timerOn) {
				for (countdown = 3; countdown > 0; countdown--) {
					// Exiting photo mode during the countdown cancels the capture
					if (!photomodeStore.active) return;
					await new Promise((r) => setTimeout(r, 1000));
				}
			}
			if (!photomodeStore.active) return;
			const blob = await photomodeStore.capture(scale);
			if (!blob || !photomodeStore.active) return;

			flash = true;
			setTimeout(() => (flash = false), 220);

			await keepImage(crypto.randomUUID(), blob, {
				mimeType: 'image/png',
				note: 'Photo mode',
				kind: 'photo'
			});
			// UI-only refresh signal after the save; storage stays the source of truth.
			window.dispatchEvent(new Event('modora:photo-saved'));

			// Both platforms put the file where users expect downloads to land:
			// the browser via a download, the desktop app by writing directly to
			// the Downloads folder. The keepsake-store copy is kept either way.
			const filename = `modora-photo-${Date.now()}.png`;
			try {
				await saveToDownloads(filename, blob);
			} catch (e) {
				console.error('[PhotoMode] Could not write to Downloads:', e);
			}

			announce('Photo saved');
		} catch (e) {
			console.error('[PhotoMode] Capture failed:', e);
			announce("Couldn't take the photo");
		} finally {
			countdown = 0;
			capturing = false;
		}
	}
</script>

<svelte:window onkeydown={handleKeydown} />

{#if flash}
	<div class="shutter-flash" aria-hidden="true"></div>
{/if}

{#if countdown > 0}
	<div class="countdown" aria-hidden="true">{countdown}</div>
{/if}

{#if collapsed}
	<button class="photo-pill" onclick={() => setCollapsed(false)} aria-label="Open photo controls">
		<Icon name="photo" size={16} />
	</button>
{:else}
	<section class="photo-panel" aria-label="Photo mode">
		<div class="panel-header">
			<h2 class="panel-title"><span class="sq" aria-hidden="true"></span>Photo Mode</h2>
			<span class="capture-status" role="status">{captureStatus}</span>
			<button class="btn btn-ghost btn-icon collapse-btn" onclick={() => setCollapsed(true)} aria-label="Collapse panel">
				<Icon name="chevron-up" size={14} />
			</button>
			<button class="btn btn-ghost btn-icon" onclick={() => photomodeStore.exit()} aria-label="Exit photo mode">
				<Icon name="x" size={14} />
			</button>
		</div>

		<Tabs bind:value={tab} items={TABS} label="Photo controls">
			{#snippet children(current)}
				<div class="tab-content">
					{#if current === 'pose'}
						<div class="chip-wrap">
							<button
								class="btn btn-secondary btn-sm"
								aria-pressed={photomodeStore.selectedPoseId === null}
								onclick={() => photomodeStore.setPose(null)}
							>
								Natural
							</button>
							{#each poses as pose (pose.id)}
								<button
									class="btn btn-secondary btn-sm"
									aria-pressed={photomodeStore.selectedPoseId === pose.id}
									onclick={() => photomodeStore.setPose(pose.id)}
								>
									{pose.name}
								</button>
							{/each}
						</div>
					{:else if current === 'face'}
						<div class="chip-wrap">
							<button
								class="btn btn-secondary btn-sm"
								aria-pressed={photomodeStore.selectedExpression === null}
								onclick={() => photomodeStore.setExpression(null)}
							>
								Mood
							</button>
							{#each expressions as name (name)}
								<button
									class="btn btn-secondary btn-sm chip-cap"
									aria-pressed={photomodeStore.selectedExpression === name}
									onclick={() => photomodeStore.setExpression(name)}
								>
									{name}
								</button>
							{/each}
						</div>
					{:else if current === 'scene'}
						<div class="group">
							<span class="group-label" id="photo-bg-label">Background</span>
							<div class="swatches" role="group" aria-labelledby="photo-bg-label">
								{#each BACKGROUNDS as bg (bg.id)}
									<button
										class="swatch"
										aria-pressed={activeBackgroundId === bg.id}
										style:background={bg.swatch}
										title={bg.label}
										aria-label={bg.label}
										onclick={() => photomodeStore.setBackground(bg.bg)}
									></button>
								{/each}
							</div>
						</div>
						<div class="group filters">
							<span class="group-label">Filter</span>
							<SegmentedControl label="Filter" value={photomodeStore.filterId} options={FILTERS} onchange={(id) => photomodeStore.setFilter(id)} />
						</div>
						<div class="group">
							<span class="group-label">Frame</span>
							<SegmentedControl label="Frame" value={photomodeStore.frameId} options={FRAMES} onchange={(id) => photomodeStore.setFrame(id)} />
						</div>
						<div class="toggle-row"><span>Vignette</span><Switch label="Vignette" checked={photomodeStore.vignette} onchange={(value) => photomodeStore.setVignette(value)} /></div>
					{:else if current === 'camera'}
						<label class="slider-row">
							<span class="slider-label">
								Lens
								<span class="slider-value">{(photomodeStore.photoFov ?? displayStore.camera.fov).toFixed(0)} deg</span>
							</span>
							<input
								type="range" use:rangeProgress={photomodeStore.photoFov ?? displayStore.camera.fov}
								min={CAMERA_LIMITS.fov.min}
								max={CAMERA_LIMITS.fov.max}
								step="1"
								value={photomodeStore.photoFov ?? displayStore.camera.fov}
								oninput={(e) => photomodeStore.setPhotoFov(parseFloat(e.currentTarget.value))}
								aria-label="Field of view"
							/>
						</label>
						<div class="toggle-row"><span>Look at camera</span><Switch label="Look at camera" checked={photomodeStore.headTracking} onchange={(value) => photomodeStore.setHeadTracking(value)} /></div>
						<div class="toggle-row"><span>Thirds grid</span><Switch label="Thirds grid" checked={photomodeStore.showGrid} onchange={(value) => photomodeStore.setGrid(value)} /></div>
						<button class="btn btn-secondary btn-sm" onclick={resetFraming}>
							<Icon name="rotate" size={14} />
							Reset framing
						</button>
					{:else if current === 'sticker'}
						<div class="chip-wrap">
							{#each STICKERS as sticker (sticker.id)}
								<button class="btn btn-secondary btn-sm" onclick={() => photomodeStore.addSticker(sticker.src)}>
									<Icon name="plus" size={14} />
									{sticker.label}
								</button>
							{/each}
						</div>
						{#if photomodeStore.stickers.length > 0}
							<span class="group-label">On the shot</span>
							{#each photomodeStore.stickers as active, i (active.id)}
								<div class="sticker-row">
									<img class="sticker-thumb" src={active.src} alt="" />
									<span class="sticker-name">Sticker {i + 1}</span>
									<button
										class="btn btn-ghost btn-icon"
										aria-label={`Remove sticker ${i + 1}`}
										onclick={() => photomodeStore.removeSticker(active.id)}
									>
										<Icon name="x" size={13} />
									</button>
								</div>
							{/each}
							<span class="hint">Drag to move. Scroll to resize. Double-click also removes.</span>
						{:else}
							<span class="hint">Add a sticker, then drag it anywhere on the shot.</span>
						{/if}
					{/if}
				</div>
			{/snippet}
		</Tabs>

		<div class="capture-row">
			<button
				class="panel-btn timer btn btn-secondary"
				aria-pressed={timerOn}
				aria-label="3s self-timer"
				onclick={() => (timerOn = !timerOn)}
				title="3 second self-timer"
			>
				3s
			</button>
			<button class="panel-btn btn btn-secondary" onclick={() => takePhoto(1)} disabled={capturing}>Snap</button>
			<button class="panel-btn primary btn btn-primary" onclick={() => takePhoto(2)} disabled={capturing}>
				<Icon name="photo" size={14} />
				{capturing ? (countdown > 0 ? String(countdown) : '...') : 'Capture'}
			</button>
		</div>
	</section>
{/if}

<style>
	.shutter-flash {
		position: fixed;
		inset: 0;
		z-index: 60;
		background: white;
		pointer-events: none;
		animation: flashOut 0.22s ease-out both;
	}

	@keyframes flashOut {
		from {
			opacity: 0.9;
		}
		to {
			opacity: 0;
		}
	}

	.countdown {
		position: fixed;
		top: 50%;
		left: 50%;
		transform: translate(-50%, -50%);
		z-index: 55;
		font-size: 6rem;
		font-weight: 700;
		color: white;
		text-shadow: 0 2px 24px rgba(0, 0, 0, 0.45);
		pointer-events: none;
		animation: countPop 1s ease-out infinite;
	}

	@keyframes countPop {
		from {
			opacity: 1;
			transform: translate(-50%, -50%) scale(1);
		}
		to {
			opacity: 0.2;
			transform: translate(-50%, -50%) scale(1.25);
		}
	}

	.photo-pill {
		position: fixed; top: 14px; left: 14px; z-index: 45; width: 34px; height: 34px; padding: 0;
		display: inline-flex; align-items: center; justify-content: center;
		background: var(--l2); border: 1px solid var(--edge); box-shadow: var(--sh-btn); color: var(--ink); cursor: pointer;
	}
	.photo-pill:hover { background: var(--signal); border-color: var(--act-edge); color: var(--on-signal); }

	.photo-panel {
		position: fixed; top: 14px; left: 14px; z-index: 45; padding: 0; gap: 0;
		width: min(372px, calc(100vw - 28px)); max-height: calc(100dvh - 28px);
		display: flex; flex-direction: column; animation: panelIn 0.25s cubic-bezier(0.16, 1, 0.3, 1) both;
	}
	@media (max-width: 760px) { .photo-panel { width: min(260px, calc(100vw - 28px)); } }

	@keyframes panelIn {
		from {
			opacity: 0;
			transform: translateY(-6px) scale(0.98);
		}
		to {
			opacity: 1;
			transform: translateY(0) scale(1);
		}
	}

	.panel-header { display: flex; align-items: center; gap: 8px; padding: 10px 8px 9px 12px; border-bottom: 1px solid var(--hairline); }
	.panel-title {
		display: flex; align-items: center; gap: 8px; margin: 0; color: var(--ink);
		font-family: var(--font-mono); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase;
	}
	.panel-title .sq { width: 7px; height: 7px; background: var(--signal); }
	.panel-header .btn-icon { width: 24px; height: 24px; min-height: 24px; padding: 0; box-shadow: none; }
	.capture-status { margin-left: auto; margin-right: 2px; font-family: var(--font-mono); font-size: 9px; letter-spacing: 0.06em; color: var(--ok-text); white-space: nowrap; }

	/* Shared tabs styled as the compact Photo Mode strip */
	.photo-panel :global([data-tabs-root]) { display: flex; flex-direction: column; flex: 1; min-height: 0; }
	.photo-panel :global(.ui-tabs-list) {
		flex-shrink: 0; flex-wrap: wrap; gap: 2px; padding: 6px 8px;
		background: transparent; border-bottom: 1px solid var(--hairline); overflow-x: visible;
	}
	.photo-panel :global(.ui-tab) {
		flex: 1; min-width: 52px; height: 26px; min-height: 26px; padding: 0 6px; border: 1px solid transparent;
		background: transparent; color: var(--ink-3); font-family: var(--font-mono); font-size: 9.5px; font-weight: 700;
		letter-spacing: 0.06em; text-transform: uppercase;
	}
	.photo-panel :global(.ui-tab:hover:not([data-state='active'])) { background: var(--l3); color: var(--ink); }
	.photo-panel :global(.ui-tab[data-state='active']) { background: var(--signal); border-color: var(--act-edge); color: var(--on-signal); box-shadow: var(--sh-seg); }
	.photo-panel :global(.ui-tab-panel[data-state='active']) { display: flex; flex-direction: column; min-height: 0; margin-top: 0; }
	.tab-content { display: flex; flex-direction: column; gap: 14px; overflow-y: auto; min-height: 96px; padding: 14px; }

	.group :global(.segmented-control) {
		width: 100%;
	}

	/* Six filters wrap as two even rows of three */
	.filters :global(.segmented-control button) {
		flex-basis: 30%;
	}

	.group {
		display: flex;
		flex-direction: column;
		gap: 9px;
	}

	.group-label { font-family: var(--font-mono); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: var(--ink-3); }

	.chip-wrap {
		display: flex;
		flex-wrap: wrap;
		gap: 10px;
	}

	.chip-cap {
		text-transform: capitalize;
	}

	.swatches {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	/* Swatches keep a visible edge on both themes, matching the panel recipe */
	.swatch { width: 34px; height: 34px; padding: 0; border: 1px solid var(--in-edge); border-radius: var(--radius-control); cursor: pointer; }
	.swatch:hover { border-color: var(--signal); }
	.swatch[aria-pressed='true'] { border-color: var(--act-edge); box-shadow: var(--sh-seg); }
	@media (pointer: coarse) {
		.swatch, .photo-pill { width: 44px; height: 44px; }
		.panel-header .btn-icon { width: 44px; height: 44px; min-height: 44px; }
		.panel-btn.timer, .capture-row .btn, .photo-panel :global(.ui-tab) { min-height: 44px; height: auto; }
	}

	.slider-row {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}

	.slider-label {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		font-size: 14px;
		font-weight: 500;
		color: var(--text-primary);
	}

	.slider-value {
		font-size: 13px;
		font-weight: 400;
		color: var(--text-secondary);
		font-variant-numeric: tabular-nums;
	}

	.slider-row input {
		width: 100%;
	}

	.toggle-row {
		min-height: 32px;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
		font-size: 14px;
		font-weight: 500;
		color: var(--text-primary);
	}

	.hint {
		font-size: 13px;
		color: var(--text-secondary);
		line-height: 1.45;
	}

	.sticker-row { display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-radius: var(--radius-control); background: var(--l3); border: 1px solid var(--in-edge); }

	.sticker-thumb {
		width: 34px;
		height: 18px;
		object-fit: contain;
	}

	.sticker-name {
		flex: 1;
		font-size: 14px;
		color: var(--text-primary);
	}

	.capture-row { display: flex; align-items: center; gap: 10px; padding: 12px 14px 14px; border-top: 1px solid var(--hairline); }
	.capture-row .btn { min-height: 28px; padding: 3px 9px; font-size: 13px; }
	.capture-row .panel-btn { flex: 0 0 auto; }
	.capture-row .panel-btn.timer {
		height: 30px; min-height: 30px; padding: 0 9px; background: var(--l3); border: 1px solid var(--in-edge);
		box-shadow: none; color: var(--ink-2); font-family: var(--font-mono); font-size: 10px; font-weight: 700;
		letter-spacing: 0.06em; text-transform: uppercase;
	}
	.capture-row .panel-btn.timer:hover { background: var(--l3); border-color: var(--signal); color: var(--ink); }
	.capture-row .panel-btn.timer[aria-pressed='true'] { background: var(--signal); border-color: var(--act-edge); color: var(--on-signal); }
	.capture-row .panel-btn.primary { flex: 1; }
	@media (prefers-reduced-motion: reduce) { .photo-panel, .countdown { animation: none; } }
</style>
