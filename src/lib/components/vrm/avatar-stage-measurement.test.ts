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
	buildRestTorsoEnvelope,
	projectRestTorsoContour
} from './avatar-stage-measurement.ts';

function makeSkinnedMesh(
	name: string,
	parentName: string,
	skeleton: Skeleton,
	positions: number[],
	skinIndices: number[],
	indices: number[]
) {
	const geometry = new BufferGeometry();
	geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
	geometry.setAttribute('skinIndex', new Uint16BufferAttribute(skinIndices, 4));
	geometry.setAttribute(
		'skinWeight',
		new Float32BufferAttribute(skinIndices.map(() => [1, 0, 0, 0]).flat(), 4)
	);
	geometry.setIndex(indices);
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
	const torsoBone = new Bone();
	const armBone = new Bone();
	const headBone = new Bone();
	root.add(torsoBone, armBone, headBone);
	const skeleton = new Skeleton(
		[torsoBone, armBone, headBone],
		[new Matrix4(), new Matrix4(), new Matrix4()]
	);
	const torso = makeSkinnedMesh(
		'Bodybaked',
		'Body',
		skeleton,
		[-0.25, -1, 0, 0.25, -1, 0, -0.25, 1, 0, 0.25, 1, 0],
		[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
		[0, 1, 2, 1, 3, 2]
	);
	const arm = makeSkinnedMesh(
		'Armbaked',
		'Arm',
		skeleton,
		[0.25, -0.2, 0, 1.5, -0.2, 0, 0.25, 0.2, 0, 1.5, 0.2, 0],
		[1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
		[0, 1, 2, 1, 3, 2]
	);
	const face = makeSkinnedMesh(
		'Facebaked',
		'Face',
		skeleton,
		[-0.1, 0.5, 0, 0.1, 0.5, 0, -0.1, 0.8, 0, 0.1, 0.8, 0],
		[2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0],
		[0, 1, 2, 1, 3, 2]
	);
	const hair = makeSkinnedMesh(
		'Hairbaked',
		'Hair',
		skeleton,
		[-5, -1, 0, 5, -1, 0, -5, 1, 0, 5, 1, 0],
		[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
		[0, 1, 2, 1, 3, 2]
	);
	root.add(torso.parent, arm.parent, face.parent, hair.parent);
	root.updateMatrixWorld(true);
	return { root, torsoBone, armBone, headBone };
}

function camera() {
	const cam = new PerspectiveCamera(50, 1, 0.1, 100);
	cam.position.set(0, 0, 3);
	cam.lookAt(0, 0, 0);
	cam.updateMatrixWorld(true);
	cam.updateProjectionMatrix();
	return cam;
}

const viewport = { left: 0, top: 0, width: 800, height: 800 };

function expectedScreenX(x: number) {
	const ndc = new Vector3(x, 0, 0).project(camera());
	return 400 + ndc.x * 400;
}

test('rest torso envelope measures torso geometry only and excludes arms, face and hair', () => {
	const { root, torsoBone } = syntheticAvatar();
	const envelope = buildRestTorsoEnvelope(root, new Set([torsoBone]));
	assert.ok(envelope);
	const contour = projectRestTorsoContour(envelope, camera(), viewport, {
		top: 380,
		bottom: 420
	});
	assert.ok(contour);
	const left = expectedScreenX(-0.25);
	const right = expectedScreenX(0.25);
	assert.ok(Math.abs(contour.left - left) < 0.5, `expected left ${left}, got ${contour.left}`);
	assert.ok(Math.abs(contour.right - right) < 0.5, `expected right ${right}, got ${contour.right}`);
});

test('rest torso projection intersects triangle edges crossing the band without requiring in-band vertices', () => {
	const { root, torsoBone } = syntheticAvatar();
	const envelope = buildRestTorsoEnvelope(root, new Set([torsoBone]));
	assert.ok(envelope);
	// All four torso vertices sit above/below the 380-420 band; only the edges cross it.
	const contour = projectRestTorsoContour(envelope, camera(), viewport, {
		top: 380,
		bottom: 420
	});
	assert.ok(contour);
	assert.ok(contour.left < 340 && contour.right > 460);
});

test('rest torso projection ignores live/posed bone transforms and follows the model root transform', () => {
	const { root, torsoBone, armBone, headBone } = syntheticAvatar();
	const envelope = buildRestTorsoEnvelope(root, new Set([torsoBone]));
	assert.ok(envelope);
	const band = { top: 380, bottom: 420 };
	const rest = projectRestTorsoContour(envelope, camera(), viewport, band);
	assert.ok(rest);
	armBone.position.set(5, 2, 0);
	headBone.position.set(-3, 1, 0);
	root.updateMatrixWorld(true);
	const posed = projectRestTorsoContour(envelope, camera(), viewport, band);
	assert.ok(posed);
	assert.ok(Math.abs(posed.left - rest.left) < 0.01);
	assert.ok(Math.abs(posed.right - rest.right) < 0.01);
	root.position.x = 0.5;
	root.updateMatrixWorld(true);
	const moved = projectRestTorsoContour(envelope, camera(), viewport, band);
	assert.ok(moved);
	const shift = expectedScreenX(0.5) - 400;
	assert.ok(Math.abs(moved.left - (rest.left + shift)) < 0.5);
	assert.ok(Math.abs(moved.right - (rest.right + shift)) < 0.5);
});

test('rest torso projection returns null when the band does not intersect the torso and when no torso vertices exist', () => {
	const { root, torsoBone } = syntheticAvatar();
	const envelope = buildRestTorsoEnvelope(root, new Set([torsoBone]));
	assert.ok(envelope);
	assert.equal(
		projectRestTorsoContour(envelope, camera(), viewport, { top: 10, bottom: 20 }),
		null
	);
	assert.equal(buildRestTorsoEnvelope(root, new Set()), null);
	assert.equal(buildRestTorsoEnvelope(root, new Set([new Bone()])), null);
});
