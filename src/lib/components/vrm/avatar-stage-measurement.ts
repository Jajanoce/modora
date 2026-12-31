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
	/** Face hull slices used for full horizontal face-safety bounds. */
	slices: PoseEnvelopeSlice[];
	/** Actual relevant body surface vertices and triangle edges. */
	bodyPoints: SkinnedInfluence[][];
	bodyEdges: [number, number][];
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
	faceTop: number;
	faceBottom: number;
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

function coordinateKey(x: number, y: number, z: number) {
	return `${x},${y},${z}`;
}

function allPairs(indices: number[]): [number, number][] {
	const pairs: [number, number][] = [];
	for (let a = 0; a < indices.length; a += 1) {
		for (let b = a + 1; b < indices.length; b += 1) {
			pairs.push([indices[a], indices[b]]);
		}
	}
	return pairs;
}

function planarHullEdges(points: number[], candidateIndices: number[]): [number, number][] {
	const count = candidateIndices.length;
	if (count < 2) return [];
	if (count <= 16) return allPairs(candidateIndices);
	const mins = [Infinity, Infinity, Infinity];
	const maxs = [-Infinity, -Infinity, -Infinity];
	for (let index = 0; index < count; index += 1) {
		for (let axis = 0; axis < 3; axis += 1) {
			const value = points[index * 3 + axis];
			if (value < mins[axis]) mins[axis] = value;
			if (value > maxs[axis]) maxs[axis] = value;
		}
	}
	const axes = [0, 1, 2].sort((a, b) => maxs[b] - mins[b] - (maxs[a] - mins[a])).slice(0, 2);
	const entries = candidateIndices.map((candidateIndex, index) => ({
		candidateIndex,
		u: points[index * 3 + axes[0]],
		v: points[index * 3 + axes[1]]
	}));
	entries.sort((a, b) => a.u - b.u || a.v - b.v);
	const cross = (
		o: { u: number; v: number },
		a: { u: number; v: number },
		b: { u: number; v: number }
	) => (a.u - o.u) * (b.v - o.v) - (a.v - o.v) * (b.u - o.u);
	const lower: typeof entries = [];
	for (const entry of entries) {
		while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], entry) <= 0) {
			lower.pop();
		}
		lower.push(entry);
	}
	const upper: typeof entries = [];
	for (let index = entries.length - 1; index >= 0; index -= 1) {
		const entry = entries[index];
		while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], entry) <= 0) {
			upper.pop();
		}
		upper.push(entry);
	}
	const hull = lower.slice(0, -1).concat(upper.slice(0, -1));
	if (hull.length < 2) return allPairs(candidateIndices);
	if (hull.length === 2) return [[hull[0].candidateIndex, hull[1].candidateIndex]];
	const edges: [number, number][] = [];
	for (let index = 0; index < hull.length; index += 1) {
		edges.push([
			hull[index].candidateIndex,
			hull[(index + 1) % hull.length].candidateIndex
		]);
	}
	return edges;
}

function convexHullEdges(points: number[], candidateIndices: number[]): [number, number][] {
	const count = candidateIndices.length;
	if (count < 2) return [];
	if (count <= 4) return allPairs(candidateIndices);
	const vectors: Vector3[] = [];
	const lookup = new Map<string, number>();
	for (let index = 0; index < count; index += 1) {
		const x = points[index * 3];
		const y = points[index * 3 + 1];
		const z = points[index * 3 + 2];
		vectors.push(new Vector3(x, y, z));
		lookup.set(coordinateKey(x, y, z), candidateIndices[index]);
	}
	const hull = new ConvexHull().setFromPoints(vectors);
	const edges = new Map<string, [number, number]>();
	if (hull.faces && hull.faces.length > 0) {
		for (const face of hull.faces) {
			const base = (face as unknown as { edge?: { next?: unknown; vertex?: { point: Vector3 } } }).edge;
			let edge = base;
			if (!edge) continue;
			const start = edge;
			const facePoints: Vector3[] = [];
			let guard = 0;
			while (edge && guard < 16) {
				if (edge.vertex?.point) facePoints.push(edge.vertex.point);
				edge = edge.next as typeof edge;
				guard += 1;
				if (edge === start) break;
			}
			for (let index = 0; index < facePoints.length; index += 1) {
				const p = facePoints[index];
				const q = facePoints[(index + 1) % facePoints.length];
				const a = lookup.get(coordinateKey(p.x, p.y, p.z));
				const b = lookup.get(coordinateKey(q.x, q.y, q.z));
				if (a === undefined || b === undefined || a === b) continue;
				const lo = Math.min(a, b);
				const hi = Math.max(a, b);
				edges.set(`${lo}:${hi}`, [lo, hi]);
			}
		}
	}
	return edges.size > 0 ? [...edges.values()] : planarHullEdges(points, candidateIndices);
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
	const bodyPoints: SkinnedInfluence[][] = [];
	const bodyEdges: [number, number][] = [];
	const bindPoint = new Vector3();
	const localPoint = new Vector3();
	const transformed = new Vector3();

	const collectInfluences = (
		position: BufferAttribute | InterleavedBufferAttribute,
		skinIndex: BufferAttribute | InterleavedBufferAttribute,
		skinWeight: BufferAttribute | InterleavedBufferAttribute,
		index: number,
		bindMatrix: Matrix4,
		bones: Object3D[],
		inverses: Matrix4[]
	): SkinnedInfluence[] => {
		bindPoint.fromBufferAttribute(position, index).applyMatrix4(bindMatrix);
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
		return influences;
	};

	const collectFaceRecord = (
		mesh: Mesh,
		position: BufferAttribute | InterleavedBufferAttribute,
		skinIndex: BufferAttribute | InterleavedBufferAttribute,
		skinWeight: BufferAttribute | InterleavedBufferAttribute,
		index: number,
		bone: Object3D,
		bindMatrix: Matrix4,
		bones: Object3D[],
		inverses: Matrix4[]
	) => {
		const boneIndex = bones.indexOf(bone);
		const inverse = inverses[boneIndex];
		if (!inverse) return;
		bindPoint.fromBufferAttribute(position, index).applyMatrix4(bindMatrix);
		localPoint.copy(bindPoint).applyMatrix4(inverse);
		const influences = collectInfluences(
			position,
			skinIndex,
			skinWeight,
			index,
			bindMatrix,
			bones,
			inverses
		);
		if (influences.length === 0) return;
		const bucketKey = `${mesh.uuid}|${bone.uuid}`;
		let bucket = buckets.get(bucketKey);
		if (!bucket) {
			bucket = { bone, kind: 'face', records: [] };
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

		const dominantJoint = (index: number) => {
			let dominant = 0;
			let bestWeight = -1;
			for (let component = 0; component < 4; component += 1) {
				const weight = skinWeight.getComponent(index, component);
				if (weight > bestWeight) {
					bestWeight = weight;
					dominant = component;
				}
			}
			return skinIndex.getComponent(index, dominant);
		};

		if (isFace) {
			const faceFallbackIndex = bones.findIndex((bone) => faceBones.has(bone));
			for (let index = 0; index < position.count; index += 1) {
				const joint = dominantJoint(index);
				const targetIndex = faceIndices.has(joint) ? joint : faceFallbackIndex;
				if (targetIndex < 0) continue;
				const bone = bones[targetIndex];
				if (!bone) continue;
				collectFaceRecord(
					mesh,
					position,
					skinIndex,
					skinWeight,
					index,
					bone,
					bindMatrix,
					bones,
					inverses
				);
			}
			return;
		}

		const kinds = new Uint8Array(position.count);
		const joints = new Int32Array(position.count);
		for (let index = 0; index < position.count; index += 1) {
			const joint = dominantJoint(index);
			joints[index] = joint;
			if (faceIndices.has(joint)) kinds[index] = 2;
			else if (bodyIndices.has(joint)) kinds[index] = 1;
		}
		for (let index = 0; index < position.count; index += 1) {
			if (kinds[index] !== 2) continue;
			const bone = bones[joints[index]];
			if (!bone) continue;
			collectFaceRecord(
				mesh,
				position,
				skinIndex,
				skinWeight,
				index,
				bone,
				bindMatrix,
				bones,
				inverses
			);
		}

		const indexAttr = mesh.geometry.getIndex?.();
		const triangleCount = indexAttr
			? Math.floor(indexAttr.count / 3)
			: Math.floor(position.count / 3);
		const influencesByVertex: (SkinnedInfluence[] | null)[] = new Array(position.count).fill(null);
		const globalByVertex = new Int32Array(position.count).fill(-1);
		const getBodyPoint = (vertexIndex: number) => {
			if (globalByVertex[vertexIndex] >= 0) return globalByVertex[vertexIndex];
			let influences = influencesByVertex[vertexIndex];
			if (!influences) {
				influences = collectInfluences(
					position,
					skinIndex,
					skinWeight,
					vertexIndex,
					bindMatrix,
					bones,
					inverses
				);
				influencesByVertex[vertexIndex] = influences;
			}
			if (influences.length === 0) return -1;
			const globalIndex = bodyPoints.length;
			bodyPoints.push(influences);
			globalByVertex[vertexIndex] = globalIndex;
			return globalIndex;
		};
		const edgeKeys = new Set<string>();
		const addBodyEdge = (a: number, b: number) => {
			if (a < 0 || b < 0 || a === b) return;
			const lo = Math.min(a, b);
			const hi = Math.max(a, b);
			const key = `${lo}:${hi}`;
			if (edgeKeys.has(key)) return;
			edgeKeys.add(key);
			bodyEdges.push([lo, hi]);
		};
		const referenced = new Set<number>();
		for (let triangle = 0; triangle < triangleCount; triangle += 1) {
			const base = triangle * 3;
			const a = indexAttr ? indexAttr.getX(base) : base;
			const b = indexAttr ? indexAttr.getX(base + 1) : base + 1;
			const c = indexAttr ? indexAttr.getX(base + 2) : base + 2;
			if (kinds[a] !== 1 && kinds[b] !== 1 && kinds[c] !== 1) continue;
			referenced.add(a);
			referenced.add(b);
			referenced.add(c);
			const ga = getBodyPoint(a);
			const gb = getBodyPoint(b);
			const gc = getBodyPoint(c);
			addBodyEdge(ga, gb);
			addBodyEdge(gb, gc);
			addBodyEdge(gc, ga);
		}
		let hasUnreferencedBody = false;
		for (let index = 0; index < position.count; index += 1) {
			if (kinds[index] === 1 && !referenced.has(index)) {
				hasUnreferencedBody = true;
				break;
			}
		}
		if (hasUnreferencedBody) {
			// Sparse/non-indexed fixtures may carry relevant corners without a
			// complete triangle list; bound them with their local convex hull.
			const bodyVertexIndices: number[] = [];
			for (let index = 0; index < position.count; index += 1) {
				if (kinds[index] === 1) bodyVertexIndices.push(index);
			}
			if (bodyVertexIndices.length <= 32) {
				const coordinates: number[] = [];
				const globalIndices: number[] = [];
				for (const index of bodyVertexIndices) {
					const globalIndex = getBodyPoint(index);
					if (globalIndex < 0) continue;
					bindPoint.fromBufferAttribute(position, index).applyMatrix4(bindMatrix);
					coordinates.push(bindPoint.x, bindPoint.y, bindPoint.z);
					globalIndices.push(globalIndex);
				}
				for (const [a, b] of convexHullEdges(coordinates, globalIndices)) addBodyEdge(a, b);
			}
		}
	});

	const slices: PoseEnvelopeSlice[] = [];
	for (const bucket of buckets.values()) {
		const { bone, records } = bucket;
		if (records.length === 0) continue;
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

	if (slices.length === 0 && staticFace.length === 0 && bodyPoints.length === 0) return null;
	return { slices, bodyPoints, bodyEdges, staticFace };
}

/**
 * Project the cached hull points once and measure independent left/right
 * contours for each requested card band. In-band vertices are combined with
 * projected local convex-hull edges clipped to the band (and to the camera
 * near plane) so sparse surfaces crossing the band cannot fall back to
 * face-only bounds; edges are grouped per mesh/bone bucket so unrelated
 * out-of-band geometry cannot widen the band. Face bounds always cover the
 * full posed face so cards stay clear of it in every band.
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
	const projection = camera.projectionMatrix.elements;
	const nearZ = -camera.near;
	const projectView = (x: number, y: number, z: number) => {
		if (z > nearZ) return null;
		const clipX = projection[0] * x + projection[4] * y + projection[8] * z + projection[12];
		const clipY = projection[1] * x + projection[5] * y + projection[9] * z + projection[13];
		const clipW = projection[3] * x + projection[7] * y + projection[11] * z + projection[15];
		if (!Number.isFinite(clipW) || Math.abs(clipW) < 1e-12) return null;
		const ndcX = clipX / clipW;
		const ndcY = clipY / clipW;
		if (!Number.isFinite(ndcX) || !Number.isFinite(ndcY)) return null;
		return {
			x: viewport.left + ((ndcX + 1) / 2) * viewport.width,
			y: viewport.top + ((1 - ndcY) / 2) * viewport.height
		};
	};
	type ViewPoint = { x: number; y: number; z: number; screen: { x: number; y: number } | null };
	const viewCache = new Map<SkinnedInfluence[], ViewPoint>();
	const getView = (influences: SkinnedInfluence[]): ViewPoint => {
		const cached = viewCache.get(influences);
		if (cached) return cached;
		world.set(0, 0, 0);
		for (const influence of influences) {
			corner.set(influence.x, influence.y, influence.z).applyMatrix4(influence.bone.matrixWorld);
			world.addScaledVector(corner, influence.weight);
		}
		corner.copy(world).applyMatrix4(camera.matrixWorldInverse);
		const view: ViewPoint = {
			x: corner.x,
			y: corner.y,
			z: corner.z,
			screen: projectView(corner.x, corner.y, corner.z)
		};
		viewCache.set(influences, view);
		return view;
	};
	let faceLeft = Infinity;
	let faceRight = -Infinity;
	let faceTop = Infinity;
	let faceBottom = -Infinity;
	let bodyMinX = Infinity;
	let bodyMaxX = -Infinity;
	for (const entry of envelope.slices) {
		for (const point of entry.points) {
			const projected = getView(point).screen;
			if (!projected) continue;
			if (projected.x < faceLeft) faceLeft = projected.x;
			if (projected.x > faceRight) faceRight = projected.x;
			if (projected.y < faceTop) faceTop = projected.y;
			if (projected.y > faceBottom) faceBottom = projected.y;
		}
	}
	for (const point of envelope.bodyPoints) {
		const projected = getView(point).screen;
		if (!projected) continue;
		if (projected.x < bodyMinX) bodyMinX = projected.x;
		if (projected.x > bodyMaxX) bodyMaxX = projected.x;
	}
	for (const entry of envelope.staticFace) {
		for (let index = 0; index < entry.points.length; index += 3) {
			corner
				.set(entry.points[index], entry.points[index + 1], entry.points[index + 2])
				.applyMatrix4(entry.object.matrixWorld)
				.applyMatrix4(camera.matrixWorldInverse);
			const projected = projectView(corner.x, corner.y, corner.z);
			if (!projected) continue;
			if (projected.x < faceLeft) faceLeft = projected.x;
			if (projected.x > faceRight) faceRight = projected.x;
			if (projected.y < faceTop) faceTop = projected.y;
			if (projected.y > faceBottom) faceBottom = projected.y;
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
	if (!Number.isFinite(faceTop) || !Number.isFinite(faceBottom) || faceTop >= faceBottom) {
		faceTop = viewport.top;
		faceBottom = viewport.top + viewport.height;
	}
	const bandLeft = bands.map(() => Infinity);
	const bandRight = bands.map(() => -Infinity);
	const projectedSegment = (a: ViewPoint, b: ViewPoint) => {
		const aIn = a.z <= nearZ;
		const bIn = b.z <= nearZ;
		if (!aIn && !bIn) return null;
		if (aIn && bIn) {
			if (!a.screen || !b.screen) return null;
			return { a: a.screen, b: b.screen };
		}
		const t = (nearZ - a.z) / (b.z - a.z);
		const clipped = {
			x: a.x + (b.x - a.x) * t,
			y: a.y + (b.y - a.y) * t,
			z: nearZ
		};
		const clippedScreen = projectView(clipped.x, clipped.y, clipped.z);
		if (!clippedScreen) return null;
		if (aIn) {
			if (!a.screen) return null;
			return { a: a.screen, b: clippedScreen };
		}
		if (!b.screen) return null;
		return { a: clippedScreen, b: b.screen };
	};
	const includeSegment = (a: { x: number; y: number }, b: { x: number; y: number }) => {
		const minY = Math.min(a.y, b.y);
		const maxY = Math.max(a.y, b.y);
		for (let bandIndex = 0; bandIndex < bands.length; bandIndex += 1) {
			const band = bands[bandIndex];
			if (maxY < band.top || minY > band.bottom) continue;
			if (Math.abs(a.y - b.y) < 1e-9) {
				if (a.y < band.top || a.y > band.bottom) continue;
				if (a.x < bandLeft[bandIndex]) bandLeft[bandIndex] = a.x;
				if (a.x > bandRight[bandIndex]) bandRight[bandIndex] = a.x;
				if (b.x < bandLeft[bandIndex]) bandLeft[bandIndex] = b.x;
				if (b.x > bandRight[bandIndex]) bandRight[bandIndex] = b.x;
				continue;
			}
			const tTop = (band.top - a.y) / (b.y - a.y);
			const tBottom = (band.bottom - a.y) / (b.y - a.y);
			const t0 = Math.max(0, Math.min(tTop, tBottom));
			const t1 = Math.min(1, Math.max(tTop, tBottom));
			if (t0 > t1 + 1e-9) continue;
			const x0 = a.x + (b.x - a.x) * t0;
			const x1 = a.x + (b.x - a.x) * t1;
			const lo = Math.min(x0, x1);
			const hi = Math.max(x0, x1);
			if (lo < bandLeft[bandIndex]) bandLeft[bandIndex] = lo;
			if (hi > bandRight[bandIndex]) bandRight[bandIndex] = hi;
		}
	};
	for (const [aIndex, bIndex] of envelope.bodyEdges) {
		const segment = projectedSegment(
			getView(envelope.bodyPoints[aIndex]),
			getView(envelope.bodyPoints[bIndex])
		);
		if (segment) includeSegment(segment.a, segment.b);
	}
	const projectedBands: ProjectedBandContour[] = [];
	for (let bandIndex = 0; bandIndex < bands.length; bandIndex += 1) {
		let left = bandLeft[bandIndex];
		let right = bandRight[bandIndex];
		if (!Number.isFinite(left) || !Number.isFinite(right) || left >= right) {
			left = faceLeft;
			right = faceRight;
		}
		projectedBands.push({
			top: bands[bandIndex].top,
			bottom: bands[bandIndex].bottom,
			bodyLeft: left - marginPx,
			bodyRight: right + marginPx
		});
	}
	return {
		bands: projectedBands,
		faceLeft: faceLeft - marginPx,
		faceRight: faceRight + marginPx,
		faceTop: faceTop - marginPx,
		faceBottom: faceBottom + marginPx
	};
}

export const POSE_STRIP_HEIGHT_PX = 4;

export interface PoseStripEnvelope {
	top: number;
	stripHeight: number;
	stripCount: number;
	bodyLeft: Float64Array;
	bodyRight: Float64Array;
	faceLeft: number;
	faceRight: number;
	faceTop: number;
	faceBottom: number;
}

/** Neutral screen-space strip envelope for accumulating idle pose samples. */
export function createPoseStripAccumulator(
	viewport: StageViewport,
	stripHeight = POSE_STRIP_HEIGHT_PX
): PoseStripEnvelope {
	const height = Math.max(1, stripHeight);
	const stripCount = Math.max(1, Math.ceil(Math.max(1, viewport.height) / height));
	const bodyLeft = new Float64Array(stripCount);
	const bodyRight = new Float64Array(stripCount);
	bodyLeft.fill(Infinity);
	bodyRight.fill(-Infinity);
	return {
		top: viewport.top,
		stripHeight: height,
		stripCount,
		bodyLeft,
		bodyRight,
		faceLeft: Infinity,
		faceRight: -Infinity,
		faceTop: Infinity,
		faceBottom: -Infinity
	};
}

/**
 * Project one posed frame into vertical strips. Accumulating these per frame
 * keeps the union envelope cheap to merge and lets any later card band query
 * the frozen outer contour without projecting the mesh again.
 */
export function projectPoseStripEnvelope(
	envelope: AvatarPoseEnvelope,
	camera: PerspectiveCamera,
	viewport: StageViewport,
	stripHeight = POSE_STRIP_HEIGHT_PX
): PoseStripEnvelope | null {
	camera.updateMatrixWorld();
	const corner = new Vector3();
	const world = new Vector3();
	const projection = camera.projectionMatrix.elements;
	const nearZ = -camera.near;
	const projectView = (x: number, y: number, z: number) => {
		if (z > nearZ) return null;
		const clipX = projection[0] * x + projection[4] * y + projection[8] * z + projection[12];
		const clipY = projection[1] * x + projection[5] * y + projection[9] * z + projection[13];
		const clipW = projection[3] * x + projection[7] * y + projection[11] * z + projection[15];
		if (!Number.isFinite(clipW) || Math.abs(clipW) < 1e-12) return null;
		const ndcX = clipX / clipW;
		const ndcY = clipY / clipW;
		if (!Number.isFinite(ndcX) || !Number.isFinite(ndcY)) return null;
		return {
			x: viewport.left + ((ndcX + 1) / 2) * viewport.width,
			y: viewport.top + ((1 - ndcY) / 2) * viewport.height
		};
	};
	type ViewPoint = { x: number; y: number; z: number; screen: { x: number; y: number } | null };
	const viewCache = new Map<SkinnedInfluence[], ViewPoint>();
	const getView = (influences: SkinnedInfluence[]): ViewPoint => {
		const cached = viewCache.get(influences);
		if (cached) return cached;
		world.set(0, 0, 0);
		for (const influence of influences) {
			corner.set(influence.x, influence.y, influence.z).applyMatrix4(influence.bone.matrixWorld);
			world.addScaledVector(corner, influence.weight);
		}
		corner.copy(world).applyMatrix4(camera.matrixWorldInverse);
		const view: ViewPoint = {
			x: corner.x,
			y: corner.y,
			z: corner.z,
			screen: projectView(corner.x, corner.y, corner.z)
		};
		viewCache.set(influences, view);
		return view;
	};
	let faceLeft = Infinity;
	let faceRight = -Infinity;
	let faceTop = Infinity;
	let faceBottom = -Infinity;
	let bodyMinX = Infinity;
	let bodyMaxX = -Infinity;
	for (const entry of envelope.slices) {
		for (const point of entry.points) {
			const projected = getView(point).screen;
			if (!projected) continue;
			if (projected.x < faceLeft) faceLeft = projected.x;
			if (projected.x > faceRight) faceRight = projected.x;
			if (projected.y < faceTop) faceTop = projected.y;
			if (projected.y > faceBottom) faceBottom = projected.y;
		}
	}
	for (const point of envelope.bodyPoints) {
		const projected = getView(point).screen;
		if (!projected) continue;
		if (projected.x < bodyMinX) bodyMinX = projected.x;
		if (projected.x > bodyMaxX) bodyMaxX = projected.x;
	}
	for (const entry of envelope.staticFace) {
		for (let index = 0; index < entry.points.length; index += 3) {
			corner
				.set(entry.points[index], entry.points[index + 1], entry.points[index + 2])
				.applyMatrix4(entry.object.matrixWorld)
				.applyMatrix4(camera.matrixWorldInverse);
			const projected = projectView(corner.x, corner.y, corner.z);
			if (!projected) continue;
			if (projected.x < faceLeft) faceLeft = projected.x;
			if (projected.x > faceRight) faceRight = projected.x;
			if (projected.y < faceTop) faceTop = projected.y;
			if (projected.y > faceBottom) faceBottom = projected.y;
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
	if (!Number.isFinite(faceTop) || !Number.isFinite(faceBottom) || faceTop >= faceBottom) {
		faceTop = viewport.top;
		faceBottom = viewport.top + viewport.height;
	}
	const result = createPoseStripAccumulator(viewport, stripHeight);
	const stripTopBase = result.top;
	const h = result.stripHeight;
	const count = result.stripCount;
	const projectedSegment = (a: ViewPoint, b: ViewPoint) => {
		const aIn = a.z <= nearZ;
		const bIn = b.z <= nearZ;
		if (!aIn && !bIn) return null;
		if (aIn && bIn) {
			if (!a.screen || !b.screen) return null;
			return { a: a.screen, b: b.screen };
		}
		const t = (nearZ - a.z) / (b.z - a.z);
		const clipped = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: nearZ };
		const clippedScreen = projectView(clipped.x, clipped.y, clipped.z);
		if (!clippedScreen) return null;
		if (aIn) {
			if (!a.screen) return null;
			return { a: a.screen, b: clippedScreen };
		}
		if (!b.screen) return null;
		return { a: clippedScreen, b: b.screen };
	};
	const includeX = (strip: number, x: number) => {
		if (x < result.bodyLeft[strip]) result.bodyLeft[strip] = x;
		if (x > result.bodyRight[strip]) result.bodyRight[strip] = x;
	};
	for (const [aIndex, bIndex] of envelope.bodyEdges) {
		const segment = projectedSegment(
			getView(envelope.bodyPoints[aIndex]),
			getView(envelope.bodyPoints[bIndex])
		);
		if (!segment) continue;
		const { a, b } = segment;
		const minY = Math.min(a.y, b.y);
		const maxY = Math.max(a.y, b.y);
		if (maxY < stripTopBase || minY > stripTopBase + count * h) continue;
		if (Math.abs(a.y - b.y) < 1e-9) {
			if (a.y < stripTopBase || a.y > stripTopBase + count * h) continue;
			const strip = Math.min(count - 1, Math.max(0, Math.floor((a.y - stripTopBase) / h)));
			includeX(strip, a.x);
			includeX(strip, b.x);
			continue;
		}
		const start = Math.max(0, Math.floor((minY - stripTopBase) / h));
		const end = Math.min(count - 1, Math.floor((maxY - stripTopBase) / h));
		for (let strip = start; strip <= end; strip += 1) {
			const stripTop = stripTopBase + strip * h;
			const stripBottom = stripTop + h;
			const tTop = (stripTop - a.y) / (b.y - a.y);
			const tBottom = (stripBottom - a.y) / (b.y - a.y);
			const t0 = Math.max(0, Math.min(tTop, tBottom));
			const t1 = Math.min(1, Math.max(tTop, tBottom));
			if (t0 > t1 + 1e-9) continue;
			const x0 = a.x + (b.x - a.x) * t0;
			const x1 = a.x + (b.x - a.x) * t1;
			includeX(strip, Math.min(x0, x1));
			includeX(strip, Math.max(x0, x1));
		}
	}
	result.faceLeft = faceLeft;
	result.faceRight = faceRight;
	result.faceTop = faceTop;
	result.faceBottom = faceBottom;
	return result;
}

/** Union one projected frame into an accumulator of the same strip geometry. */
export function mergePoseStripEnvelope(target: PoseStripEnvelope, sample: PoseStripEnvelope): boolean {
	if (
		target.stripCount !== sample.stripCount ||
		target.bodyLeft.length !== sample.bodyLeft.length ||
		target.bodyRight.length !== sample.bodyRight.length
	) {
		return false;
	}
	if (
		Math.abs(target.top - sample.top) > 1e-9 ||
		Math.abs(target.stripHeight - sample.stripHeight) > 1e-9
	) {
		return false;
	}
	for (let strip = 0; strip < target.stripCount; strip += 1) {
		if (sample.bodyLeft[strip] < target.bodyLeft[strip]) target.bodyLeft[strip] = sample.bodyLeft[strip];
		if (sample.bodyRight[strip] > target.bodyRight[strip]) target.bodyRight[strip] = sample.bodyRight[strip];
	}
	if (sample.faceLeft < target.faceLeft) target.faceLeft = sample.faceLeft;
	if (sample.faceRight > target.faceRight) target.faceRight = sample.faceRight;
	if (sample.faceTop < target.faceTop) target.faceTop = sample.faceTop;
	if (sample.faceBottom > target.faceBottom) target.faceBottom = sample.faceBottom;
	return true;
}

/** Query per-band outer contours from a (possibly accumulated/frozen) strip envelope. */
export function poseContoursFromStripEnvelope(
	envelope: PoseStripEnvelope,
	bands: readonly PoseBandRange[],
	marginPx = 0,
	faceMarginPx = marginPx
): ProjectedPoseContours | null {
	if (
		!Number.isFinite(envelope.faceLeft) ||
		!Number.isFinite(envelope.faceRight) ||
		!Number.isFinite(envelope.faceTop) ||
		!Number.isFinite(envelope.faceBottom) ||
		envelope.faceLeft >= envelope.faceRight ||
		envelope.faceTop >= envelope.faceBottom
	) {
		return null;
	}
	const projectedBands = bands.map((band) => {
		let left = Infinity;
		let right = -Infinity;
		const start = Math.max(
			0,
			Math.floor((band.top - envelope.top) / envelope.stripHeight)
		);
		const end = Math.min(
			envelope.stripCount - 1,
			Math.floor((band.bottom - envelope.top) / envelope.stripHeight)
		);
		for (let strip = start; strip <= end; strip += 1) {
			const stripLeft = envelope.bodyLeft[strip];
			const stripRight = envelope.bodyRight[strip];
			if (Number.isFinite(stripLeft) && stripLeft < left) left = stripLeft;
			if (Number.isFinite(stripRight) && stripRight > right) right = stripRight;
		}
		if (!Number.isFinite(left) || !Number.isFinite(right) || left >= right) {
			left = envelope.faceLeft;
			right = envelope.faceRight;
		}
		return {
			top: band.top,
			bottom: band.bottom,
			bodyLeft: left - marginPx,
			bodyRight: right + marginPx
		};
	});
	return {
		bands: projectedBands,
		faceLeft: envelope.faceLeft - faceMarginPx,
		faceRight: envelope.faceRight + faceMarginPx,
		faceTop: envelope.faceTop - faceMarginPx,
		faceBottom: envelope.faceBottom + faceMarginPx
	};
}
