import test from 'node:test';
import assert from 'node:assert/strict';
import {
	Bone,
	BufferGeometry,
	Float32BufferAttribute,
	Group,
	Matrix4,
	MeshBasicMaterial,
	PerspectiveCamera,
	SkinnedMesh,
	Skeleton,
	Uint16BufferAttribute,
	Vector3
} from 'three';
import {
	buildAvatarPoseEnvelope,
	createPoseStripAccumulator,
	mergePoseStripEnvelope,
	meshToSceneMatrix,
	poseContoursFromStripEnvelope,
	projectPoseBandContours,
	projectPoseStripEnvelope,
	sceneSpaceX
} from './avatar-stage-measurement.ts';

test('mesh extents are measured in scene space for scaled and rotated meshes', () => {
	const position = new Float32BufferAttribute([-20, 0, 0, 20, 0, 0], 3);
	const scratch = new Vector3();
	const scene = new Matrix4();
	const centimeters = new Matrix4().makeScale(0.01, 0.01, 0.01);
	const toScene = meshToSceneMatrix(scene, centimeters);
	assert.ok(Math.abs(sceneSpaceX(position, 0, toScene, scratch) + 0.2) < 1e-6);
	assert.ok(Math.abs(sceneSpaceX(position, 1, toScene, scratch) - 0.2) < 1e-6);
	const rotated = new Matrix4().makeRotationY(Math.PI / 2).multiply(centimeters);
	const rotatedToScene = meshToSceneMatrix(scene, rotated);
	assert.ok(Math.abs(sceneSpaceX(position, 1, rotatedToScene, scratch)) < 1e-6);
	const scaledScene = meshToSceneMatrix(new Matrix4().makeScale(2, 2, 2), centimeters);
	assert.ok(Math.abs(sceneSpaceX(position, 1, scaledScene, scratch) - 0.1) < 1e-6);
});

function makeSkinnedMesh(
	name: string,
	parentName: string,
	skeleton: Skeleton,
	positions: number[],
	skinIndices: number[]
) {
	const geometry = new BufferGeometry();
	geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
	geometry.setAttribute('skinIndex', new Uint16BufferAttribute(skinIndices, 4));
	geometry.setAttribute(
		'skinWeight',
		new Float32BufferAttribute(skinIndices.map(() => [1, 0, 0, 0]).flat(), 4)
	);
	const mesh = new SkinnedMesh(geometry, new MeshBasicMaterial());
	mesh.name = name;
	const parent = new Group();
	parent.name = parentName;
	parent.add(mesh);
	mesh.bind(skeleton, new Matrix4());
	return { parent, mesh };
}

function syntheticAvatar() {
	const root = new Group();
	const bones = [new Bone(), new Bone(), new Bone()];
	for (const bone of bones) root.add(bone);
	const skeleton = new Skeleton(bones, [new Matrix4(), new Matrix4(), new Matrix4()]);
	const body = makeSkinnedMesh(
		'Bodybaked',
		'Body',
		skeleton,
		[-0.25, 0, 0, 0.25, 0, 0, -0.25, 0.5, 0, 0.25, 0.5, 0],
		[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
	);
	const arm = makeSkinnedMesh(
		'Bodybaked_1',
		'Body',
		skeleton,
		[0.25, 0.2, 0, 0.5, 0.2, 0, 0.25, 0.5, 0, 0.5, 0.5, 0, 0.25, 0.8, 0, 0.5, 0.8, 0],
		[1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]
	);
	const face = makeSkinnedMesh(
		'Facebaked',
		'Face',
		skeleton,
		[-0.1, 0.5, 0, 0.1, 0.5, 0, -0.1, 0.8, 0, 0.1, 0.8, 0],
		[2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0]
	);
	root.add(body.parent, arm.parent, face.parent);
	root.updateMatrixWorld(true);
	return { root, bones, skeleton };
}

function camera() {
	const cam = new PerspectiveCamera(50, 1, 0.1, 100);
	cam.position.set(0, 0.4, 3);
	cam.lookAt(0, 0.4, 0);
	cam.updateMatrixWorld(true);
	cam.updateProjectionMatrix();
	return cam;
}

const viewport = { left: 0, top: 0, width: 800, height: 800 };

const bandRange = [{ top: 0, bottom: 800 }];

function sampleContours(envelope: ReturnType<typeof buildAvatarPoseEnvelope>, cam: PerspectiveCamera) {
	assert.ok(envelope);
	const contours = projectPoseBandContours(envelope, cam, viewport, bandRange);
	assert.ok(contours);
	return {
		bodyLeft: contours.bands[0].bodyLeft,
		bodyRight: contours.bands[0].bodyRight,
		faceLeft: contours.faceLeft,
		faceRight: contours.faceRight
	};
}

test('cached bone pose envelopes project independently posed left/right body, arm and face contours', () => {
	const { root, bones } = syntheticAvatar();
	const [bodyBone, armBone, headBone] = bones;
	const envelope = buildAvatarPoseEnvelope(
		root,
		new Set([bodyBone, armBone]),
		new Set([headBone])
	);
	assert.ok(envelope);
	// Body surface vertices/edges are cached directly; face hull slices stay
	// separate for the full face-safety guard.
	assert.ok(envelope.bodyPoints.length > 0);
	assert.ok(envelope.bodyEdges.length > 0);
	assert.ok(envelope.bodyPoints.some((point) => point.some((influence) => influence.bone === armBone)));
	for (const point of envelope.bodyPoints) {
		assert.ok(point.length > 0);
		assert.ok(point.every((influence) => Number.isFinite(influence.weight) && Number.isFinite(influence.x)));
	}

	const cam = camera();
	const rest = sampleContours(envelope, cam);

	// Moving only the arm bone outward expands the right side independently.
	armBone.position.x = 0.5;
	root.updateMatrixWorld(true);
	const armOut = sampleContours(envelope, cam);
	assert.ok(armOut.bodyRight > rest.bodyRight + 20);
	assert.ok(Math.abs(armOut.bodyLeft - rest.bodyLeft) < 2);
	assert.ok(Math.abs(armOut.faceLeft - rest.faceLeft) < 1);
	assert.ok(Math.abs(armOut.faceRight - rest.faceRight) < 1);

	// Moving the head shifts face safety left/right without needing a rebuild.
	headBone.position.x = -0.15;
	root.updateMatrixWorld(true);
	const movedFace = sampleContours(envelope, cam);
	assert.ok(movedFace.faceLeft < rest.faceLeft - 20);
	assert.ok(movedFace.faceRight < rest.faceRight - 20);
});

test('sparse skinned rectangle crossing the card band contributes its full body contour instead of face-only fallback', () => {
	const root = new Group();
	const bones = [new Bone(), new Bone()];
	for (const bone of bones) root.add(bone);
	const skeleton = new Skeleton(bones, [new Matrix4(), new Matrix4()]);
	const body = makeSkinnedMesh(
		'Bodybaked',
		'Body',
		skeleton,
		[-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0],
		[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
	);
	const face = makeSkinnedMesh(
		'Facebaked',
		'Face',
		skeleton,
		[-0.1, 0, 0, 0.1, 0, 0, -0.1, 0.05, 0, 0.1, 0.05, 0],
		[1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]
	);
	root.add(body.parent, face.parent);
	root.updateMatrixWorld(true);
	const envelope = buildAvatarPoseEnvelope(root, new Set([bones[0]]), new Set([bones[1]]));
	assert.ok(envelope);
	const cam = new PerspectiveCamera(50, 1, 0.1, 100);
	cam.position.set(0, 0, 5);
	cam.lookAt(0, 0, 0);
	cam.updateMatrixWorld(true);
	cam.updateProjectionMatrix();
	const viewport = { left: 0, top: 0, width: 1000, height: 1000 };
	const contours = projectPoseBandContours(envelope, cam, viewport, [{ top: 490, bottom: 510 }]);
	assert.ok(contours);
	const halfWidth = 500 / (5 * Math.tan((50 * Math.PI) / 360));
	assert.ok(
		Math.abs(contours.bands[0].bodyLeft - (500 - halfWidth)) < 1,
		`expected body left ${500 - halfWidth}, got ${contours.bands[0].bodyLeft}`
	);
	assert.ok(
		Math.abs(contours.bands[0].bodyRight - (500 + halfWidth)) < 1,
		`expected body right ${500 + halfWidth}, got ${contours.bands[0].bodyRight}`
	);
	assert.ok(contours.faceLeft > 470 && contours.faceRight < 530);
});

test('posed asymmetric crossing surface bounds the band without importing far out-of-band geometry', () => {
	const root = new Group();
	const bones = [new Bone(), new Bone(), new Bone()];
	for (const bone of bones) root.add(bone);
	const skeleton = new Skeleton(bones, [new Matrix4(), new Matrix4(), new Matrix4()]);
	const body = makeSkinnedMesh(
		'Bodybaked',
		'Body',
		skeleton,
		[-0.8, -1, 0, 0.4, -1, 0, -0.5, 1, 0, 0.9, 1, 0],
		[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
	);
	const far = makeSkinnedMesh(
		'Bodybaked_far',
		'Body',
		skeleton,
		[-4, 0, 0, 4, 0, 0, -4, 0.1, 0, 4, 0.1, 0],
		[1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]
	);
	const face = makeSkinnedMesh(
		'Facebaked',
		'Face',
		skeleton,
		[-0.1, 0, 0, 0.1, 0, 0, -0.1, 0.05, 0, 0.1, 0.05, 0],
		[2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0]
	);
	root.add(body.parent, far.parent, face.parent);
	bones[0].position.x = 0.3;
	bones[1].position.y = 2;
	root.updateMatrixWorld(true);
	const envelope = buildAvatarPoseEnvelope(
		root,
		new Set([bones[0], bones[1]]),
		new Set([bones[2]])
	);
	assert.ok(envelope);
	const cam = new PerspectiveCamera(50, 1, 0.1, 100);
	cam.position.set(0, 0, 5);
	cam.lookAt(0, 0, 0);
	cam.updateMatrixWorld(true);
	cam.updateProjectionMatrix();
	const viewport = { left: 0, top: 0, width: 1000, height: 1000 };
	const contours = projectPoseBandContours(envelope, cam, viewport, [{ top: 490, bottom: 510 }]);
	assert.ok(contours);
	const project = (x: number, y: number) => {
		const ndc = new Vector3(x, y, 0).project(cam);
		return { x: ((ndc.x + 1) / 2) * 1000, y: ((1 - ndc.y) / 2) * 1000 };
	};
	const corners = [
		project(-0.5, -1),
		project(0.7, -1),
		project(-0.2, 1),
		project(1.2, 1)
	];
	const edges: [number, number][] = [
		[0, 1],
		[1, 3],
		[3, 2],
		[2, 0],
		[0, 3],
		[1, 2]
	];
	let expectedLeft = Infinity;
	let expectedRight = -Infinity;
	for (const [a, b] of edges) {
		const p = corners[a];
		const q = corners[b];
		if (p.y === q.y) {
			if (p.y >= 490 && p.y <= 510) {
				expectedLeft = Math.min(expectedLeft, p.x, q.x);
				expectedRight = Math.max(expectedRight, p.x, q.x);
			}
			continue;
		}
		for (const y of [490, 510]) {
			const t = (y - p.y) / (q.y - p.y);
			if (t < 0 || t > 1) continue;
			const x = p.x + (q.x - p.x) * t;
			expectedLeft = Math.min(expectedLeft, x);
			expectedRight = Math.max(expectedRight, x);
		}
	}
	assert.ok(Math.abs(contours.bands[0].bodyLeft - expectedLeft) < 1);
	assert.ok(Math.abs(contours.bands[0].bodyRight - expectedRight) < 1);
	assert.ok(contours.bands[0].bodyLeft > 300 && contours.bands[0].bodyRight < 900);
});

test('near-plane crossing geometry produces finite conservative bounds', () => {
	const root = new Group();
	const bones = [new Bone(), new Bone()];
	for (const bone of bones) root.add(bone);
	const skeleton = new Skeleton(bones, [new Matrix4(), new Matrix4()]);
	const body = makeSkinnedMesh(
		'Bodybaked',
		'Body',
		skeleton,
		[-1, -1, 0, 1, -1, 0, -1, 1, 4.95, 1, 1, 4.95],
		[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
	);
	const face = makeSkinnedMesh(
		'Facebaked',
		'Face',
		skeleton,
		[-0.1, 0, 0, 0.1, 0, 0, -0.1, 0.05, 0, 0.1, 0.05, 0],
		[1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]
	);
	root.add(body.parent, face.parent);
	root.updateMatrixWorld(true);
	const envelope = buildAvatarPoseEnvelope(root, new Set([bones[0]]), new Set([bones[1]]));
	assert.ok(envelope);
	const cam = new PerspectiveCamera(50, 1, 0.1, 100);
	cam.position.set(0, 0, 5);
	cam.lookAt(0, 0, 0);
	cam.updateMatrixWorld(true);
	cam.updateProjectionMatrix();
	const contours = projectPoseBandContours(envelope, cam, { left: 0, top: 0, width: 1000, height: 1000 }, [
		{ top: 490, bottom: 510 }
	]);
	assert.ok(contours);
	assert.ok(Number.isFinite(contours.bands[0].bodyLeft));
	assert.ok(Number.isFinite(contours.bands[0].bodyRight));
	assert.ok(contours.bands[0].bodyLeft < contours.bands[0].bodyRight);
});

test('pose band contours follow the requested vertical band independently of face bounds', () => {
	const { root, bones } = syntheticAvatar();
	const [bodyBone, armBone, headBone] = bones;
	const envelope = buildAvatarPoseEnvelope(root, new Set([bodyBone, armBone]), new Set([headBone]));
	assert.ok(envelope);
	const cam = camera();
	const screenY = (y: number) => {
		const ndc = new Vector3(0, y, 0).project(cam);
		return ((1 - ndc.y) / 2) * viewport.height;
	};
	const lowerY = screenY(0);
	const upperY = screenY(0.8);
	const contours = projectPoseBandContours(envelope, cam, viewport, [
		{ top: lowerY - 20, bottom: lowerY + 20 },
		{ top: upperY - 20, bottom: upperY + 20 }
	]);
	assert.ok(contours);
	assert.equal(contours.bands.length, 2);
	assert.ok(contours.bands[0].bodyLeft < contours.bands[1].bodyLeft - 20);
	assert.ok(Math.abs(contours.bands[0].bodyRight - contours.bands[1].bodyRight) > 10);
	assert.ok(contours.faceLeft < contours.faceRight);
});

test('projected pose contours report the full face vertical span for band-aware face safety', () => {
	const { root, bones } = syntheticAvatar();
	const [bodyBone, armBone, headBone] = bones;
	const envelope = buildAvatarPoseEnvelope(root, new Set([bodyBone, armBone]), new Set([headBone]));
	assert.ok(envelope);
	const cam = camera();
	const rest = projectPoseBandContours(envelope, cam, viewport, bandRange);
	assert.ok(rest);
	assert.ok(Number.isFinite(rest.faceTop));
	assert.ok(Number.isFinite(rest.faceBottom));
	assert.ok(rest.faceBottom > rest.faceTop);
	headBone.position.y = 0.2;
	root.updateMatrixWorld(true);
	const raised = projectPoseBandContours(envelope, cam, viewport, bandRange);
	assert.ok(raised);
	assert.ok(raised.faceTop < rest.faceTop - 5);
	assert.ok(raised.faceBottom < rest.faceBottom - 5);
});

test('strip envelope union covers posed frames and answers arbitrary card bands with margins', () => {
	const { root, bones } = syntheticAvatar();
	const [bodyBone, armBone, headBone] = bones;
	const envelope = buildAvatarPoseEnvelope(root, new Set([bodyBone, armBone]), new Set([headBone]));
	assert.ok(envelope);
	const cam = camera();
	const stripHeight = 40;
	const bodyBand = { top: 380, bottom: 460 };
	const wideBand = { top: 0, bottom: 800 };
	const restBand = projectPoseBandContours(envelope, cam, viewport, [bodyBand, wideBand]);
	assert.ok(restBand);
	const restStrips = projectPoseStripEnvelope(envelope, cam, viewport, stripHeight);
	assert.ok(restStrips);

	armBone.position.x = 0.5;
	headBone.position.x = -0.15;
	root.updateMatrixWorld(true);
	const movedBand = projectPoseBandContours(envelope, cam, viewport, [bodyBand, wideBand]);
	assert.ok(movedBand);
	const movedStrips = projectPoseStripEnvelope(envelope, cam, viewport, stripHeight);
	assert.ok(movedStrips);

	const accumulator = createPoseStripAccumulator(viewport, stripHeight);
	assert.equal(mergePoseStripEnvelope(accumulator, restStrips), true);
	assert.equal(mergePoseStripEnvelope(accumulator, movedStrips), true);
	// Re-merging is idempotent and mismatched strip geometry is rejected.
	assert.equal(mergePoseStripEnvelope(accumulator, restStrips), true);
	assert.equal(
		mergePoseStripEnvelope(accumulator, { ...restStrips, stripHeight: stripHeight * 2 }),
		false
	);

	const margin = 3;
	const faceMargin = 9;
	const contours = poseContoursFromStripEnvelope(
		accumulator,
		[bodyBand, wideBand],
		margin,
		faceMargin
	);
	assert.ok(contours);
	assert.equal(contours.bands.length, 2);
	const near = (actual: number, expected: number, tolerance = 1.5) =>
		assert.ok(
			Math.abs(actual - expected) <= tolerance,
			`expected ${actual} within ${tolerance} of ${expected}`
		);
	const expectedNarrowLeft = Math.min(restBand.bands[0].bodyLeft, movedBand.bands[0].bodyLeft) - margin;
	const expectedNarrowRight = Math.max(restBand.bands[0].bodyRight, movedBand.bands[0].bodyRight) + margin;
	const expectedWideLeft = Math.min(restBand.bands[1].bodyLeft, movedBand.bands[1].bodyLeft) - margin;
	const expectedWideRight = Math.max(restBand.bands[1].bodyRight, movedBand.bands[1].bodyRight) + margin;
	near(contours.bands[0].bodyLeft, expectedNarrowLeft);
	near(contours.bands[0].bodyRight, expectedNarrowRight);
	near(contours.bands[1].bodyLeft, expectedWideLeft);
	near(contours.bands[1].bodyRight, expectedWideRight);
	assert.ok(contours.bands[0].bodyLeft >= contours.bands[1].bodyLeft - 1.5);
	assert.ok(contours.bands[0].bodyRight <= contours.bands[1].bodyRight + 1.5);
	near(contours.faceLeft, Math.min(restBand.faceLeft, movedBand.faceLeft) - faceMargin);
	near(contours.faceRight, Math.max(restBand.faceRight, movedBand.faceRight) + faceMargin);
	near(contours.faceTop, Math.min(restBand.faceTop, movedBand.faceTop) - faceMargin);
	near(contours.faceBottom, Math.max(restBand.faceBottom, movedBand.faceBottom) + faceMargin);
});
