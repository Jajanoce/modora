<script lang="ts">
	import { rangeProgress } from '$lib/utils/range-progress';
	import { Icon } from '$lib/components/ui';
	import {
		displayStore,
		CAMERA_DEFAULTS,
		CAMERA_LIMITS,
		type CameraProfile
	} from '$lib/stores/display.svelte';
	import {
		PHYSICS_INTENSITY_MIN,
		PHYSICS_INTENSITY_MAX,
		PHYSICS_INTENSITY_DEFAULT
	} from '$lib/engine/spring-physics';
	import { BACKGROUND_PRESETS, presetSwatch } from '$lib/services/scene-backgrounds';

	// Transparent is a photo-capture concept; the scene picker skips it
	const SCENE_PRESETS = BACKGROUND_PRESETS.filter((p) => !p.photoOnly);

	interface Props {
		onclose: () => void;
		profile?: CameraProfile;
	}

	let { onclose, profile = 'main' }: Props = $props();

	const cam = $derived(profile === 'overlay' ? displayStore.overlayCamera : displayStore.camera);
	const isDefault = $derived(
		cam.fov === CAMERA_DEFAULTS.fov &&
			cam.zoom === CAMERA_DEFAULTS.zoom &&
			cam.height === CAMERA_DEFAULTS.height &&
			cam.panX === CAMERA_DEFAULTS.panX
	);

	let fileInput = $state<HTMLInputElement>();
	let uploadError = $state('');
	let uploadErrorTimer: ReturnType<typeof setTimeout> | undefined;

	// Hand focus back to the button that opened the panel, in the app and the overlay
	function close() {
		const trigger = document.querySelector<HTMLElement>('button[aria-label="Camera settings"][aria-expanded="true"]');
		onclose();
		trigger?.focus();
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
		e.preventDefault();
		close();
	}

	async function handleBackgroundFile(input: HTMLInputElement) {
		const file = input.files?.[0];
		// Reset so picking the same file again still fires change
		input.value = '';
		if (!file) return;
		try {
			await displayStore.setCustomBackgroundImage(file);
			uploadError = '';
		} catch (e) {
			uploadError = e instanceof Error ? e.message : "Couldn't use that image.";
			clearTimeout(uploadErrorTimer);
			uploadErrorTimer = setTimeout(() => (uploadError = ''), 4000);
		}
	}
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="camera-panel" role="dialog" aria-label="Camera settings" tabindex="-1" onkeydown={handleKeydown}>
	<div class="panel-header">
		<h2 class="panel-title"><span class="sq" aria-hidden="true"></span>Camera</h2>
		<button class="btn btn-ghost btn-icon" onclick={close} aria-label="Close camera settings">
			<Icon name="x" size={14} />
		</button>
	</div>

	<div class="panel-body">
		<label class="control">
			<span class="control-label">
				<span>Zoom</span>
				<span class="control-value">{cam.zoom.toFixed(2)}×</span>
			</span>
			<input
				type="range" use:rangeProgress={cam.zoom}
				min={CAMERA_LIMITS.zoom.min}
				max={CAMERA_LIMITS.zoom.max}
				step="0.05"
				value={cam.zoom}
				oninput={(e) => displayStore.setCamera({ zoom: parseFloat(e.currentTarget.value) }, profile)}
			/>
		</label>

		<label class="control">
			<span class="control-label">
				<span>Height</span>
				<span class="control-value">{cam.height > 0 ? '+' : ''}{(cam.height * 100).toFixed(0)} cm</span>
			</span>
			<input
				type="range" use:rangeProgress={cam.height}
				min={CAMERA_LIMITS.height.min}
				max={CAMERA_LIMITS.height.max}
				step="0.01"
				value={cam.height}
				oninput={(e) => displayStore.setCamera({ height: parseFloat(e.currentTarget.value) }, profile)}
			/>
		</label>

		<label class="control">
			<span class="control-label">
				<span>Horizontal pan</span>
				<span class="control-value">{cam.panX > 0 ? '+' : ''}{(cam.panX * 100).toFixed(0)} cm</span>
			</span>
			<input
				type="range" use:rangeProgress={cam.panX}
				min={CAMERA_LIMITS.panX.min}
				max={CAMERA_LIMITS.panX.max}
				step="0.05"
				value={cam.panX}
				oninput={(e) => displayStore.setCamera({ panX: Number(e.currentTarget.value) }, profile)}
			/>
		</label>

		<label class="control">
			<span class="control-label">
				<span>Field of view</span>
				<span class="control-value">{cam.fov.toFixed(0)}°</span>
			</span>
			<input
				type="range" use:rangeProgress={cam.fov}
				min={CAMERA_LIMITS.fov.min}
				max={CAMERA_LIMITS.fov.max}
				step="1"
				value={cam.fov}
				oninput={(e) => displayStore.setCamera({ fov: parseFloat(e.currentTarget.value) }, profile)}
			/>
		</label>

		<div class="btn-row">
			<button class="btn btn-secondary btn-sm" onclick={() => displayStore.resetCamera(profile)} disabled={isDefault}>
				<Icon name="rotate" size={14} />
				Reset camera
			</button>
		</div>

		{#if profile === 'main'}
			<h3 class="group-label" id="camera-bg-label">Background</h3>
			<div class="swatches" role="group" aria-labelledby="camera-bg-label">
				{#each SCENE_PRESETS as preset (preset.id)}
					<button
						class="swatch"
						aria-pressed={displayStore.sceneBackground.type === preset.bg.type &&
							displayStore.sceneBackground.value === preset.bg.value}
						style:background={presetSwatch(preset)}
						title={preset.label}
						aria-label={preset.label}
						onclick={() => displayStore.setSceneBackground(preset.bg)}
					></button>
				{/each}
				{#if displayStore.sceneBackgroundImage}
					{@const image = displayStore.sceneBackgroundImage}
					<button
						class="swatch"
						aria-pressed={displayStore.activeBackgroundImage !== null}
						style:background={`url("${image.url}") center / cover`}
						title="Your image"
						aria-label="Your image"
						onclick={() => displayStore.setSceneBackground({ type: 'image', value: image.id })}
					></button>
					<button
						class="swatch swatch-action"
						title="Remove image"
						aria-label="Remove background image"
						onclick={() => displayStore.clearCustomBackgroundImage()}
					>
						<Icon name="x" size={14} />
					</button>
				{/if}
				<button
					class="swatch swatch-action"
					title="Upload image"
					aria-label="Upload background image"
					onclick={() => fileInput?.click()}
				>
					<Icon name="upload" size={14} />
				</button>
				<input
					bind:this={fileInput}
					type="file"
					accept="image/jpeg,image/png,image/webp"
					hidden
					onchange={(e) => handleBackgroundFile(e.currentTarget)}
				/>
			</div>
			{#if uploadError}
				<p class="error" role="alert">{uploadError}</p>
			{/if}
		{/if}

		<h3 class="group-label">Physics</h3>
		<label class="control">
			<span class="control-label">
				<span>Movement intensity</span>
				<span class="control-value">
					{displayStore.physicsIntensity === PHYSICS_INTENSITY_DEFAULT
						? 'Default'
						: `${displayStore.physicsIntensity.toFixed(2)}x`}
				</span>
			</span>
			<input
				type="range" use:rangeProgress={displayStore.physicsIntensity}
				min={PHYSICS_INTENSITY_MIN}
				max={PHYSICS_INTENSITY_MAX}
				step="0.05"
				value={displayStore.physicsIntensity}
				oninput={(e) => displayStore.setPhysicsIntensity(parseFloat(e.currentTarget.value))}
			/>
			<span class="range-ends" aria-hidden="true">
				<span>Subtle</span>
				<span>Lively</span>
			</span>
		</label>
	</div>
</div>

<style>
	.camera-panel { animation: panelIn 0.25s cubic-bezier(0.16, 1, 0.3, 1) both; }
	/* V3.2 paper card in the main app; overlay keeps its own frame and anchor. */
	:global(html:has(.app)) div.camera-panel {
		width: min(300px, calc(100vw - 28px));
		max-height: calc(100dvh - 80px);
		overflow-y: auto;
		padding: 0;
		gap: 0;
		background: var(--l2);
		border: 1px solid var(--edge);
		border-radius: 0;
		backdrop-filter: none;
		-webkit-backdrop-filter: none;
		box-shadow: var(--sh-card);
	}
	@media (max-width: 760px) {
		:global(html:has(.app)) div.camera-panel { width: min(286px, calc(100vw - 16px)); }
	}
	@media (prefers-reduced-motion: reduce) {
		.camera-panel { animation: none; }
	}
	.camera-panel:focus { outline: none; }
	@keyframes panelIn {
		from { opacity: 0; transform: translateY(-6px) scale(0.97); }
		to { opacity: 1; transform: translateY(0) scale(1); }
	}
	.panel-header { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 11px 12px 10px 14px; border-bottom: 1px solid var(--hairline); }
	.panel-title { display: flex; align-items: center; gap: 8px; margin: 0; color: var(--ink); font: 700 var(--fs-label)/1.3 var(--font-mono); letter-spacing: 0.14em; text-transform: uppercase; }
	.panel-title .sq { width: 7px; height: 7px; flex: none; background: var(--signal); }
	.panel-header .btn-icon { width: 34px; height: 34px; min-height: 34px; padding: 0; background: transparent; border-color: var(--in-edge); color: var(--ink-3); box-shadow: none; }
	.panel-header .btn-icon:hover { background: var(--l3); color: var(--ink); }
	.panel-header .btn-icon:active { transform: none; }
	.panel-body { display: flex; flex-direction: column; gap: 13px; padding: 12px 14px 14px; }
	.group-label { margin: 0; color: var(--ink-3); font: 700 var(--fs-label)/1.3 var(--font-mono); letter-spacing: 0.14em; text-transform: uppercase; }
	.control { display: flex; flex-direction: column; gap: 6px; }
	.control-label { display: flex; align-items: center; justify-content: space-between; gap: 10px; color: var(--ink); font-size: var(--fs-row); font-weight: 600; }
	.control-value { min-width: 52px; padding: 1px 6px; border: 1px solid var(--in-edge); background: var(--l3); color: var(--ink); font-family: var(--font-mono); font-size: 10.5px; font-weight: 400; text-align: right; }
	.control input[type='range'] { width: 100%; height: 20px; margin: 0; appearance: none; -webkit-appearance: none; background: transparent; cursor: pointer; }
	.control input[type='range']::-webkit-slider-runnable-track { height: 4px; background: linear-gradient(to right, var(--signal) 0 var(--settings-slider-progress), var(--l4) var(--settings-slider-progress) 100%); }
	.control input[type='range']::-moz-range-track { height: 4px; background: var(--l4); }
	.control input[type='range']::-moz-range-progress { height: 4px; background: var(--signal); }
	.control input[type='range']::-webkit-slider-thumb { width: 12px; height: 20px; margin-top: -8px; appearance: none; -webkit-appearance: none; border: 1px solid var(--thumb-edge); border-radius: 0; background: var(--signal); box-shadow: 2px 2px 0 var(--thumb-sh); transition: none; }
	.control input[type='range']::-moz-range-thumb { width: 11px; height: 19px; border: 1px solid var(--thumb-edge); border-radius: 0; background: var(--signal); box-shadow: 2px 2px 0 var(--thumb-sh); transition: none; }
	.control input[type='range']:focus-visible { outline: none; }
	.control input[type='range']:focus-visible::-webkit-slider-thumb { outline: 2px solid var(--color-focus); outline-offset: 2px; box-shadow: 2px 2px 0 var(--thumb-sh); }
	.control input[type='range']:focus-visible::-moz-range-thumb { outline: 2px solid var(--color-focus); outline-offset: 2px; box-shadow: 2px 2px 0 var(--thumb-sh); }
	.range-ends { display: flex; justify-content: space-between; color: var(--ink-3); font-family: var(--font-mono); font-size: 9px; letter-spacing: 0.04em; }
	.btn-row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 0 0 3px 0; }
	.camera-panel .btn-secondary { height: 30px; min-height: 30px; padding: 0 10px; border: 1px solid var(--btn-edge); border-radius: 0; background: var(--l3); color: var(--ink); font-size: 11.5px; font-weight: 600; box-shadow: var(--sh-btn); }
	.camera-panel .btn-secondary:hover:not(:disabled) { background: var(--l4); }
	.camera-panel .btn-secondary:disabled { opacity: 0.45; transform: none; box-shadow: none; }
	.swatches { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; }
	.swatch { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 32px; height: 32px; padding: 0; border: 1px solid var(--in-edge); border-radius: 0; background: var(--l3); color: var(--ink-2); cursor: pointer; }
	.swatch:hover { border-color: var(--signal); }
	.swatch[aria-pressed='true'] { border-color: var(--act-edge); box-shadow: var(--sh-seg); }
	.swatch-action { background: var(--l2); }
	.error { margin: 0; color: var(--error-text); font-size: 11.5px; line-height: 1.4; }
	@media (pointer: coarse) {
		.swatch { width: 44px; height: 44px; }
		.panel-header .btn-icon { width: 44px; height: 44px; min-height: 44px; }
		.camera-panel .btn-secondary { height: 44px; min-height: 44px; }
	}
</style>
