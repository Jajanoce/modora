import { test, expect, type Page } from '@playwright/test';
import { openApp } from './helpers';

const FULL_AVATAR = {
	chatDisplayMode: 'sidebar',
	sidebarPosition: 'right',
	chatWindowSplit: 'full'
} as const;

type Box = { x: number; y: number; width: number; height: number; right: number; bottom: number };
type AvatarReference = {
	bodyLeft: number;
	bodyRight: number;
	faceLeft: number;
	faceRight: number;
	faceTop?: number;
	faceBottom?: number;
	viewportWidth?: number;
	viewportHeight?: number;
	modelKey?: string;
	bands?: { top: number; bottom: number; bodyLeft: number; bodyRight: number }[];
};

const AVATAR_REFERENCE_EVENT = 'modora:avatar-stage-reference';

const userBox = (page: Page) => page.locator('.full-avatar-user-message');
const modoraBox = (page: Page) => page.locator('.speech-bubble-container');
const userCard = (page: Page) => page.locator('.full-avatar-user-message .bubble');
const modoraCard = (page: Page) => page.locator('.speech-bubble-container .speech-bubble');
const userLabel = (page: Page) => page.locator('.full-avatar-user-message > span:first-child');
const modoraLabel = (page: Page) => page.locator('.speech-bubble-container > span:first-child');

async function addMessage(page: Page, role: 'user' | 'assistant', content: string) {
	await page.evaluate(
		async ({ role, content }) => {
			const path = '/src/lib/stores/chat.svelte.ts';
			const { chatStore } = await import(/* @vite-ignore */ path);
			chatStore.addMessage(role, content);
		},
		{ role, content }
	);
}

async function clearMessages(page: Page) {
	await page.evaluate(async () => {
		const path = '/src/lib/stores/chat.svelte.ts';
		const { chatStore } = await import(/* @vite-ignore */ path);
		chatStore.clearMessages();
	});
}

async function settledBoxes(page: Page) {
	await page.evaluate(
		() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
	);
}

async function setSummaryReference(page: Page, reference: AvatarReference) {
	await page.evaluate(
		({ event, reference }) => {
			window.dispatchEvent(new CustomEvent(event, { detail: reference }));
		},
		{ event: AVATAR_REFERENCE_EVENT, reference }
	);
	await settledBoxes(page);
}

async function rectOf(locator: ReturnType<Page['locator']>): Promise<Box> {
	const box = (await locator.boundingBox())!;
	return { ...box, right: box.x + box.width, bottom: box.y + box.height };
}

async function installLiveStores(page: Page) {
	await page.evaluate(async () => {
		const vrmPath = '/src/lib/stores/vrm.svelte.ts';
		const animPath = '/src/lib/stores/animation-library.svelte.ts';
		const chatPath = '/src/lib/stores/chat.svelte.ts';
		const { vrmStore } = await import(/* @vite-ignore */ vrmPath);
		const { animationLibraryStore } = await import(/* @vite-ignore */ animPath);
		const { chatStore } = await import(/* @vite-ignore */ chatPath);
		(window as any).__liveStores = { vrmStore, animationLibraryStore, chatStore };
	});
}

async function setOrder(page: Page, order: 'user-latest' | 'modora-latest') {
	await page.evaluate(() => {
		(window as any).__liveStores.chatStore.clearMessages();
	});
	if (order === 'user-latest') {
		await addMessage(page, 'assistant', 'Live reply');
		await addMessage(page, 'user', 'Live user');
	} else {
		await addMessage(page, 'user', 'Live user');
		await addMessage(page, 'assistant', 'Live reply');
	}
	await expect(page.locator('.full-avatar-user-message')).toContainText('Live user');
	await expect(page.locator('.speech-bubble-container .message')).toHaveText('Live reply');
}

async function setIdlePoolLive(page: Page, ids: string[]) {
	await page.evaluate((value) => {
		(window as any).__liveStores.animationLibraryStore.setIdlePool(value);
	}, ids);
}

async function waitForStableReference(
	page: Page,
	{ minCount = 1, width, height }: { minCount?: number; width?: number; height?: number } = {}
) {
	await expect
		.poll(
			() =>
				page.evaluate(
					({ minCount, width, height }) => {
						const refs = ((window as any).__refs ?? []) as AvatarReference[];
						if (refs.length < minCount) return false;
						const last = refs[refs.length - 1];
						if (!last || !Array.isArray(last.bands) || last.bands.length === 0) return false;
						if (width !== undefined && Math.abs((last.viewportWidth ?? -1) - width) > 0.5) return false;
						if (height !== undefined && Math.abs((last.viewportHeight ?? -1) - height) > 0.5) return false;
						return true;
					},
					{ minCount, width, height }
				),
			{ timeout: 120_000 }
		)
		.toBe(true);
	await settledBoxes(page);
}

async function installLiveAvatarProbe(page: Page) {
	await page.evaluate(async () => {
		const vrmPath = '/src/lib/stores/vrm.svelte.ts';
		const { vrmStore } = await import(/* @vite-ignore */ vrmPath);
		const vrm = (vrmStore as unknown as { vrm: any }).vrm;
		if (!vrm) throw new Error('live avatar missing');
		let root: any = vrm.scene;
		while (root.parent) root = root.parent;
		let camera: any = null;
		root.traverse((obj: any) => {
			if (obj.isCamera) camera = obj;
		});
		if (!camera) throw new Error('live camera missing');
		const humanoid = vrm.humanoid;
		(window as any).__part6Bones = {
			leftHand: humanoid.getRawBoneNode('leftHand') ?? humanoid.getRawBoneNode('leftUpperArm'),
			head: humanoid.getRawBoneNode('head')
		};
		const bodyNames = [
			'spine', 'chest', 'upperChest',
			'leftShoulder', 'rightShoulder',
			'leftUpperArm', 'rightUpperArm',
			'leftLowerArm', 'rightLowerArm',
			'leftHand', 'rightHand'
		];
		const faceNames = ['head', 'neck'];
		const bodyBones = new Set(bodyNames.map((name) => humanoid.getRawBoneNode(name)).filter(Boolean));
		const faceBones = new Set(faceNames.map((name) => humanoid.getRawBoneNode(name)).filter(Boolean));
		const meshes: {
			mesh: any;
			neededIndices: number[];
			faceIndices: number[];
			bodyTriangles: [number, number, number][];
			xs: Float32Array;
			ys: Float32Array;
			valid: Uint8Array;
		}[] = [];
		vrm.scene.traverse((obj: any) => {
			if (!obj.isMesh || !obj.isSkinnedMesh) return;
			const name = `${obj.name} ${obj.parent?.name ?? ''}`;
			if (/hair/i.test(name)) return;
			const isFace = /face/i.test(name);
			const position = obj.geometry.getAttribute('position');
			const skinIndex = obj.geometry.getAttribute('skinIndex');
			const skinWeight = obj.geometry.getAttribute('skinWeight');
			if (!position || !skinIndex || !skinWeight) return;
			const bones = obj.skeleton.bones;
			const kinds = new Uint8Array(position.count);
			const faceIndices: number[] = [];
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
				if (isFace || faceBones.has(bone)) {
					kinds[index] = 2;
					faceIndices.push(index);
				} else if (bodyBones.has(bone)) {
					kinds[index] = 1;
				}
			}
			const indexAttr = obj.geometry.getIndex?.();
			const triangleCount = indexAttr ? Math.floor(indexAttr.count / 3) : Math.floor(position.count / 3);
			const bodyTriangles: [number, number, number][] = [];
			const needed = new Set<number>(faceIndices);
			for (let triangle = 0; triangle < triangleCount; triangle += 1) {
				const base = triangle * 3;
				const a = indexAttr ? indexAttr.getX(base) : base;
				const b = indexAttr ? indexAttr.getX(base + 1) : base + 1;
				const c = indexAttr ? indexAttr.getX(base + 2) : base + 2;
				if (kinds[a] !== 1 && kinds[b] !== 1 && kinds[c] !== 1) continue;
				bodyTriangles.push([a, b, c]);
				needed.add(a);
				needed.add(b);
				needed.add(c);
			}
			meshes.push({
				mesh: obj,
				neededIndices: [...needed],
				faceIndices,
				bodyTriangles,
				xs: new Float32Array(position.count),
				ys: new Float32Array(position.count),
				valid: new Uint8Array(position.count)
			});
		});
		const Vector = vrm.scene.position.constructor;
		const vertex = new Vector();
		const edgeBandRange = (
			ax: number,
			ay: number,
			bx: number,
			by: number,
			top: number,
			bottom: number
		): [number, number] | null => {
			const minY = Math.min(ay, by);
			const maxY = Math.max(ay, by);
			if (maxY < top || minY > bottom) return null;
			if (Math.abs(ay - by) < 1e-9) {
				if (ay < top || ay > bottom) return null;
				return [Math.min(ax, bx), Math.max(ax, bx)];
			}
			const tTop = (top - ay) / (by - ay);
			const tBottom = (bottom - ay) / (by - ay);
			const t0 = Math.max(0, Math.min(tTop, tBottom));
			const t1 = Math.min(1, Math.max(tTop, tBottom));
			if (t0 > t1 + 1e-9) return null;
			const x0 = ax + (bx - ax) * t0;
			const x1 = ax + (bx - ax) * t1;
			return [Math.min(x0, x1), Math.max(x0, x1)];
		};
		(window as any).__part6Probe = {
			sample(top: number, bottom: number) {
				vrm.scene.updateMatrixWorld(true);
				camera.updateMatrixWorld();
				let bodyLeft = Infinity;
				let bodyRight = -Infinity;
				let faceLeft = Infinity;
				let faceRight = -Infinity;
				let faceTop = Infinity;
				let faceBottom = -Infinity;
				let bodyCount = 0;
				for (const data of meshes) {
					const { mesh, neededIndices, faceIndices, bodyTriangles, xs, ys, valid } = data;
					for (const index of neededIndices) {
						mesh.getVertexPosition(index, vertex);
						vertex.applyMatrix4(mesh.matrixWorld).project(camera);
						if (Number.isFinite(vertex.x) && Number.isFinite(vertex.y)) {
							xs[index] = ((vertex.x + 1) / 2) * window.innerWidth;
							ys[index] = ((1 - vertex.y) / 2) * window.innerHeight;
							valid[index] = 1;
						} else {
							valid[index] = 0;
						}
					}
					for (const index of faceIndices) {
						if (!valid[index]) continue;
						if (xs[index] < faceLeft) faceLeft = xs[index];
						if (xs[index] > faceRight) faceRight = xs[index];
						if (ys[index] < faceTop) faceTop = ys[index];
						if (ys[index] > faceBottom) faceBottom = ys[index];
					}
					for (const [a, b, c] of bodyTriangles) {
						if (!valid[a] || !valid[b] || !valid[c]) continue;
						for (const [from, to] of [
							[a, b],
							[b, c],
							[c, a]
						] as const) {
							const range = edgeBandRange(xs[from], ys[from], xs[to], ys[to], top, bottom);
							if (!range) continue;
							if (range[0] < bodyLeft) bodyLeft = range[0];
							if (range[1] > bodyRight) bodyRight = range[1];
							bodyCount += 1;
						}
					}
				}
				return {
					body: bodyCount > 0 ? { left: bodyLeft, right: bodyRight, count: bodyCount } : null,
					face: { left: faceLeft, right: faceRight, top: faceTop, bottom: faceBottom }
				};
			}
		};
	});
}

type CardSample = {
	modoraCard: Box;
	userCard: Box;
	modoraLabel: Box;
	userLabel: Box;
	modoraAnchor: string | null;
	userAnchor: string | null;
	impossible: string | null;
	visualTop: number;
	visualBottom: number;
	refCount: number;
	boneMotion: number[];
};

type ContourSample = {
	body: { left: number; right: number; count: number } | null;
	face: { left: number; right: number; top: number; bottom: number };
};

async function sampleCards(page: Page): Promise<CardSample> {
	return page.evaluate(() => {
		const rect = (selector: string) => {
			const element = document.querySelector(selector);
			if (!element) throw new Error(`missing ${selector}`);
			const box = element.getBoundingClientRect();
			return {
				x: box.x,
				y: box.y,
				width: box.width,
				height: box.height,
				right: box.right,
				bottom: box.bottom
			};
		};
		const modoraCard = rect('.full-avatar-entry--modora .speech-bubble');
		const userCard = rect('.full-avatar-entry--user .bubble');
		const modoraLabel = rect('.full-avatar-entry--modora .speech-bubble-container > span:first-child');
		const userLabel = rect('.full-avatar-entry--user .full-avatar-user-message > span:first-child');
		const stack = document.querySelector('.full-avatar-stack')!;
		const bones = (window as any).__part6Bones;
		const boneMotion: number[] = [];
		for (const bone of [bones?.leftHand, bones?.head]) {
			const e = bone?.matrixWorld?.elements;
			if (e) boneMotion.push(e[12], e[13], e[14]);
		}
		return {
			modoraCard,
			userCard,
			modoraLabel,
			userLabel,
			modoraAnchor: stack.getAttribute('data-modora-anchor'),
			userAnchor: stack.getAttribute('data-user-anchor'),
			impossible: stack.getAttribute('data-impossible'),
			visualTop: Math.min(modoraCard.y, userCard.y, modoraLabel.y, userLabel.y),
			visualBottom: Math.max(modoraCard.bottom, userCard.bottom),
			refCount: (((window as any).__refs ?? []) as unknown[]).length,
			boneMotion
		};
	});
}

async function sampleContour(page: Page, top: number, bottom: number): Promise<ContourSample> {
	return page.evaluate(
		({ top, bottom }) => (window as any).__part6Probe.sample(top, bottom),
		{ top, bottom }
	);
}

function assertFrozenLiveSamples(
	samples: CardSample[],
	contours: { sample: CardSample; contour: ContourSample }[],
	width: number,
	label: string
) {
	expect(samples.length, `${label} samples`).toBeGreaterThan(10);
	for (const key of ['modoraCard', 'userCard', 'modoraLabel', 'userLabel'] as const) {
		for (const field of ['x', 'y', 'width', 'height'] as const) {
			const values = samples.map((sample) => sample[key][field]);
			const spread = Math.max(...values) - Math.min(...values);
			expect(spread, `${label} ${key}.${field} spread ${spread}`).toBeLessThanOrEqual(0.5);
		}
	}
	// No per-frame reference churn once frozen.
	expect(new Set(samples.map((sample) => sample.refCount)).size, `${label} reference count`).toBe(1);

	// The avatar really moved during the sampled idle interval.
	const bodyLefts = contours
		.map(({ contour }) => contour.body?.left)
		.filter((v): v is number => v !== undefined);
	const bodyRights = contours
		.map(({ contour }) => contour.body?.right)
		.filter((v): v is number => v !== undefined);
	const faceLefts = contours.map(({ contour }) => contour.face.left);
	const boneRange = Math.max(
		...samples[0].boneMotion.map((_, index) => {
			const values = samples.map((sample) => sample.boneMotion[index]);
			return Math.max(...values) - Math.min(...values);
		})
	);
	const motionSpan = Math.max(
		bodyLefts.length ? Math.max(...bodyLefts) - Math.min(...bodyLefts) : 0,
		bodyRights.length ? Math.max(...bodyRights) - Math.min(...bodyRights) : 0,
		Math.max(...faceLefts) - Math.min(...faceLefts),
		boneRange * 100
	);
	expect(motionSpan, `${label} idle animation motion`).toBeGreaterThan(5);

	for (const [index, { sample, contour }] of contours.entries()) {
		const face = contour.face;
		for (const [role, card, cardLabel] of [
			['modora', sample.modoraCard, sample.modoraLabel],
			['user', sample.userCard, sample.userLabel]
		] as const) {
			const box = {
				x: Math.min(card.x, cardLabel.x),
				y: Math.min(card.y, cardLabel.y),
				right: Math.max(card.right, cardLabel.right),
				bottom: Math.max(card.bottom, cardLabel.bottom)
			};
			const overlapsFace =
				box.x < face.right && box.right > face.left && box.y < face.bottom && box.bottom > face.top;
			expect(overlapsFace, `${label} sample ${index} ${role} overlaps actual face`).toBe(false);
		}
		if (contour.body) {
			if (sample.modoraAnchor === 'body') {
				const gap = contour.body.left - sample.modoraCard.right;
				expect(gap, `${label} sample ${index} modora body gap ${gap}`).toBeGreaterThanOrEqual(-0.5);
			}
			if (sample.userAnchor === 'body') {
				const gap = sample.userCard.x - contour.body.right;
				expect(gap, `${label} sample ${index} user body gap ${gap}`).toBeGreaterThanOrEqual(-0.5);
			}
		}
		expect(sample.modoraCard.x, `${label} sample ${index} modora inside`).toBeGreaterThanOrEqual(-0.5);
		expect(sample.userCard.right, `${label} sample ${index} user inside`).toBeLessThanOrEqual(width + 0.5);
	}
}

test(
	'Part6 frozen card placement stays identical across idle animation frames and stays face/body safe at three viewports',
	{ tag: '@avatar' },
	async ({ page }) => {
		test.setTimeout(420_000);
		await page.addInitScript(() => {
			(window as any).__refs = [];
			window.addEventListener('modora:avatar-stage-reference', (event) => {
				(window as any).__refs.push((event as CustomEvent).detail);
			});
		});
		await page.setViewportSize({ width: 1920, height: 1080 });
		await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
		await openApp(page, FULL_AVATAR);
		await installLiveStores(page);
		await setIdlePoolLive(page, ['idle_2']);
		await setOrder(page, 'user-latest');
		await waitForStableReference(page, { width: 1920, height: 1080 });
		await installLiveAvatarProbe(page);

		const collect = async (frames: number) => {
			const samples: CardSample[] = [];
			const contours: { sample: CardSample; contour: ContourSample }[] = [];
			const probeEvery = Math.max(1, Math.floor(frames / 6));
			for (let frame = 0; frame < frames; frame += 1) {
				await page.waitForTimeout(50);
				const sample = await sampleCards(page);
				samples.push(sample);
				if (frame % probeEvery === 0 || frame === frames - 1) {
					contours.push({ sample, contour: await sampleContour(page, sample.visualTop, sample.visualBottom) });
				}
			}
			return { samples, contours };
		};

		const wide = await collect(30);
		assertFrozenLiveSamples(wide.samples, wide.contours, 1920, '1920x1080 idle');
		expect(wide.samples[0].impossible).toBe('false');

		let refCount = await page.evaluate(() => ((window as any).__refs as unknown[]).length);
		await page.setViewportSize({ width: 960, height: 1080 });
		await waitForStableReference(page, { minCount: refCount + 1, width: 960, height: 1080 });
		const tall = await collect(24);
		assertFrozenLiveSamples(tall.samples, tall.contours, 960, '960x1080 idle');

		refCount = await page.evaluate(() => ((window as any).__refs as unknown[]).length);
		await page.setViewportSize({ width: 960, height: 600 });
		await waitForStableReference(page, { minCount: refCount + 1, width: 960, height: 600 });
		const compact = await collect(24);
		assertFrozenLiveSamples(compact.samples, compact.contours, 960, '960x600 idle');
	}
);

test('Part6 recomputes frozen layout on resize and display-mode re-entry with fresh geometry', async ({
	page
}) => {
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openApp(page, FULL_AVATAR);
	const initial: AvatarReference = { bodyLeft: 700, bodyRight: 1220, faceLeft: 800, faceRight: 1120 };
	await setSummaryReference(page, initial);
	await addMessage(page, 'user', 'Resize probe');
	await addMessage(page, 'assistant', 'Resize reply');
	await expect(userBox(page)).toContainText('Resize probe');
	await expect(modoraBox(page).locator('.message')).toHaveText('Resize reply');
	await settledBoxes(page);
	let modora = await rectOf(modoraCard(page));
	let user = await rectOf(userCard(page));
	expect(modora.right).toBeCloseTo(initial.bodyLeft - 20, 0);
	expect(user.x).toBeCloseTo(initial.bodyRight + 20, 0);
	const wideRight = modora.right;

	// Resize produces a fresh position from the new viewport geometry.
	await page.setViewportSize({ width: 960, height: 1080 });
	const resized: AvatarReference = { bodyLeft: 320, bodyRight: 660, faceLeft: 380, faceRight: 600 };
	await setSummaryReference(page, resized);
	modora = await rectOf(modoraCard(page));
	user = await rectOf(userCard(page));
	expect(modora.right).toBeCloseTo(resized.bodyLeft - 20, 0);
	expect(user.x).toBeCloseTo(resized.bodyRight + 20, 0);
	expect(Math.abs(modora.right - wideRight)).toBeGreaterThan(100);

	// Leaving full avatar clears the old measured reference; re-entry recomputes
	// instead of reusing the stale custom geometry.
	await page.evaluate(async () => {
		const path = '/src/lib/stores/display.svelte.ts';
		const { displayStore } = await import(/* @vite-ignore */ path);
		displayStore.setChatWindowSplit('50-50');
	});
	await expect(page.locator('.full-avatar-stack')).toHaveCount(0);
	await page.evaluate(async () => {
		const path = '/src/lib/stores/display.svelte.ts';
		const { displayStore } = await import(/* @vite-ignore */ path);
		displayStore.setChatWindowSplit('full');
	});
	await expect(userBox(page)).toContainText('Resize probe');
	await settledBoxes(page);
	const fallbackModora = await rectOf(modoraCard(page));
	expect(await page.locator('.full-avatar-stack').getAttribute('data-modora-anchor')).toBe('gutter');
	expect(Math.abs(fallbackModora.right - (resized.bodyLeft - 20))).toBeGreaterThan(20);

	const reentered: AvatarReference = { bodyLeft: 250, bodyRight: 710, faceLeft: 330, faceRight: 630 };
	await setSummaryReference(page, reentered);
	modora = await rectOf(modoraCard(page));
	user = await rectOf(userCard(page));
	expect(modora.right).toBeCloseTo(reentered.bodyLeft - 20, 0);
	expect(user.x).toBeCloseTo(reentered.bodyRight + 20, 0);
});

test('Part6 ignores live-shaped same-key animation references while frozen and recomputes on a new message', async ({
	page
}) => {
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openApp(page, FULL_AVATAR);
	await addMessage(page, 'user', 'Freeze guard question');
	await addMessage(page, 'assistant', 'Freeze guard reply');
	await expect(userBox(page)).toContainText('Freeze guard question');
	await settledBoxes(page);

	const liveReference = async (bodyLeft: number, bodyRight: number) =>
		page.evaluate(
			async ({ bodyLeft, bodyRight }) => {
				const path = '/src/lib/components/chat/full-avatar-layout.ts';
				const layout = await import(/* @vite-ignore */ path);
				const stack = document.querySelector<HTMLElement>('.full-avatar-stack')!;
				const bands = layout.computeFullAvatarBandRanges({
					viewportWidth: window.innerWidth,
					viewportHeight: window.innerHeight,
					stackHeight: stack.clientHeight,
					cardCount: stack.querySelectorAll(':scope > .full-avatar-entry').length,
					compact: window.innerWidth <= 760
				});
				const vrmPath = '/src/lib/stores/vrm.svelte.ts';
				const { vrmStore } = await import(/* @vite-ignore */ vrmPath);
				return {
					bodyLeft,
					bodyRight,
					faceLeft: 760,
					faceRight: 1040,
					faceTop: 120,
					faceBottom: 360,
					viewportWidth: window.innerWidth,
					viewportHeight: window.innerHeight,
					modelKey: vrmStore.effectiveModelUrl ?? '',
					bands: bands.map((band: { top: number; bottom: number }) => ({
						top: band.top,
						bottom: band.bottom,
						bodyLeft,
						bodyRight
					}))
				};
			},
			{ bodyLeft, bodyRight }
		);

	const first = await liveReference(640, 1280);
	await setSummaryReference(page, first);
	let modora = await rectOf(modoraCard(page));
	let user = await rectOf(userCard(page));
	expect(modora.right).toBeCloseTo(640 - 20, 0);
	expect(user.x).toBeCloseTo(1280 + 20, 0);

	// Same viewport/model/bands with different contours is animation-driven
	// churn and must be ignored while frozen.
	const churn = {
		...first,
		bodyLeft: 560,
		bodyRight: 1360,
		bands: first.bands!.map(
			(band: { top: number; bottom: number; bodyLeft: number; bodyRight: number }) => ({
				...band,
				bodyLeft: 560,
				bodyRight: 1360
			})
		)
	};
	await setSummaryReference(page, churn);
	modora = await rectOf(modoraCard(page));
	user = await rectOf(userCard(page));
	expect(modora.right).toBeCloseTo(640 - 20, 0);
	expect(user.x).toBeCloseTo(1280 + 20, 0);

	// A new message entering the stack is a recompute trigger and accepts the
	// fresh measured bands from the scene.
	await addMessage(page, 'user', 'New message trigger');
	await expect(userBox(page)).toContainText('New message trigger');
	await settledBoxes(page);
	const next = await liveReference(700, 1200);
	await setSummaryReference(page, next);
	modora = await rectOf(modoraCard(page));
	user = await rectOf(userCard(page));
	expect(modora.right).toBeCloseTo(700 - 20, 0);
	expect(user.x).toBeCloseTo(1200 + 20, 0);
	expect(await page.locator('.full-avatar-stack').getAttribute('data-impossible')).toBe('false');
});

test('Part6 new message entering the stack rises with the existing smooth FLIP', async ({ page }) => {
	test.setTimeout(120_000);
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openApp(page, FULL_AVATAR);
	const reference: AvatarReference = {
		bodyLeft: 760,
		bodyRight: 1350,
		faceLeft: 840,
		faceRight: 1080,
		faceTop: 180,
		faceBottom: 500
	};
	await setSummaryReference(page, reference);
	await addMessage(page, 'user', 'Rise probe');
	await expect(userBox(page)).toContainText('Rise probe');
	await settledBoxes(page);

	const result = await page.evaluate(async () => {
		const chatPath = '/src/lib/stores/chat.svelte.ts';
		const { chatStore } = await import(/* @vite-ignore */ chatPath);
		const rect = (selector: string) => {
			const element = document.querySelector(selector);
			if (!element) return null;
			const box = element.getBoundingClientRect();
			return { x: box.x, y: box.y, width: box.width, height: box.height, right: box.right, bottom: box.bottom };
		};
		const sample = () => ({
			modora: rect('.full-avatar-entry--modora .speech-bubble'),
			user: rect('.full-avatar-entry--user .bubble'),
			entries: document.querySelectorAll('.full-avatar-entry').length,
			stageTransform: getComputedStyle(document.querySelector('.vrm-stage')!).transform
		});
		const before = sample();
		chatStore.addMessage('assistant', 'Rise reply');
		await new Promise<void>((done) => requestAnimationFrame(() => done()));
		const animations = [...document.querySelectorAll<HTMLElement>('.full-avatar-entry')].flatMap((entry) =>
			entry.getAnimations()
		);
		const durations = animations.map((animation) => {
			const timing = animation.effect?.getTiming();
			return typeof timing?.duration === 'number' ? timing.duration : 0;
		});
		const frames = [];
		for (let frame = 0; frame < 24; frame += 1) {
			await new Promise<void>((done) => requestAnimationFrame(() => done()));
			frames.push(sample());
		}
		return { before, animations: animations.length, durations, frames, final: sample() };
	});

	expect(result.animations).toBeGreaterThan(0);
	expect(result.durations.some((duration) => duration > 0)).toBe(true);
	expect(result.before.user).not.toBeNull();
	expect(result.before.user!.y).toBeGreaterThan(result.final.user!.y);
	const animatedYs = new Set(
		result.frames.map((frame) => frame.user && Math.round(frame.user.y * 2) / 2)
	);
	expect(animatedYs.size).toBeGreaterThan(2);
	for (const frame of result.frames) {
		expect(frame.entries).toBe(2);
		expect(frame.modora).not.toBeNull();
		expect(frame.user).not.toBeNull();
		expect(frame.user!.x).toBeGreaterThanOrEqual(1350 + 16 - 0.5);
		expect(frame.user!.x).toBeLessThanOrEqual(1350 + 24 + 0.5);
		expect(frame.modora!.right).toBeLessThanOrEqual(760 - 16 + 0.5);
		expect(frame.modora!.right).toBeGreaterThanOrEqual(760 - 24 - 0.5);
		expect(frame.stageTransform).toBe('none');
	}
	const finalModora = result.final.modora!;
	const finalUser = result.final.user!;
	const finalGap =
		finalModora.y < finalUser.y ? finalUser.y - finalModora.bottom : finalModora.y - finalUser.bottom;
	expect(finalGap).toBeGreaterThanOrEqual(12 - 0.5);
	expect(finalGap).toBeLessThanOrEqual(16 + 0.5);
});
