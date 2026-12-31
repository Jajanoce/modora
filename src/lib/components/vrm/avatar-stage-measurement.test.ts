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
	meshToSceneMatrix,
	projectPoseBandContours,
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
	// The arm spans several local slices so its hull hugs the limb instead of
	// one oversized diagonal box.
	const armSlices = envelope.slices.filter((entry) => entry.bone === armBone && entry.kind === 'body');
	assert.ok(armSlices.length > 1);
	for (const slice of armSlices) {
		assert.ok(slice.points.length > 0);
		for (const point of slice.points) {
			assert.ok(point.length > 0);
			assert.ok(point.every((influence) => Number.isFinite(influence.weight) && Number.isFinite(influence.x)));
		}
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
