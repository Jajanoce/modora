import {
	Vector3,
	type BufferAttribute,
	type InterleavedBufferAttribute,
	type Mesh,
	type Object3D,
	type PerspectiveCamera
} from 'three';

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

export interface RestTorsoPart {
	mesh: Mesh;
	/** Mesh-local rest positions (x, y, z triplets) for torso-connected geometry. */
	points: Float32Array;
	/** Triangle edges over `points` used to intersect the chest band. */
	edges: [number, number][];
}

export interface RestTorsoEnvelope {
	parts: RestTorsoPart[];
}

export interface RestTorsoContour {
	left: number;
	right: number;
}

type SkinnedMeshLike = Mesh & {
	isSkinnedMesh?: boolean;
	skeleton?: { bones: Object3D[] };
};

/**
 * Cache a model's rest-pose torso geometry once per model. Vertices are
 * classified by their dominant skin bone so arms, face and hair never widen
 * the torso contour; triangles touching a torso vertex keep the band contour
 * continuous even where the chest band crosses between vertices.
 */
export function buildRestTorsoEnvelope(
	root: Object3D,
	torsoBones: ReadonlySet<Object3D>
): RestTorsoEnvelope | null {
	if (torsoBones.size === 0) return null;
	const parts: RestTorsoPart[] = [];
	root.traverse((child) => {
		const mesh = child as SkinnedMeshLike;
		if (!mesh.isMesh || !mesh.isSkinnedMesh || !mesh.skeleton) return;
		const name = `${mesh.name} ${mesh.parent?.name ?? ''}`;
		if (/hair/i.test(name)) return;
		const position = mesh.geometry?.getAttribute('position') as
			| BufferAttribute
			| InterleavedBufferAttribute
			| undefined;
		const skinIndex = mesh.geometry?.getAttribute('skinIndex');
		const skinWeight = mesh.geometry?.getAttribute('skinWeight');
		if (!position || !skinIndex || !skinWeight) return;
		const bones = mesh.skeleton.bones;
		const torsoVertex = new Uint8Array(position.count);
		let torsoVertexCount = 0;
		for (let index = 0; index < position.count; index += 1) {
			let dominant = 0;
			let best = -1;
			for (let component = 0; component < 4; component += 1) {
				const weight = skinWeight.getComponent(index, component);
				if (weight > best) {
					best = weight;
					dominant = component;
				}
			}
			const bone = bones[skinIndex.getComponent(index, dominant)];
			if (bone && torsoBones.has(bone)) {
				torsoVertex[index] = 1;
				torsoVertexCount += 1;
			}
		}
		if (torsoVertexCount === 0) return;
		const indexAttr = mesh.geometry.getIndex?.();
		const triangleCount = indexAttr
			? Math.floor(indexAttr.count / 3)
			: Math.floor(position.count / 3);
		const used = new Uint8Array(position.count);
		const edgeSet = new Set<string>();
		const edges: [number, number][] = [];
		const addEdge = (a: number, b: number) => {
			if (a === b) return;
			const lo = Math.min(a, b);
			const hi = Math.max(a, b);
			const key = `${lo}:${hi}`;
			if (edgeSet.has(key)) return;
			edgeSet.add(key);
			edges.push([a, b]);
		};
		for (let triangle = 0; triangle < triangleCount; triangle += 1) {
			const base = triangle * 3;
			const a = indexAttr ? indexAttr.getX(base) : base;
			const b = indexAttr ? indexAttr.getX(base + 1) : base + 1;
			const c = indexAttr ? indexAttr.getX(base + 2) : base + 2;
			if (!torsoVertex[a] && !torsoVertex[b] && !torsoVertex[c]) continue;
			used[a] = 1;
			used[b] = 1;
			used[c] = 1;
			addEdge(a, b);
			addEdge(b, c);
			addEdge(c, a);
		}
		for (let index = 0; index < position.count; index += 1) {
			if (torsoVertex[index]) used[index] = 1;
		}
		const pointIndex = new Map<number, number>();
		const points: number[] = [];
		for (let index = 0; index < position.count; index += 1) {
			if (!used[index]) continue;
			pointIndex.set(index, points.length / 3);
			points.push(position.getX(index), position.getY(index), position.getZ(index));
		}
		if (points.length < 3) return;
		const mappedEdges: [number, number][] = [];
		for (const [a, b] of edges) {
			const pa = pointIndex.get(a);
			const pb = pointIndex.get(b);
			if (pa === undefined || pb === undefined || pa === pb) continue;
			mappedEdges.push([pa, pb]);
		}
		parts.push({
			mesh,
			points: Float32Array.from(points),
			edges: mappedEdges
		});
	});
	return parts.length > 0 ? { parts } : null;
}

/**
 * Project the cached rest torso geometry once per (model, viewport, display
 * mode) and measure its left/right contour where it crosses the chest band.
 * Rest geometry comes from mesh-local rest positions transformed by each
 * mesh's world matrix, so live animation never moves the placement reference.
 */
export function projectRestTorsoContour(
	envelope: RestTorsoEnvelope,
	camera: PerspectiveCamera,
	viewport: StageViewport,
	band: PoseBandRange,
	marginPx = 0
): RestTorsoContour | null {
	camera.updateMatrixWorld();
	const corner = new Vector3();
	const projection = camera.projectionMatrix.elements;
	const nearZ = -camera.near;
	const projectPoint = (mesh: Mesh, x: number, y: number, z: number) => {
		corner.set(x, y, z).applyMatrix4(mesh.matrixWorld).applyMatrix4(camera.matrixWorldInverse);
		if (corner.z > nearZ) return null;
		const clipX =
			projection[0] * corner.x +
			projection[4] * corner.y +
			projection[8] * corner.z +
			projection[12];
		const clipY =
			projection[1] * corner.x +
			projection[5] * corner.y +
			projection[9] * corner.z +
			projection[13];
		const clipW =
			projection[3] * corner.x +
			projection[7] * corner.y +
			projection[11] * corner.z +
			projection[15];
		if (!Number.isFinite(clipW) || Math.abs(clipW) < 1e-12) return null;
		const ndcX = clipX / clipW;
		const ndcY = clipY / clipW;
		if (!Number.isFinite(ndcX) || !Number.isFinite(ndcY)) return null;
		return {
			x: viewport.left + ((ndcX + 1) / 2) * viewport.width,
			y: viewport.top + ((1 - ndcY) / 2) * viewport.height
		};
	};
	let left = Infinity;
	let right = -Infinity;
	const includePoint = (x: number, y: number) => {
		if (y < band.top || y > band.bottom) return;
		if (x < left) left = x;
		if (x > right) right = x;
	};
	const includeEdge = (
		a: { x: number; y: number },
		b: { x: number; y: number }
	) => {
		const minY = Math.min(a.y, b.y);
		const maxY = Math.max(a.y, b.y);
		if (maxY < band.top || minY > band.bottom) return;
		if (Math.abs(a.y - b.y) < 1e-9) {
			if (a.y < band.top || a.y > band.bottom) return;
			if (a.x < left) left = a.x;
			if (a.x > right) right = a.x;
			if (b.x < left) left = b.x;
			if (b.x > right) right = b.x;
			return;
		}
		const tTop = (band.top - a.y) / (b.y - a.y);
		const tBottom = (band.bottom - a.y) / (b.y - a.y);
		const t0 = Math.max(0, Math.min(tTop, tBottom));
		const t1 = Math.min(1, Math.max(tTop, tBottom));
		if (t0 > t1 + 1e-9) return;
		const x0 = a.x + (b.x - a.x) * t0;
		const x1 = a.x + (b.x - a.x) * t1;
		if (x0 < left) left = x0;
		if (x1 < left) left = x1;
		if (x0 > right) right = x0;
		if (x1 > right) right = x1;
	};
	for (const part of envelope.parts) {
		const count = Math.floor(part.points.length / 3);
		const projected: ({ x: number; y: number } | null)[] = new Array(count).fill(null);
		for (let index = 0; index < count; index += 1) {
			const point = projectPoint(
				part.mesh,
				part.points[index * 3],
				part.points[index * 3 + 1],
				part.points[index * 3 + 2]
			);
			projected[index] = point;
			if (point) includePoint(point.x, point.y);
		}
		for (const [a, b] of part.edges) {
			const pa = projected[a];
			const pb = projected[b];
			if (!pa || !pb) continue;
			includeEdge(pa, pb);
		}
	}
	if (!Number.isFinite(left) || !Number.isFinite(right) || left >= right) return null;
	return { left: left - marginPx, right: right + marginPx };
}
