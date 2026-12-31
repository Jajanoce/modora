import { Matrix4, Vector3, type BufferAttribute, type InterleavedBufferAttribute } from 'three';

/** Convert raw mesh-local geometry into the avatar scene's coordinate space. */
export function meshToSceneMatrix(sceneMatrixWorld: Matrix4, meshMatrixWorld: Matrix4): Matrix4 {
	return new Matrix4().multiplyMatrices(sceneMatrixWorld.clone().invert(), meshMatrixWorld);
}

export function sceneSpaceX(
	position: BufferAttribute | InterleavedBufferAttribute,
	index: number,
	toScene: Matrix4,
	scratch = new Vector3()
): number {
	return scratch.fromBufferAttribute(position, index).applyMatrix4(toScene).x;
}
