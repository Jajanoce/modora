import {
	Matrix4,
	Vector3,
	type BufferAttribute,
	type InterleavedBufferAttribute,
	type Mesh,
	type Object3D,
	type PerspectiveCamera
} from 'three';
import { ConvexHull } from 'three/addons/math/ConvexHull.js';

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

export interface SkinnedInfluence {
	bone: Object3D;
	weight: number;
	x: number;
	y: number;
	z: number;
}

export interface PoseEnvelopeSlice {
	kind: 'body' | 'face';
	bone: Object3D;
	/** Selected hull vertices, each with its full linear-blend skin influences. */
	points: SkinnedInfluence[][];
}

export interface StaticFaceCloud {
	object: Object3D;
	/** Mesh-local convex-hull points: x, y, z triplets. */
	points: Float32Array;
}

export interface AvatarPoseEnvelope {
	slices: PoseEnvelopeSlice[];
	staticFace: StaticFaceCloud[];
}

export interface StageViewport {
	left: number;
	top: number;
	width: number;
	height: number;
}

export interface PoseBandRange {
	top: number;
	bottom: number;
}

export interface ProjectedBandContour {
	top: number;
	bottom: number;
	bodyLeft: number;
	bodyRight: number;
}

export interface ProjectedPoseContours {
	bands: ProjectedBandContour[];
	faceLeft: number;
	faceRight: number;
}

function hullPoints(points: number[]): Float32Array | null {
	if (points.length < 3) return null;
	if (points.length <= 12) return Float32Array.from(points);
	const vectors: Vector3[] = [];
	for (let index = 0; index < points.length; index += 3) {
		vectors.push(new Vector3(points[index], points[index + 1], points[index + 2]));
	}
	const hull = new ConvexHull().setFromPoints(vectors);
	const result: number[] = [];
	if (hull.faces && hull.faces.length > 0) {
		const seen = new Set<unknown>();
		for (const face of hull.faces) {
			const base = (face as unknown as { edge?: { next?: unknown; vertex?: { point: Vector3 } } }).edge;
			let edge = base;
			if (!edge) continue;
			const start = edge;
			let guard = 0;
			while (edge && guard < 16) {
				const vertex = edge.vertex;
				if (vertex && !seen.has(vertex)) {
					seen.add(vertex);
					result.push(vertex.point.x, vertex.point.y, vertex.point.z);
				}
				edge = edge.next as typeof edge;
				guard += 1;
				if (edge === start) break;
			}
		}
	}
	return result.length >= 12 ? Float32Array.from(result) : Float32Array.from(points);
}

function hullIndices(points: number[], candidateIndices: number[]): number[] {
	const count = points.length / 3;
	if (count <= 4) return candidateIndices.slice();
	const vectors: Vector3[] = [];
	const lookup = new Map<string, number>();
	for (let index = 0; index < count; index += 1) {
		const x = points[index * 3];
		const y = points[index * 3 + 1];
		const z = points[index * 3 + 2];
		vectors.push(new Vector3(x, y, z));
		lookup.set(`${x},${y},${z}`, candidateIndices[index]);
	}
	const hull = new ConvexHull().setFromPoints(vectors);
	const selected = new Set<number>();
	if (hull.faces && hull.faces.length > 0) {
		const seen = new Set<unknown>();
		for (const face of hull.faces) {
			const base = (face as unknown as { edge?: { next?: unknown; vertex?: { point: Vector3 } } }).edge;
			let edge = base;
			if (!edge) continue;
			const start = edge;
			let guard = 0;
			while (edge && guard < 16) {
				const vertex = edge.vertex;
				if (vertex && !seen.has(vertex)) {
					seen.add(vertex);
					const point = vertex.point;
					const owner = lookup.get(`${point.x},${point.y},${point.z}`);
					if (owner !== undefined) selected.add(owner);
				}
				edge = edge.next as typeof edge;
				guard += 1;
				if (edge === start) break;
			}
		}
	}
	return selected.size > 0 ? [...selected] : candidateIndices.slice();
}

interface VertexRecord {
	localX: number;
	localY: number;
	localZ: number;
	influences: SkinnedInfluence[];
}

/**
 * Cache a model's skinned torso/arm/face geometry as a small set of convex-hull
 * vertices grouped by bone slices. Building scans the mesh once per model;
 * projecting later only applies the cached skin influences, never the full
 * mesh vertex scan.
 */
export function buildAvatarPoseEnvelope(
	root: Object3D,
	bodyBones: ReadonlySet<Object3D>,
	faceBones: ReadonlySet<Object3D>,
	slicesPerBone = 4
): AvatarPoseEnvelope | null {
	const buckets = new Map<
		string,
		{ bone: Object3D; kind: 'body' | 'face'; records: VertexRecord[] }
	>();
	const staticFace: StaticFaceCloud[] = [];
	const bindPoint = new Vector3();
	const localPoint = new Vector3();
	const transformed = new Vector3();

	const collect = (
		mesh: Mesh & {
			isSkinnedMesh?: boolean;
			skeleton?: { bones: Object3D[]; boneInverses: Matrix4[] };
			bindMatrix?: Matrix4;
		},
		index: number,
		kind: 'body' | 'face',
		dominantBone: Object3D,
		skinIndex: BufferAttribute | InterleavedBufferAttribute,
		skinWeight: BufferAttribute | InterleavedBufferAttribute,
		bindMatrix: Matrix4,
		bones: Object3D[],
		inverses: Matrix4[]
	) => {
		const position = mesh.geometry.getAttribute('position');
		if (!position) return;
		const dominantInverse = inverses[bones.indexOf(dominantBone)];
		if (!dominantInverse) return;
		bindPoint.fromBufferAttribute(position, index).applyMatrix4(bindMatrix);
		localPoint.copy(bindPoint).applyMatrix4(dominantInverse);
		const influences: SkinnedInfluence[] = [];
		for (let component = 0; component < 4; component += 1) {
			const weight = skinWeight.getComponent(index, component);
			if (weight <= 0) continue;
			const boneIndex = skinIndex.getComponent(index, component);
			const bone = bones[boneIndex];
			const boneInverse = inverses[boneIndex];
			if (!bone || !boneInverse) continue;
			transformed.copy(bindPoint).applyMatrix4(boneInverse);
			influences.push({
				bone,
				weight,
				x: transformed.x,
				y: transformed.y,
				z: transformed.z
			});
		}
		if (influences.length === 0) return;
		const bucketKey = `${mesh.uuid}|${dominantBone.uuid}`;
		let bucket = buckets.get(bucketKey);
		if (!bucket) {
			bucket = { bone: dominantBone, kind, records: [] };
			buckets.set(bucketKey, bucket);
		}
		bucket.records.push({
			localX: localPoint.x,
			localY: localPoint.y,
			localZ: localPoint.z,
			influences
		});
	};

	root.traverse((child) => {
		const mesh = child as Mesh & {
			isSkinnedMesh?: boolean;
			skeleton?: { bones: Object3D[]; boneInverses: Matrix4[] };
			bindMatrix?: Matrix4;
		};
		if (!mesh.isMesh) return;
		const position = mesh.geometry?.getAttribute('position');
		if (!position) return;
		const meshName = `${mesh.name} ${mesh.parent?.name ?? ''}`;
		if (/hair/i.test(meshName)) return;
		const isFace = /face/i.test(meshName);

		if (!mesh.isSkinnedMesh || !mesh.skeleton) {
			if (!isFace) return;
			const cloud: number[] = [];
			for (let index = 0; index < position.count; index += 1) {
				bindPoint.fromBufferAttribute(position, index);
				cloud.push(bindPoint.x, bindPoint.y, bindPoint.z);
			}
			const points = hullPoints(cloud);
			if (points) staticFace.push({ object: mesh, points });
			return;
		}

		const skinIndex = mesh.geometry.getAttribute('skinIndex');
		const skinWeight = mesh.geometry.getAttribute('skinWeight');
		if (!skinIndex || !skinWeight) return;
		const bones = mesh.skeleton.bones;
		const inverses = mesh.skeleton.boneInverses;
		const bindMatrix = mesh.bindMatrix ?? new Matrix4();
		const bodyIndices = new Set<number>();
		const faceIndices = new Set<number>();
		bones.forEach((bone, index) => {
			if (bodyBones.has(bone)) bodyIndices.add(index);
			if (faceBones.has(bone)) faceIndices.add(index);
		});
		let faceFallbackIndex = -1;
		if (isFace) {
			faceFallbackIndex = bones.findIndex((bone) => faceBones.has(bone));
		}

		for (let index = 0; index < position.count; index += 1) {
			let dominant = 0;
			let bestWeight = -1;
			for (let component = 0; component < 4; component += 1) {
				const weight = skinWeight.getComponent(index, component);
				if (weight > bestWeight) {
					bestWeight = weight;
					dominant = component;
				}
			}
			const joint = skinIndex.getComponent(index, dominant);
			let targetIndex = -1;
			let kind: 'body' | 'face' | null = null;
			if (isFace) {
				if (faceIndices.has(joint)) {
					targetIndex = joint;
				} else if (faceFallbackIndex >= 0) {
					targetIndex = faceFallbackIndex;
				}
				kind = 'face';
			} else if (bodyIndices.has(joint)) {
				targetIndex = joint;
				kind = 'body';
			} else if (faceIndices.has(joint)) {
				targetIndex = joint;
				kind = 'face';
			}
			if (!kind || targetIndex < 0) continue;
			const bone = bones[targetIndex];
			if (!bone) continue;
			collect(mesh, index, kind, bone, skinIndex, skinWeight, bindMatrix, bones, inverses);
		}
	});

	const slices: PoseEnvelopeSlice[] = [];
	for (const bucket of buckets.values()) {
		const { bone, records } = bucket;
		if (records.length === 0) continue;
		// Bone local axes are not guaranteed to align with Y. Slice along the
		// longest local extent so each slice stays a short cross-limb segment.
		const mins = [Infinity, Infinity, Infinity];
		const maxs = [-Infinity, -Infinity, -Infinity];
		const read = (record: VertexRecord, axis: number) =>
			axis === 0 ? record.localX : axis === 1 ? record.localY : record.localZ;
		for (const record of records) {
			for (let axis = 0; axis < 3; axis += 1) {
				const value = read(record, axis);
				if (value < mins[axis]) mins[axis] = value;
				if (value > maxs[axis]) maxs[axis] = value;
			}
		}
		let sliceAxis = 0;
		for (let axis = 1; axis < 3; axis += 1) {
			if (maxs[axis] - mins[axis] > maxs[sliceAxis] - mins[sliceAxis]) sliceAxis = axis;
		}
		const minSlice = mins[sliceAxis];
		const span = maxs[sliceAxis] - minSlice;
		const sliceCount =
			bucket.kind === 'face' || span <= 1e-6 ? 1 : Math.max(1, Math.floor(slicesPerBone));
		const grouped: { coordinates: number[]; indices: number[] }[] = Array.from(
			{ length: sliceCount },
			() => ({ coordinates: [], indices: [] })
		);
		for (let index = 0; index < records.length; index += 1) {
			const record = records[index];
			const coordinate = read(record, sliceAxis);
			const slice =
				sliceCount === 1
					? 0
					: Math.min(
							sliceCount - 1,
							Math.max(0, Math.floor(((coordinate - minSlice) / span) * sliceCount))
						);
			grouped[slice].coordinates.push(record.localX, record.localY, record.localZ);
			grouped[slice].indices.push(index);
		}
		for (const group of grouped) {
			if (group.indices.length === 0) continue;
			const hull = hullIndices(group.coordinates, group.indices);
			const points = hull.map((index) => records[index].influences);
			if (points.length > 0) slices.push({ kind: bucket.kind, bone, points });
		}
	}

	if (slices.length === 0 && staticFace.length === 0) return null;
	return { slices, staticFace };
}

/**
 * Project the cached hull points once and measure exact independent left/right
 * contours for each requested card band. Face bounds always cover the full
 * posed face so cards stay clear of it in every band.
 */
export function projectPoseBandContours(
	envelope: AvatarPoseEnvelope,
	camera: PerspectiveCamera,
	viewport: StageViewport,
	bands: readonly PoseBandRange[],
	marginPx = 0
): ProjectedPoseContours | null {
	camera.updateMatrixWorld();
	const corner = new Vector3();
	const world = new Vector3();
	const bodyXs: number[] = [];
	const bodyYs: number[] = [];
	let faceLeft = Infinity;
	let faceRight = -Infinity;
	let bodyMinX = Infinity;
	let bodyMaxX = -Infinity;
	const projectPoint = (influences: SkinnedInfluence[]) => {
		world.set(0, 0, 0);
		for (const influence of influences) {
			corner.set(influence.x, influence.y, influence.z).applyMatrix4(influence.bone.matrixWorld);
			world.addScaledVector(corner, influence.weight);
		}
		corner.copy(world).project(camera);
		if (!Number.isFinite(corner.x) || !Number.isFinite(corner.y)) return null;
		return {
			x: viewport.left + ((corner.x + 1) / 2) * viewport.width,
			y: viewport.top + ((1 - corner.y) / 2) * viewport.height
		};
	};
	for (const entry of envelope.slices) {
		for (const point of entry.points) {
			const projected = projectPoint(point);
			if (!projected) continue;
			if (entry.kind === 'face') {
				if (projected.x < faceLeft) faceLeft = projected.x;
				if (projected.x > faceRight) faceRight = projected.x;
			} else {
				bodyXs.push(projected.x);
				bodyYs.push(projected.y);
				if (projected.x < bodyMinX) bodyMinX = projected.x;
				if (projected.x > bodyMaxX) bodyMaxX = projected.x;
			}
		}
	}
	for (const entry of envelope.staticFace) {
		for (let index = 0; index < entry.points.length; index += 3) {
			corner
				.set(entry.points[index], entry.points[index + 1], entry.points[index + 2])
				.applyMatrix4(entry.object.matrixWorld)
				.project(camera);
			if (!Number.isFinite(corner.x) || !Number.isFinite(corner.y)) continue;
			const x = viewport.left + ((corner.x + 1) / 2) * viewport.width;
			if (x < faceLeft) faceLeft = x;
			if (x > faceRight) faceRight = x;
		}
	}
	if (!Number.isFinite(faceLeft) || !Number.isFinite(faceRight) || faceLeft >= faceRight) {
		if (!Number.isFinite(bodyMinX) || !Number.isFinite(bodyMaxX) || bodyMinX >= bodyMaxX) {
			return null;
		}
		const center = (bodyMinX + bodyMaxX) / 2;
		const half = (bodyMaxX - bodyMinX) * 0.31;
		faceLeft = center - half;
		faceRight = center + half;
	}
	const projectedBands: ProjectedBandContour[] = [];
	for (const band of bands) {
		let left = Infinity;
		let right = -Infinity;
		for (let index = 0; index < bodyXs.length; index += 1) {
			const y = bodyYs[index];
			if (y < band.top || y > band.bottom) continue;
			const x = bodyXs[index];
			if (x < left) left = x;
			if (x > right) right = x;
		}
		if (!Number.isFinite(left) || !Number.isFinite(right) || left >= right) {
			left = faceLeft;
			right = faceRight;
		}
		projectedBands.push({
			top: band.top,
			bottom: band.bottom,
			bodyLeft: left - marginPx,
			bodyRight: right + marginPx
		});
	}
	return {
		bands: projectedBands,
		faceLeft: faceLeft - marginPx,
		faceRight: faceRight + marginPx
	};
}
