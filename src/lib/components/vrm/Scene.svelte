<script lang="ts">
	import { applyChatFraming, type ChatFrame } from './chat-framing';
	import {
		buildRestTorsoEnvelope,
		projectRestTorsoContour,
		type RestTorsoEnvelope
	} from './avatar-stage-measurement';
	// Minimal viewer scene: one white directional light, flat backdrop,
	// grid + axes helpers, free orbit controls. No post-processing.
	import { T, useThrelte, useTask } from '@threlte/core';
	import { useXR } from '@threlte/xr';
	import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
	import {
		ShaderMaterial,
		Color,
		Box3,
		Vector3,
		Vector2,
		Raycaster,
		PerspectiveCamera,
		Group,
		type Object3D
	} from 'three';
	import type { VRM } from '@pixiv/three-vrm';
	import ArPlacement from './ArPlacement.svelte';
	import VrmModel from './VrmModel.svelte';
	import { vrmStore } from '$lib/stores/vrm.svelte';
	import { vrmGalleryStore } from '$lib/stores/vrm-gallery.svelte';
	import { modHostStore } from '$lib/stores/mod-host.svelte';
	import { chatHintStore } from '$lib/stores/chat-hint.svelte';
	import { companionWarningMessageKey } from '$lib/services/mod-host/screens';
	import { resolveCompanionAvatarWhenReady } from '$lib/services/avatar-projection';
	import * as m from '$lib/paraglide/messages';
	import { displayStore } from '$lib/stores/display.svelte';
	import {
		AVATAR_STAGE_REFERENCE_EVENT,
		FULL_AVATAR_BAND_BOTTOM,
		FULL_AVATAR_BAND_TOP,
		sanitizeAvatarStageReference,
		stableReferenceKey,
		type AvatarStageReference
	} from '$lib/components/chat/full-avatar-layout';
	import { photomodeStore, type CaptureOptions } from '$lib/stores/photomode.svelte';
	import { bucketTouchZone } from '$lib/services/photo-touch';
	import {
		drawPhotoFrame,
		drawPhotoBackground,
		drawPhotoVignette,
		drawPhotoStickers
	} from '$lib/services/photo-capture';
	import { drawSceneBackground } from '$lib/services/scene-backgrounds';
	import { PHOTO_FILTERS } from '$lib/stores/photomode.svelte';
	import { onMount, untrack } from 'svelte';

	// Floor tint per theme; the backdrop itself follows the page canvas token
	const FLOOR_COLORS = { light: '#000000', dark: '#ffffff' };

	// Soft studio floor: a disc that fades out toward its edge
	const floorVertexShader = `
		varying vec2 vUv;
		void main() {
			vUv = uv;
			gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
		}
	`;

	const floorFragmentShader = `
		uniform vec3 uColor;
		uniform float uOpacity;
		varying vec2 vUv;
		void main() {
			float dist = length(vUv - 0.5);
			float alpha = uOpacity * smoothstep(0.5, 0.1, dist);
			gl_FragColor = vec4(uColor, alpha);
		}
	`;

	interface Props {
		centered?: boolean;
		locked?: boolean;
		overlay?: boolean;
		framing?: ChatFrame;
	}

	// Part 6 T3/S5: cache the rest-pose torso geometry once per model.
	function createRestPoseEnvelope(vrm: VRM): RestTorsoEnvelope | null {
		const humanoid = vrm.humanoid;
		if (!humanoid) return null;
		const torsoNames = ['spine', 'chest', 'upperChest', 'leftShoulder', 'rightShoulder'] as const;
		const torsoBones = new Set<Object3D>();
		for (const name of torsoNames) {
			const bone = humanoid.getRawBoneNode(name);
			if (bone) torsoBones.add(bone);
		}
		if (torsoBones.size === 0) return null;
		return buildRestTorsoEnvelope(vrm.scene, torsoBones);
	}

	let { centered = false, locked = false, overlay = false, framing }: Props = $props();

	const modelUrl = $derived(vrmStore.effectiveModelUrl);

	// Missing/foreign avatars warn only after gallery readiness, once per view/revision.
	let warnedAvatarKey = '';
	$effect(() => {
		const view = modHostStore.companionView;
		const revision = view?.revision ?? 0;
		const roles = view?.roles;
		const ready = vrmGalleryStore.isReady;
		const failed = vrmGalleryStore.catalogFailed;
		void vrmGalleryStore.models;
		if (!ready) { warnedAvatarKey = ''; return; }
		let cancelled = false;
		void resolveCompanionAvatarWhenReady(roles, vrmGalleryStore.whenReady(), () => ({
			failed, lookup: (id) => vrmGalleryStore.lookupModel(id)
		})).then((resolution) => {
			if (cancelled) return;
			if (resolution.warnings.length === 0) { warnedAvatarKey = ''; return; }
			const warning = resolution.warnings[0];
			const key = `${revision}:${warning.id}:${warning.reason}`;
			if (key === warnedAvatarKey) return;
			warnedAvatarKey = key;
			chatHintStore.showHint(m[companionWarningMessageKey(warning.code)]());
		});
		return () => { cancelled = true; };
	});

	const { camera, renderer, scene, size, autoRenderTask } = useThrelte();
	const { isPresenting } = useXR();
	let controls = $state.raw<OrbitControls | null>(null);
	let modelRoot = $state<Group | undefined>();
	let poseEnvelope = $state.raw<RestTorsoEnvelope | null>(null);
	let poseEnvelopeVrm = $state.raw<VRM | null>(null);
	let modelGeneration = 0;
	let publishedRestKey = '';

	$effect(() => {
		const vrm = vrmStore.vrm;
		void vrmStore.effectiveModelUrl;
		modelGeneration += 1;
		publishedRestKey = '';
		poseEnvelope = vrm ? createRestPoseEnvelope(vrm) : null;
		poseEnvelopeVrm = vrm;
	});

	// Dark mode detection
	let isDarkMode = $state(false);
	let backgroundColor = $state('');

	onMount(() => {
		const checkDarkMode = () => {
			isDarkMode = document.documentElement.classList.contains('dark');
			backgroundColor = getComputedStyle(document.documentElement).getPropertyValue('--bg-page').trim();
		};
		checkDarkMode();

		const observer = new MutationObserver(checkDarkMode);
		observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

		// Photo-mode capture: render one supersampled frame in place and read the
		// canvas synchronously in the same task before any await, so it works even
		// when preserveDrawingBuffer is off (gated overlay). Composite background
		// and frame on a 2D canvas and hand back a PNG blob. Restores the live
		// pixel ratio after.
		function defaultCaptureColor(): string {
			const probe = document.createElement('span');
			probe.style.backgroundColor = 'var(--bg-page)';
			document.documentElement.appendChild(probe);
			const resolved = getComputedStyle(probe).backgroundColor;
			probe.remove();
			if (resolved && resolved !== 'rgba(0, 0, 0, 0)') return resolved;
			const specified = backgroundColor.trim();
			return specified && !specified.includes('var(') ? specified : '#F3F2EE';
		}
		const unregisterCapture = photomodeStore.registerCapture(async (options: CaptureOptions) => {
			if (!renderer || !scene || !camera.current) return null;
			const glCanvas = renderer.domElement;
			const prevRatio = renderer.getPixelRatio();
			// Cap the supersample so width/height never exceed the GPU texture limit
			const maxTex = renderer.capabilities.maxTextureSize;
			const scale = Math.min(
				options.scale,
				maxTex / glCanvas.width || 1,
				maxTex / glCanvas.height || 1
			);
			try {
				if (scale !== 1) {
					renderer.setPixelRatio(prevRatio * scale);
				}
				renderer.render(scene, camera.current);

				const out = document.createElement('canvas');
				out.width = glCanvas.width;
				out.height = glCanvas.height;
				const ctx = out.getContext('2d');
				if (!ctx) return null;
				// The color filter covers the scene and background; stickers and
				// frames sit on top unfiltered, like real stickers would
				const filterCss = PHOTO_FILTERS[options.filter]?.css ?? 'none';
				ctx.filter = filterCss;
				// Patterns scale by CSS-to-capture pixel ratio so they bake at the
				// same visual size the preview shows
				const pixelScale = out.width / (glCanvas.clientWidth || out.width);
				if (options.background.type === 'room' && displayStore.sceneBackground.type !== 'default') {
					// Photo 'room' over a customized scene: composite the scene's own
					// background, which the transparent GL canvas does not carry
					drawSceneBackground(
						ctx,
						out.width,
						out.height,
						displayStore.sceneBackground,
						pixelScale,
						displayStore.activeBackgroundImage?.bitmap
					);
				} else if (options.background.type === 'room') {
					// Default scene: the live canvas stays transparent so the CSS stage
					// art shows through. Capture cannot see that art, so bake the page
					// color instead of a transparent or black plate.
					ctx.fillStyle = defaultCaptureColor();
					ctx.fillRect(0, 0, out.width, out.height);
				} else {
					drawPhotoBackground(ctx, out.width, out.height, options.background, pixelScale);
				}
				ctx.drawImage(glCanvas, 0, 0);
				ctx.filter = 'none';
				if (options.vignette) drawPhotoVignette(ctx, out.width, out.height);
				drawPhotoFrame(ctx, out.width, out.height, options.frame);
				await drawPhotoStickers(ctx, out.width, out.height, options.stickers);

				return await new Promise<Blob | null>((resolve) =>
					out.toBlob((blob) => resolve(blob), 'image/png')
				);
			} finally {
				if (scale !== 1) {
					renderer.setPixelRatio(prevRatio);
					renderer.render(scene, camera.current);
				}
			}
		});

		// Tap reactions (universal, chat view and photo mode alike): commit the
		// raycast target at pointerdown (the camera can drift before pointerup),
		// fire only if the gesture stays a tap so orbit drags never trigger her.
		const canvas = renderer?.domElement;
		let tapCandidate: { zone: ReturnType<typeof bucketTouchZone>; x: number; y: number; at: number } | null = null;
		const raycaster = new Raycaster();
		const pointerNdc = new Vector2();

		function onPointerDown(e: PointerEvent) {
			// The overlay window handles dragging separately, and
			// XR sessions own their input
			if (overlay || renderer?.xr.isPresenting || !renderer || !camera.current) return;
			const vrm = vrmStore.vrm;
			if (!vrm) return;
			const rect = renderer.domElement.getBoundingClientRect();
			pointerNdc.set(
				((e.clientX - rect.left) / rect.width) * 2 - 1,
				-((e.clientY - rect.top) / rect.height) * 2 + 1
			);
			raycaster.setFromCamera(pointerNdc, camera.current);
			const hits = raycaster.intersectObject(vrm.scene, true);
			if (hits.length === 0) {
				tapCandidate = null;
				return;
			}
			tapCandidate = {
				zone: bucketTouchZone(vrm, hits[0].point),
				x: e.clientX,
				y: e.clientY,
				at: performance.now()
			};
		}

		function onPointerUp(e: PointerEvent) {
			if (!tapCandidate) return;
			const moved = Math.hypot(e.clientX - tapCandidate.x, e.clientY - tapCandidate.y);
			const elapsed = performance.now() - tapCandidate.at;
			if (tapCandidate.zone && moved < 8 && elapsed < 450) {
				vrmStore.requestReaction(tapCandidate.zone);
			}
			tapCandidate = null;
		}

		canvas?.addEventListener('pointerdown', onPointerDown);
		canvas?.addEventListener('pointerup', onPointerUp);

		// Set transparent background for overlay mode
		if (overlay) {
			if (scene) {
				scene.background = null;
			}
			// Ensure renderer clears to transparent (the gated overlay already
			// set this at renderer creation so the first frame is transparent)
			if (renderer) {
				renderer.setClearColor(0x000000, 0);
			}
		}

		return () => {
			observer.disconnect();
			unregisterCapture();
			canvas?.removeEventListener('pointerdown', onPointerDown);
			canvas?.removeEventListener('pointerup', onPointerUp);
		};
	});

	// Photo mode is a plain-screen feature: entering it during an AR/XR
	// session ends the session first, so the shot always composes against the
	// regular scene and never AR passthrough. The existing isPresenting effect
	// then re-enables the orbit controls and re-applies the framing.
	$effect(() => {
		if (photomodeStore.active && $isPresenting) {
			renderer?.xr
				.getSession()
				?.end()
				.catch(() => {
					// Session may already be winding down; nothing to do
				});
		}
	});

	// Any custom backdrop (photo override, or the persistent scene background)
	// clears the GL canvas to transparent; the page shows a CSS preview behind
	// it and captures composite the same background, so what you see is what
	// you save. Photo 'room' means "whatever the scene shows", including a
	// customized scene background. The default companion plate is CSS stage art
	// (grid + arcs), not an opaque GL color, so that case clears transparent too.
	const sceneBgActive = $derived(!overlay && displayStore.sceneBackground.type !== 'default');
	const photoTransparent = $derived(
		(photomodeStore.active && photomodeStore.background.type !== 'room') || sceneBgActive
	);
	const defaultStageClear = $derived(
		displayStore.sceneBackground.type === 'default' &&
			!(photomodeStore.active && photomodeStore.background.type !== 'room')
	);

	$effect(() => {
		if (!renderer || overlay) return;
		if (photoTransparent || defaultStageClear) {
			// Renderer is created with alpha:true, so clear alpha 0 lets the CSS
			// stage art show through. Never restore an opaque clear: that breaks
			// AR passthrough and the default companion grid.
			renderer.setClearColor(0x000000, 0);
			if (defaultStageClear && scene) scene.background = null;
			return () => {
				renderer.setClearColor(0x000000, 0);
			};
		}
	});

	// One material for the life of the scene; only its color uniform changes on
	// theme toggle. Rebuilding it per toggle (the old $derived.by) orphaned a GPU
	// shader program each time.
	const floorMaterial = new ShaderMaterial({
		uniforms: {
			uColor: { value: new Color(FLOOR_COLORS.light) },
			uOpacity: { value: 0.06 }
		},
		vertexShader: floorVertexShader,
		fragmentShader: floorFragmentShader,
		transparent: true,
		depthWrite: false
	});

	$effect(() => {
		(floorMaterial.uniforms.uColor.value as Color).set(isDarkMode ? FLOOR_COLORS.dark : FLOOR_COLORS.light);
	});

	onMount(() => () => floorMaterial.dispose());

	// --- Camera auto-fit ---
	// Frames each model by its actual proportions: bottom of frame around the
	// upper thigh, top of the head just under the top of the screen. User
	// settings (fov/zoom/height) adjust on top of the fitted framing.
	// Overlay windows frame very differently, so they keep their own profile
	const camSettings = $derived(overlay ? displayStore.overlayCamera : displayStore.camera);

	$effect(() => {
		const cam = $camera;
		if (!(cam instanceof PerspectiveCamera) || $isPresenting) return;
		applyChatFraming(cam, $size, overlay || photomodeStore.active ? undefined : framing);
	});

	function computeFit(vrm: VRM): { center: number; halfSpan: number } {
		vrm.scene.updateWorldMatrix(true, true);
		const box = new Box3().setFromObject(vrm.scene);
		const headTop = box.max.y;

		// Thigh line from the raw skeleton (world matrices are valid right after
		// updateWorldMatrix, unlike the normalized rig at load time); fall back
		// to a proportional guess
		let thighY = headTop * 0.45;
		const upperLeg =
			vrm.humanoid?.getRawBoneNode('leftUpperLeg') ??
			vrm.humanoid?.getNormalizedBoneNode('leftUpperLeg');
		if (upperLeg) {
			const p = new Vector3();
			upperLeg.getWorldPosition(p);
			thighY = p.y * 0.92;
		}

		const top = headTop + (headTop - thighY) * 0.04;
		return { center: (top + thighY) / 2, halfSpan: (top - thighY) / 2 };
	}

	function applyCamera() {
		// The XR session owns the camera while presenting
		if (renderer?.xr.isPresenting) return;
		const cam = camera.current;
		if (!(cam instanceof PerspectiveCamera)) return;

		const s = overlay ? displayStore.overlayCamera : displayStore.camera;
		cam.fov = s.fov;
		cam.updateProjectionMatrix();

		const vrm = vrmStore.vrm;
		const fit = vrm ? computeFit(vrm) : { center: 1.0, halfSpan: 0.55 };
		const distance = fit.halfSpan / Math.tan((s.fov * Math.PI) / 360) / s.zoom;
		const targetY = fit.center + s.height;

		cam.position.set(s.panX, targetY, distance);
		if (controls) {
			controls.target.set(s.panX, targetY, 0);
			controls.update();
		} else {
			cam.lookAt(s.panX, targetY, 0);
		}
	}

	// Re-frame when the model or the camera settings change. In photo mode the
	// user owns the framing, so FOV changes only adjust the lens in place
	// instead of snapping the camera back to the fitted position.
	$effect(() => {
		void vrmStore.vrm;
		void camSettings.fov;
		void camSettings.zoom;
		void camSettings.height;
		void camSettings.panX;
		if (photomodeStore.active) {
			const cam = camera.current;
			if (cam instanceof PerspectiveCamera) {
				cam.fov = photomodeStore.photoFov ?? camSettings.fov;
				cam.updateProjectionMatrix();
			}
			return;
		}
		applyCamera();
	});

	// The dock's reset chip explicitly asks for the fitted framing back
	$effect(() => {
		void photomodeStore.reframeCounter;
		if (photomodeStore.active) applyCamera();
	});

	// Photo-mode camera profile: damping for deliberate motion, a wider zoom
	// range for close portraits and full-body shots, and a polar clamp that
	// keeps the camera above the floor. Exiting restores the chat profile and
	// re-applies the fitted framing.
	$effect(() => {
		if (!controls) return;
		if (photomodeStore.active) {
			controls.enableDamping = true;
			controls.dampingFactor = 0.08;
			controls.minDistance = 0.3;
			controls.maxDistance = 8;
			controls.minPolarAngle = 0.05;
			controls.maxPolarAngle = Math.PI * 0.6;
			return () => {
				if (!controls) return;
				controls.enableDamping = false;
				controls.minDistance = 0;
				controls.maxDistance = Infinity;
				controls.minPolarAngle = 0;
				controls.maxPolarAngle = Math.PI;
				applyCamera();
			};
		}
	});

	// Setup OrbitControls (skip when locked)
	$effect(() => {
		if (locked) return;

		if (camera.current && renderer) {
			const orbit = new OrbitControls(camera.current, renderer.domElement);
			orbit.screenSpacePanning = true;
			controls = orbit;
			// applyCamera reads controls; don't let this effect subscribe to its own write
			untrack(applyCamera);

			return () => {
				orbit.dispose();
				controls = null;
			};
		}
	});

	// Orbit controls fight the XR camera; disable them while presenting and
	// re-apply the fitted framing when the session ends
	$effect(() => {
		if (!controls) return;
		controls.enabled = !$isPresenting;
		if (!$isPresenting) applyCamera();
	});

	/**
	 * Project the rest-pose torso contour once per (model, viewport, display
	 * mode). The live animation never feeds this path, so the published cards
	 * stay still across every animation frame without disturbing the live pose.
	 */
	function publishRestReference() {
		if (overlay || photomodeStore.active) {
			publishedRestKey = '';
			return;
		}
		const vrm = vrmStore.vrm;
		const envelope = poseEnvelope;
		const cam = camera.current;
		const canvas = renderer?.domElement;
		if (!vrm || !envelope || poseEnvelopeVrm !== vrm || !canvas || !(cam instanceof PerspectiveCamera)) return;
		const rect = canvas.getBoundingClientRect();
		const width = canvas.clientWidth || rect.width;
		const height = canvas.clientHeight || rect.height;
		if (width <= 0 || height <= 0) return;
		const modelKey = vrmStore.effectiveModelUrl ?? '';
		const displayMode = `${displayStore.chatDisplayMode}:${displayStore.chatWindowSplit}:${displayStore.sidebarPosition}`;
		const key = stableReferenceKey({
			viewportWidth: width,
			viewportHeight: height,
			modelKey,
			displayMode,
			modelGeneration
		});
		if (key === publishedRestKey) return;
		vrm.scene.updateWorldMatrix(true, true);
		cam.updateMatrixWorld();
		cam.updateProjectionMatrix();
		const contour = projectRestTorsoContour(
			envelope,
			cam,
			{ left: 0, top: 0, width, height },
			{ top: height * FULL_AVATAR_BAND_TOP, bottom: height * FULL_AVATAR_BAND_BOTTOM }
		);
		if (!contour) return;
		const center = (contour.left + contour.right) / 2;
		const half = Math.max(center - contour.left, contour.right - center);
		const reference = sanitizeAvatarStageReference({
			bodyLeft: center - half,
			bodyRight: center + half,
			viewportWidth: width,
			viewportHeight: height,
			modelKey,
			displayMode
		});
		if (!reference) return;
		publishedRestKey = key;
		if (typeof window === 'undefined') return;
		window.dispatchEvent(
			new CustomEvent<AvatarStageReference>(AVATAR_STAGE_REFERENCE_EVENT, { detail: reference })
		);
	}

	// Measure rest-pose geometry only when model, viewport or mode changes.
	useTask(
		() => {
			publishRestReference();
		},
		{ before: autoRenderTask }
	);

	useTask(() => {
		if (controls?.enabled) controls.update();
	});
</script>

<!-- Camera - auto-fitted to the model once it loads -->
<T.PerspectiveCamera manual makeDefault position={[0, 1.1, 2]} fov={camSettings.fov} near={0.1} far={1000} />

<!-- Backdrop + floor (hidden in overlay mode, AR passthrough, and photo
     backgrounds, which render through a transparent canvas + composite).
     Default scene background is the CSS stage grid and arcs, so this opaque
     plate stays off unless a non-default color is actually attached. -->
{#if !overlay && !$isPresenting && !photoTransparent && backgroundColor && displayStore.sceneBackground.type !== 'default'}
	<T.Color attach="background" args={[backgroundColor]} />
{/if}
{#if !overlay && !$isPresenting && !(photomodeStore.active && photomodeStore.background.type !== 'room')}
	<!-- The floor disc stays over the persistent scene background so she keeps
	     her grounding in daily use; photo overrides hide it for clean shots -->
	<T.Mesh rotation.x={-Math.PI / 2} position.y={0}>
		<T.CircleGeometry args={[2.5, 64]} />
		<T is={floorMaterial} />
	</T.Mesh>
{/if}

<!-- Single white directional light. Math.PI matches the legacy-lighting
     intensity 1 the classic three-vrm viewers were tuned against. -->
<T.DirectionalLight intensity={Math.PI} position={[1, 1, 1]} />

<!-- VRM Model, wrapped so AR placement can move/scale it without remounting -->
<T.Group bind:ref={modelRoot}>
	{#if modelUrl}
		<VrmModel url={modelUrl} />
	{/if}
</T.Group>

{#if $isPresenting && modelRoot}
	<ArPlacement root={modelRoot} />
{/if}
