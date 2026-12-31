import test from 'node:test';
import assert from 'node:assert/strict';
import { Float32BufferAttribute, Matrix4, Vector3 } from 'three';
import { meshToSceneMatrix, sceneSpaceX } from './avatar-stage-measurement.ts';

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
