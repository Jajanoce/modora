<script lang="ts">
	import { type ChatFrame } from './chat-framing';
	import { Canvas } from '@threlte/core';
	import { XR } from '@threlte/xr';
	import { WebGLRenderer, SRGBColorSpace, NoToneMapping } from 'three';
	import { onMount } from 'svelte';
	import Scene from './Scene.svelte';
	import { vrmGalleryStore } from '$lib/stores/vrm-gallery.svelte';
	import { vrmStore } from '$lib/stores/vrm.svelte';
	import { arStore } from '$lib/stores/ar.svelte';
	import { preGenerateThumbnails } from '$lib/utils/vrm-thumbnail';
	import { isWebGLAvailable, probeWebGLContext } from '$lib/utils/webgl';
	import { browserReadyEnv, isLinuxDesktop, whenStableVisible } from '$lib/utils/overlay-ready';
	import { presizeCanvas } from '$lib/utils/canvas-presize';
	import { getPlatformWorkarounds } from '$lib/services/platform';
	import {
		getOverlayRendererOptionsCandidates,
		getRendererOptions,
		OVERLAY_WORKAROUNDS_TIMEOUT_MS,
		resolveWithin,
		usesOverlayCompositingWorkaround
	} from './renderer-options';

	interface Props {
		centered?: boolean;
		locked?: boolean;
		overlay?: boolean;
		framing?: ChatFrame;
	}

	let { centered = false, locked = false, overlay = false, framing }: Props = $props();
	let mounted = $state(false);
	let webglError = $state(false);
	let webkitCompositing = $state(false);
	let sceneRenderer: WebGLRenderer | null = null;
	let contextDisposed = false;
	let pendingProbeRelease: (() => void) | null = null;

	// Custom renderer factory for screenshot support
	function createRenderer(canvas: HTMLCanvasElement) {
		// Handle GPU context loss (driver crash, sleep, etc.)
		canvas.addEventListener('webglcontextlost', (e) => {
			if (contextDisposed) return;
			e.preventDefault();
			console.warn('WebGL context lost — will restore automatically');
		});
		canvas.addEventListener('webglcontextrestored', () => {
			if (contextDisposed) return;
			console.warn('WebGL context restored');
		});

		// Linux floating avatar: give the canvas its final size before the WebGL context exists so
		// the first real setSize() does not reallocate the drawing buffer (NVIDIA EGL crash).
		if (overlay && isLinuxDesktop()) presizeCanvas(canvas, window.devicePixelRatio);

		// Chrome blocks new contexts after a loss involved page state; the
		// pre-mount check above normally catches that, this is the last line
		// of defense for a race between check and creation.
		try {
			const renderer = new WebGLRenderer({
				canvas,
				...getRendererOptions({ overlay, webkitCompositing })
			});

			// Gated overlay workaround (S2): clear color/depth/stencil to transparent
			// from the very first frame and let the drawing buffer be discarded after
			// compositing. Threlte's render task calls renderer.render(), whose
			// autoClear handling clears all three buffers before drawing each frame.
			if (usesOverlayCompositingWorkaround({ overlay, webkitCompositing })) {
				renderer.autoClear = true;
				renderer.autoClearColor = true;
				renderer.autoClearDepth = true;
				renderer.autoClearStencil = true;
				renderer.setClearColor(0x000000, 0);
			}

			renderer.outputColorSpace = SRGBColorSpace;
			renderer.toneMapping = NoToneMapping;
			sceneRenderer = renderer;
			// The real context exists now; releasing the probe context here keeps
			// WebKitGTK's shared ANGLE renderer alive while the overlay context is
			// being created.
			pendingProbeRelease?.();
			pendingProbeRelease = null;

			return renderer;
		} catch (err) {
			pendingProbeRelease?.();
			pendingProbeRelease = null;
			console.error('WebGL renderer creation failed:', err);
			webglError = true;
			throw err;
		}
	}

	onMount(() => {
		// Non-overlay scenes are visible when they mount; keep the cached probe
		// check. The overlay resolves its visibility and workaround options first
		// because WebKitGTK fails to create the real overlay context when a
		// throwaway hidden probe context is lost beforehand (S10).
		if (!overlay && !isWebGLAvailable()) {
			console.error('WebGL is unavailable — showing fallback');
			webglError = true;
			return;
		}

		let cancelled = false;
		let stableVisible = false;
		let workaroundReady = !overlay;
		let overlayWebglChecked = false;
		let thumbnailsScheduled = false;
		let cancelGate: (() => void) | undefined;

		const scheduleThumbnails = () => {
			if (thumbnailsScheduled) return;
			thumbnailsScheduled = true;
			// Pre-generate thumbnails for models without previews. Wait for storage
			// init first, otherwise saved previews look missing and get regenerated.
			// The shared run dedupes overlapping mounts and stops if this one unmounts.
			vrmGalleryStore.whenReady().then(() => {
				if (cancelled) return;
				const modelsNeedingThumbnails = vrmGalleryStore.models.filter((m) => !m.previewUrl);
				if (modelsNeedingThumbnails.length > 0) {
					preGenerateThumbnails(
						modelsNeedingThumbnails,
						(modelId, dataUrl) => {
							if (!cancelled) vrmGalleryStore.setModelPreview(modelId, dataUrl);
						},
						{ isCancelled: () => cancelled }
					);
				}
			});
		};

		const probeOverlayWebGL = () => {
			const candidates = getOverlayRendererOptionsCandidates({ overlay, webkitCompositing });
			for (let index = 0; index < candidates.length; index += 1) {
				const probe = probeWebGLContext(candidates[index]);
				if (!probe.available) continue;
				pendingProbeRelease?.();
				pendingProbeRelease = probe.release;
				if (index > 0 && webkitCompositing) {
					// Keep the legacy renderer options that actually created a context.
					webkitCompositing = false;
				}
				return true;
			}
			return false;
		};

		const mountWhenReady = () => {
			if (cancelled || mounted || !stableVisible || !workaroundReady) return;
			if (overlay && !overlayWebglChecked) {
				overlayWebglChecked = true;
				if (!probeOverlayWebGL()) {
					console.error('WebGL is unavailable — showing fallback');
					webglError = true;
					return;
				}
				scheduleThumbnails();
			}
			mounted = true;
		};

		if (!overlay) scheduleThumbnails();

		// The renderer options are fixed when the WebGL context is created, so the
		// overlay resolves the cached environment flag before <Canvas> mounts.
		// The wait is bounded: a pending or failed lookup falls back to the legacy
		// renderer options and any late result for this mount is ignored.
		// Other scenes keep their renderer unchanged and mount immediately.
		if (overlay) {
			void resolveWithin(
				getPlatformWorkarounds().then((workarounds) => workarounds.webkitCompositing),
				OVERLAY_WORKAROUNDS_TIMEOUT_MS,
				false
			).then((enabled) => {
				if (cancelled) return;
				webkitCompositing = enabled;
				workaroundReady = true;
				mountWhenReady();
			});
		}

		// Linux floating avatar only: WebKitGTK + NVIDIA crashed (SIGFPE in libnvidia-eglcore)
		// right after the hidden overlay became visible. Create the renderer once the window is
		// visible and its size has been valid and stable for a few frames.
		if (overlay && isLinuxDesktop()) {
			cancelGate = whenStableVisible(browserReadyEnv(), () => {
				stableVisible = true;
				mountWhenReady();
			});
		} else {
			stableVisible = true;
			mountWhenReady();
		}

		return () => {
			cancelled = true;
			cancelGate?.();
			pendingProbeRelease?.();
			pendingProbeRelease = null;
			const renderer = sceneRenderer;
			sceneRenderer = null;
			if (renderer) {
				// Threlte disposes the renderer but never forces the context loss;
				// WebKitGTK keeps the old context alive and the next Canvas adds another.
				contextDisposed = true;
				renderer.setAnimationLoop(null);
				renderer.dispose();
				renderer.forceContextLoss();
			}
		};
	});
</script>

<div class="vrm-scene" data-model-url={vrmStore.effectiveModelUrl ?? ''}>
	{#if mounted && !webglError}
		<Canvas {createRenderer} toneMapping={NoToneMapping}>
			<!-- Session management only: XR renders children solely while presenting,
			     so the scene lives beside it and stays mounted in both modes -->
			<XR
				offerSession={false}
				enterGrantedSession={false}
				onsessionstart={() => arStore.setActive(true)}
				onsessionend={() => arStore.setActive(false)}
			/>
			<Scene {centered} {locked} {overlay} {framing} />
		</Canvas>
	{:else if webglError}
		<div class="vrm-scene-fallback">
			<p>WebGL is unavailable on this device or browser.</p>
			<button onclick={() => window.location.reload()}>Reload</button>
		</div>
	{/if}
</div>

<style>
	.vrm-scene {
		width: 100%;
		height: 100%;
	}

	.vrm-scene-fallback {
		width: 100%;
		height: 100%;
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
		align-items: center;
		justify-content: center;
		padding: 1rem;
		text-align: center;
	}
</style>
