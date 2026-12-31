<script lang="ts">
	import { applyChatFraming, type ChatFrame } from './chat-framing';
	import {
		buildAvatarPoseEnvelope,
		createPoseStripAccumulator,
		mergePoseStripEnvelope,
		poseContoursFromStripEnvelope,
		projectPoseStripEnvelope,
		type AvatarPoseEnvelope,
		type PoseStripEnvelope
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
		Quaternion,
		AnimationClip,
		AnimationMixer,
		Raycaster,
		PerspectiveCamera,
		Group,
		type Object3D
	} from 'three';
	import type { VRM } from '@pixiv/three-vrm';
	import { createVRMAnimationClip, type VRMAnimation } from '@pixiv/three-vrm-animation';
	import { loadVrmAnimation } from '$lib/services/vrm-animations';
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
		AVATAR_STAGE_BAND_REQUEST_EVENT,
		AVATAR_STAGE_REFERENCE_EVENT,
		advanceStableReferenceFreeze,
		createStableReferenceFreeze,
		getAvatarStageBandRequest,
		sanitizeAvatarStageReference,
		stableReferenceKey,
		type AvatarBandRequest,
		type AvatarStageReference,
		type StableReferenceFreezeState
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

	// Part 5 T1/L14: build a cached bone-local slice envelope once per model.
	function createAvatarPoseEnvelope(vrm: VRM): AvatarPoseEnvelope | null {
		const humanoid = vrm.humanoid;
		if (!humanoid) return null;
		const bodyNames = [
			'spine',
			'chest',
			'upperChest',
			'leftShoulder',
			'rightShoulder',
			'leftUpperArm',
			'rightUpperArm',
			'leftLowerArm',
			'rightLowerArm',
			'leftHand',
			'rightHand'
		] as const;
		const faceNames = ['head', 'neck'] as const;
		const bodyBones = new Set<Object3D>();
		const faceBones = new Set<Object3D>();
		for (const name of bodyNames) {
			const bone = humanoid.getRawBoneNode(name);
			if (bone) bodyBones.add(bone);
		}
		for (const name of faceNames) {
			const bone = humanoid.getRawBoneNode(name);
			if (bone) faceBones.add(bone);
		}
		if (bodyBones.size === 0) return null;
		return buildAvatarPoseEnvelope(vrm.scene, bodyBones, faceBones);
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
	let poseEnvelope = $state.raw<AvatarPoseEnvelope | null>(null);
	let poseEnvelopeVrm = $state.raw<VRM | null>(null);
	let pendingBandRequest: AvatarBandRequest | null = null;
	let modelGeneration = 0;
	let stableKey = '';
	let stableFrozen = false;
	let stableLoading = false;
	let useFallbackSampling = false;
	let fallbackFreeze: StableReferenceFreezeState = createStableReferenceFreeze();
	let stripAccumulator: PoseStripEnvelope | null = null;
	let frozenBandsKey = '';
	let publishedReferenceKey = '';

	function resetStableReferenceState() {
		stableKey = '';
		stableFrozen = false;
		stableLoading = false;
		useFallbackSampling = false;
		fallbackFreeze = createStableReferenceFreeze();
		stripAccumulator = null;
		frozenBandsKey = '';
		publishedReferenceKey = '';
	}

	$effect(() => {
		const vrm = vrmStore.vrm;
		void vrmStore.effectiveModelUrl;
		modelGeneration += 1;
		resetStableReferenceState();
		poseEnvelope = vrm ? createAvatarPoseEnvelope(vrm) : null;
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

	const POSE_MARGIN_PX = 1;
	const POSE_QUANTUM_PX = 2;
	// Extra safety around the sampled idle union so un-sampled idle sway stays
	// clear; the face gets a wider margin than the body.
	const POSE_BODY_MARGIN_PX = 8;
	const POSE_FACE_MARGIN_PX = 24;

	const quantizeOutward = (value: number, roundUp: boolean) => {
		const scaled = value / POSE_QUANTUM_PX;
		const result = (roundUp ? Math.ceil(scaled) : Math.floor(scaled)) * POSE_QUANTUM_PX;
		return Object.is(result, -0) ? 0 : result;
	};

	function bandsKeyFor(request: AvatarBandRequest): string {
		return request.bands.map((band) => `${band.top}:${band.bottom}`).join(',');
	}

	function buildReferenceFromEnvelope(
		envelope: PoseStripEnvelope,
		request: AvatarBandRequest,
		width: number,
		height: number
	): AvatarStageReference | null {
		const contours = poseContoursFromStripEnvelope(
			envelope,
			request.bands,
			POSE_MARGIN_PX + POSE_BODY_MARGIN_PX,
			POSE_MARGIN_PX + POSE_FACE_MARGIN_PX
		);
		if (!contours) return null;
		const faceLeft = quantizeOutward(contours.faceLeft, false);
		const faceRight = quantizeOutward(contours.faceRight, true);
		const faceTop = quantizeOutward(contours.faceTop, false);
		const faceBottom = quantizeOutward(contours.faceBottom, true);
		if (faceLeft >= faceRight) return null;
		if (!Number.isFinite(faceTop) || !Number.isFinite(faceBottom) || faceTop >= faceBottom) return null;
		let bodyLeft = Infinity;
		let bodyRight = -Infinity;
		const bands = contours.bands.map((band) => {
			const left = quantizeOutward(band.bodyLeft, false);
			const right = quantizeOutward(band.bodyRight, true);
			if (left < bodyLeft) bodyLeft = left;
			if (right > bodyRight) bodyRight = right;
			return { top: band.top, bottom: band.bottom, bodyLeft: left, bodyRight: right };
		});
		if (!Number.isFinite(bodyLeft) || !Number.isFinite(bodyRight) || bodyLeft >= bodyRight) return null;
		return sanitizeAvatarStageReference({
			bodyLeft,
			bodyRight,
			faceLeft,
			faceRight,
			faceTop,
			faceBottom,
			bands,
			viewportWidth: width,
			viewportHeight: height,
			modelKey: request.modelKey,
			displayMode: request.displayMode
		});
	}

	function dispatchEnvelopeReference(
		envelope: PoseStripEnvelope,
		request: AvatarBandRequest,
		width: number,
		height: number,
		key: string
	) {
		const referenceKey = `${key}|${bandsKeyFor(request)}`;
		if (referenceKey === publishedReferenceKey) return;
		const reference = buildReferenceFromEnvelope(envelope, request, width, height);
		if (!reference || typeof window === 'undefined') return;
		publishedReferenceKey = referenceKey;
		window.dispatchEvent(
			new CustomEvent<AvatarStageReference>(AVATAR_STAGE_REFERENCE_EVENT, { detail: reference })
		);
	}

	interface RigPoseSnapshot {
		node: Object3D;
		position: Vector3;
		quaternion: Quaternion;
		scale: Vector3;
	}

	function captureRigPose(root: Object3D): RigPoseSnapshot[] {
		const snapshot: RigPoseSnapshot[] = [];
		root.traverse((node) => {
			snapshot.push({
				node,
				position: node.position.clone(),
				quaternion: node.quaternion.clone(),
				scale: node.scale.clone()
			});
		});
		return snapshot;
	}

	function restoreRigPose(snapshot: RigPoseSnapshot[]) {
		for (const pose of snapshot) {
			pose.node.position.copy(pose.position);
			pose.node.quaternion.copy(pose.quaternion);
			pose.node.scale.copy(pose.scale);
		}
	}

	/**
	 * Sample every idle loop over its full duration offscreen (restoring the live
	 * pose synchronously) and return the frozen union strip envelope. This covers
	 * idle sway/face motion that a short live settle window would miss.
	 */
	async function prepareStableEnvelope(
		vrm: VRM,
		envelope: AvatarPoseEnvelope,
		cam: PerspectiveCamera,
		width: number,
		height: number,
		key: string
	): Promise<PoseStripEnvelope | null> {
		const urls = [...vrmStore.idleAnimationUrls];
		if (urls.length === 0) return null;
		const loaded = await Promise.all(
			urls.map(async (url) => {
				try {
					return await loadVrmAnimation(url);
				} catch {
					return null;
				}
			})
		);
		if (stableKey !== key || poseEnvelopeVrm !== vrm) return null;
		const animations = loaded.filter((animation): animation is VRMAnimation => Boolean(animation));
		if (animations.length === 0) return null;
		const humanoid = vrm.humanoid;
		const normalizedRoot = humanoid.normalizedHumanBonesRoot;
		if (!normalizedRoot) return null;
		const nodeNames = new Set<string>();
		normalizedRoot.traverse((node) => {
			if (node.name) nodeNames.add(node.name);
		});
		const accumulator = createPoseStripAccumulator({ left: 0, top: 0, width, height });
		const snapshot = captureRigPose(normalizedRoot);
		let merged = false;
		try {
			for (const animation of animations) {
				let clip: AnimationClip;
				try {
					clip = createVRMAnimationClip(animation, vrm);
				} catch {
					continue;
				}
				if (!clip || clip.duration <= 0) continue;
				const tracks = clip.tracks.filter((track) => {
					const dot = track.name.lastIndexOf('.');
					return dot > 0 && nodeNames.has(track.name.slice(0, dot));
				});
				if (tracks.length === 0) continue;
				const sampleCount = Math.min(16, Math.max(8, Math.ceil(clip.duration / 0.75)));
				const filtered = new AnimationClip(`${clip.name}:envelope`, clip.duration, tracks);
				const mixer = new AnimationMixer(normalizedRoot);
				const action = mixer.clipAction(filtered);
				action.play();
				for (let index = 0; index < sampleCount; index += 1) {
					const time = (clip.duration * index) / sampleCount;
					restoreRigPose(snapshot);
					action.time = time;
					mixer.update(0);
					normalizedRoot.updateWorldMatrix(true, true);
					humanoid.update();
					vrm.scene.updateWorldMatrix(true, true);
					const sample = projectPoseStripEnvelope(envelope, cam, {
						left: 0,
						top: 0,
						width,
						height
					});
					if (sample && mergePoseStripEnvelope(accumulator, sample)) merged = true;
				}
				mixer.stopAllAction();
			}
		} finally {
			restoreRigPose(snapshot);
			normalizedRoot.updateWorldMatrix(true, true);
			humanoid.update();
			vrm.scene.updateWorldMatrix(true, true);
		}
		if (!merged) return null;
		if (stableKey !== key || poseEnvelopeVrm !== vrm) return null;
		return accumulator;
	}

	function publishPoseReference() {
		if (overlay || photomodeStore.active) {
			if (stableKey !== '') resetStableReferenceState();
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
		const request = pendingBandRequest ?? getAvatarStageBandRequest();
		if (!request || request.bands.length === 0) {
			if (stableKey !== '') resetStableReferenceState();
			return;
		}
		if (
			Math.abs(request.viewportWidth - width) > 0.5 ||
			Math.abs(request.viewportHeight - height) > 0.5
		) {
			return;
		}
		const key = stableReferenceKey({
			viewportWidth: width,
			viewportHeight: height,
			modelKey: request.modelKey,
			displayMode: request.displayMode,
			modelGeneration
		});
		const bandsKey = bandsKeyFor(request);
		if (stableKey !== key) {
			resetStableReferenceState();
			stableKey = key;
			stableLoading = true;
			const pendingKey = key;
			void prepareStableEnvelope(vrm, envelope, cam, width, height, pendingKey)
				.then((prepared) => {
					if (stableKey !== pendingKey || poseEnvelopeVrm !== vrm) return;
					stableLoading = false;
					if (!prepared) {
						useFallbackSampling = true;
						return;
					}
					stripAccumulator = prepared;
					stableFrozen = true;
					const activeRequest = pendingBandRequest ?? getAvatarStageBandRequest();
					if (activeRequest && activeRequest.bands.length > 0) {
						frozenBandsKey = bandsKeyFor(activeRequest);
						dispatchEnvelopeReference(prepared, activeRequest, width, height, pendingKey);
					}
				})
				.catch(() => {
					if (stableKey !== pendingKey || poseEnvelopeVrm !== vrm) return;
					stableLoading = false;
					useFallbackSampling = true;
				});
			return;
		}
		if (stableFrozen && stripAccumulator) {
			// Frozen placement: ignore animation-driven frames. Only a new card
			// band request (new message) re-queries the frozen envelope.
			if (bandsKey !== frozenBandsKey) {
				frozenBandsKey = bandsKey;
				dispatchEnvelopeReference(stripAccumulator, request, width, height, key);
			}
			return;
		}
		if (stableLoading || !useFallbackSampling) return;
		// Fallback when no idle clip can be sampled: freeze the rest/current pose
		// after a short live settle window.
		vrm.scene.updateWorldMatrix(true, true);
		const sample = projectPoseStripEnvelope(envelope, cam, { left: 0, top: 0, width, height });
		if (!sample) return;
		const advanced = advanceStableReferenceFreeze(fallbackFreeze, key, performance.now());
		fallbackFreeze = advanced.state;
		if (advanced.keyChanged || !stripAccumulator) {
			stripAccumulator = createPoseStripAccumulator({ left: 0, top: 0, width, height });
			frozenBandsKey = '';
			publishedReferenceKey = '';
		}
		if (!mergePoseStripEnvelope(stripAccumulator, sample)) return;
		if (advanced.phase === 'freeze') {
			stableFrozen = true;
			frozenBandsKey = bandsKey;
			dispatchEnvelopeReference(stripAccumulator, request, width, height, key);
		}
	}

	onMount(() => {
		pendingBandRequest = getAvatarStageBandRequest();
		const onRequest = (event: Event) => {
			pendingBandRequest = (event as CustomEvent<AvatarBandRequest | null>).detail;
			publishPoseReference();
		};
		window.addEventListener(AVATAR_STAGE_BAND_REQUEST_EVENT, onRequest);
		return () => window.removeEventListener(AVATAR_STAGE_BAND_REQUEST_EVENT, onRequest);
	});

	// Measure current-frame posed boxes after VrmModel updates bones and before
	// rendering; publish only when quantized screen geometry changes.
	useTask(
		() => {
			publishPoseReference();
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
