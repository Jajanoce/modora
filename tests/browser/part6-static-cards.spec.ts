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
	faceLeft?: number;
	faceRight?: number;
	faceTop?: number;
	faceBottom?: number;
	viewportWidth?: number;
	viewportHeight?: number;
	modelKey?: string;
	displayMode?: string;
	bands?: unknown[];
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

async function waitForRestReference(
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
						if (!last) return false;
						const hasViewport =
							typeof last.viewportWidth === 'number' && typeof last.viewportHeight === 'number';
						if (!hasViewport) return false;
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

async function installRestProbe(page: Page) {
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
		const torsoNames = ['spine', 'chest', 'upperChest', 'leftShoulder', 'rightShoulder'];
		const torsoBones = new Set(
			torsoNames.map((name) => humanoid.getRawBoneNode(name)).filter(Boolean)
		);
		type Part = {
			mesh: any;
			needed: number[];
			edges: [number, number][];
		};
		const parts: Part[] = [];
		vrm.scene.traverse((obj: any) => {
			if (!obj.isMesh || !obj.isSkinnedMesh) return;
			const name = `${obj.name} ${obj.parent?.name ?? ''}`;
			if (/hair/i.test(name)) return;
			const position = obj.geometry.getAttribute('position');
			const skinIndex = obj.geometry.getAttribute('skinIndex');
			const skinWeight = obj.geometry.getAttribute('skinWeight');
			if (!position || !skinIndex || !skinWeight) return;
			const bones = obj.skeleton.bones;
			const isTorso = new Uint8Array(position.count);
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
				if (torsoBones.has(bone)) isTorso[index] = 1;
			}
			const indexAttr = obj.geometry.getIndex?.();
			const triangleCount = indexAttr
				? Math.floor(indexAttr.count / 3)
				: Math.floor(position.count / 3);
			const needed = new Set<number>();
			const edgeSet = new Set<string>();
			const edges: [number, number][] = [];
			for (let triangle = 0; triangle < triangleCount; triangle += 1) {
				const base = triangle * 3;
				const a = indexAttr ? indexAttr.getX(base) : base;
				const b = indexAttr ? indexAttr.getX(base + 1) : base + 1;
				const c = indexAttr ? indexAttr.getX(base + 2) : base + 2;
				if (!isTorso[a] && !isTorso[b] && !isTorso[c]) continue;
				needed.add(a);
				needed.add(b);
				needed.add(c);
				for (const [from, to] of [
					[a, b],
					[b, c],
					[c, a]
				] as const) {
					const lo = Math.min(from, to);
					const hi = Math.max(from, to);
					const key = `${lo}:${hi}`;
					if (edgeSet.has(key)) continue;
					edgeSet.add(key);
					edges.push([from, to]);
				}
			}
			if (needed.size > 0) parts.push({ mesh: obj, needed: [...needed], edges });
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
		(window as any).__restProbe = {
			sample() {
				root.updateMatrixWorld(true);
				camera.updateMatrixWorld();
				const canvas = document.querySelector('canvas')!;
				const rect = canvas.getBoundingClientRect();
				const band = {
					top: rect.top + rect.height * 0.3,
					bottom: rect.top + rect.height * 0.55
				};
				let left = Infinity;
				let right = -Infinity;
				for (const part of parts) {
					const { mesh, needed, edges } = part;
					const position = mesh.geometry.getAttribute('position');
					const xs = new Map<number, number>();
					const ys = new Map<number, number>();
					for (const index of needed) {
						vertex.fromBufferAttribute(position, index);
						vertex.applyMatrix4(mesh.matrixWorld);
						vertex.project(camera);
						if (!Number.isFinite(vertex.x) || !Number.isFinite(vertex.y)) continue;
						const x = rect.left + ((vertex.x + 1) / 2) * rect.width;
						const y = rect.top + ((1 - vertex.y) / 2) * rect.height;
						xs.set(index, x);
						ys.set(index, y);
						if (y >= band.top && y <= band.bottom) {
							if (x < left) left = x;
							if (x > right) right = x;
						}
					}
					for (const [a, b] of edges) {
						const ax = xs.get(a);
						const ay = ys.get(a);
						const bx = xs.get(b);
						const by = ys.get(b);
						if (ax === undefined || ay === undefined || bx === undefined || by === undefined) continue;
						const range = edgeBandRange(ax, ay, bx, by, band.top, band.bottom);
						if (!range) continue;
						if (range[0] < left) left = range[0];
						if (range[1] > right) right = range[1];
					}
				}
				return {
					left,
					right,
					band,
					rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
				};
			}
		};
	});
}

type LiveSample = {
	modoraCard: Box;
	userCard: Box;
	modoraLabel: Box;
	userLabel: Box;
	modoraAnchor: string | null;
	userAnchor: string | null;
	impossible: string | null;
	modoraSuppressed: string | null;
	userSuppressed: string | null;
	entries: { suppressedClass: boolean; visibility: string; visible: boolean }[];
	visualTop: number;
	visualBottom: number;
	refCount: number;
	boneMotion: number[];
	stage: Box;
	stageTransform: string;
	stageScale: string;
	avatarFallback: string | null;
};

async function sampleLive(page: Page): Promise<LiveSample> {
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
		const entries = [...document.querySelectorAll<HTMLElement>('.full-avatar-entry')].map((entry) => ({
			suppressedClass: entry.classList.contains('full-avatar-entry--suppressed'),
			visibility: getComputedStyle(entry).visibility,
			visible:
				(entry as HTMLElement & { checkVisibility?: (options?: object) => boolean }).checkVisibility?.({
					checkOpacity: true,
					checkVisibilityCSS: true
				}) ?? false
		}));
		return {
			modoraCard,
			userCard,
			modoraLabel,
			userLabel,
			modoraAnchor: stack.getAttribute('data-modora-anchor'),
			userAnchor: stack.getAttribute('data-user-anchor'),
			impossible: stack.getAttribute('data-impossible'),
			modoraSuppressed: stack.getAttribute('data-modora-suppressed'),
			userSuppressed: stack.getAttribute('data-user-suppressed'),
			entries,
			visualTop: Math.min(modoraCard.y, userCard.y, modoraLabel.y, userLabel.y),
			visualBottom: Math.max(modoraCard.bottom, userCard.bottom),
			refCount: (((window as any).__refs ?? []) as unknown[]).length,
			boneMotion,
			stage: rect('.vrm-stage'),
			stageTransform: getComputedStyle(document.querySelector('.vrm-stage')!).transform,
			stageScale: (document.querySelector('.main-content') as HTMLElement).style.getPropertyValue(
				'--full-avatar-stage-scale'
			),
			avatarFallback: document.querySelector('.main-content')?.getAttribute('data-avatar-fallback') ?? null
		};
	});
}

async function assertCardsInFront(page: Page) {
	const hits = await page.evaluate(() => {
		const cards = [
			{ role: 'modora', element: document.querySelector('.full-avatar-entry--modora .speech-bubble') },
			{ role: 'user', element: document.querySelector('.full-avatar-entry--user .bubble') }
		];
		return cards.map(({ role, element }) => {
			if (!element) return { role, found: false, overCanvas: false };
			const box = element.getBoundingClientRect();
			const x = box.x + box.width / 2;
			const y = box.y + box.height / 2;
			const hit = document.elementFromPoint(x, y);
			const canvas = document.querySelector('canvas');
			const canvasBox = canvas?.getBoundingClientRect();
			const overCanvas =
				!!canvasBox &&
				x >= canvasBox.x &&
				x <= canvasBox.right &&
				y >= canvasBox.y &&
				y <= canvasBox.bottom;
			return {
				role,
				found: !!hit && (hit === element || element.contains(hit)),
				overCanvas,
				hitTag: hit?.tagName ?? null
			};
		});
	});
	for (const hit of hits) {
		expect(hit.found, `${hit.role} front hit (${hit.hitTag})`).toBe(true);
		expect(hit.overCanvas, `${hit.role} sample point over avatar canvas`).toBe(true);
	}
}

function assertFrozen(
	samples: LiveSample[],
	width: number,
	height: number,
	reference: AvatarReference,
	label: string
) {
	expect(samples.length, `${label} samples`).toBeGreaterThan(8);
	for (const key of ['modoraCard', 'userCard', 'modoraLabel', 'userLabel'] as const) {
		for (const field of ['x', 'y', 'width', 'height'] as const) {
			const values = samples.map((sample) => sample[key][field]);
			const spread = Math.max(...values) - Math.min(...values);
			expect(spread, `${label} ${key}.${field} spread ${spread}`).toBeLessThanOrEqual(0.5);
		}
	}
	expect(new Set(samples.map((sample) => sample.refCount)).size, `${label} ref count`).toBe(1);
	const boneRange = Math.max(
		...samples[0].boneMotion.map((_, index) => {
			const values = samples.map((sample) => sample.boneMotion[index]);
			return Math.max(...values) - Math.min(...values);
		})
	);
	expect(boneRange, `${label} idle animation motion`).toBeGreaterThan(0.001);

	const colsGap = (sample: LiveSample) => ({
		left: reference.bodyLeft - sample.modoraCard.right,
		right: sample.userCard.x - reference.bodyRight
	});
	for (const [index, sample] of samples.entries()) {
		const gaps = colsGap(sample);
		expect(gaps.left, `${label} frame ${index} modora gap`).toBeGreaterThanOrEqual(16 - 0.5);
		expect(gaps.left, `${label} frame ${index} modora gap`).toBeLessThanOrEqual(24 + 0.5);
		expect(gaps.right, `${label} frame ${index} user gap`).toBeGreaterThanOrEqual(16 - 0.5);
		expect(gaps.right, `${label} frame ${index} user gap`).toBeLessThanOrEqual(24 + 0.5);
		expect(Math.abs(gaps.left - gaps.right), `${label} frame ${index} symmetric gaps`).toBeLessThanOrEqual(2);
		expect(sample.modoraCard.right, `${label} frame ${index} ordered`).toBeLessThan(sample.userCard.x + 0.5);
		expect(sample.visualTop, `${label} frame ${index} chest top`).toBeGreaterThanOrEqual(height * 0.3 - 1);
		expect(sample.visualBottom, `${label} frame ${index} chest bottom`).toBeLessThanOrEqual(
			height * 0.55 + 1
		);
		for (const entry of sample.entries) {
			expect(entry.suppressedClass, `${label} frame ${index} no suppression class`).toBe(false);
			expect(entry.visibility, `${label} frame ${index} visibility`).toBe('visible');
			expect(entry.visible, `${label} frame ${index} visible`).toBe(true);
		}
		expect(sample.impossible, `${label} frame ${index} no impossible flag`).toBeNull();
		expect(sample.modoraSuppressed, `${label} frame ${index} no modora suppressed flag`).toBeNull();
		expect(sample.userSuppressed, `${label} frame ${index} no user suppressed flag`).toBeNull();
		expect(sample.stageTransform, `${label} frame ${index} stage transform`).toBe('none');
		expect(sample.stageScale, `${label} frame ${index} stage scale`).toBe('');
		expect(sample.avatarFallback, `${label} frame ${index} avatar fallback`).toBeNull();
		expect(sample.stage.width, `${label} frame ${index} stage width`).toBeCloseTo(width, 0);
		expect(sample.stage.height, `${label} frame ${index} stage height`).toBeCloseTo(height, 0);
	}
}

test(
	'Part6 static cards use the rest torso, symmetric gaps, chest band, identical positions across animation frames and render in front',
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
		await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
		await openApp(page, FULL_AVATAR);
		await installLiveStores(page);
		await setIdlePoolLive(page, ['idle_2']);
		await setOrder(page, 'user-latest');
		await waitForRestReference(page, { width: 1920, height: 1080 });
		await installRestProbe(page);

		let refCount = await page.evaluate(() => ((window as any).__refs as unknown[]).length);
		for (const [index, [width, height]] of (
			[
				[1920, 1080],
				[960, 1080],
				[960, 600]
			] as const
		).entries()) {
			if (index > 0) {
				await page.setViewportSize({ width, height });
				await waitForRestReference(page, { minCount: refCount + 1, width, height });
				refCount = await page.evaluate(() => ((window as any).__refs as unknown[]).length);
			}
			const label = `${width}x${height} idle`;
			const reference = await page.evaluate(
				() => ((window as any).__refs as AvatarReference[]).at(-1)!
			);
			expect(reference.bands, `${label} rest reference has no max-envelope bands`).toBeUndefined();
			expect(reference.faceLeft, `${label} rest reference has no face guard`).toBeUndefined();
			const probe = await page.evaluate(() => (window as any).__restProbe.sample());
			expect(Math.abs(reference.bodyLeft - probe.left), `${label} rest torso left`).toBeLessThanOrEqual(3);
			expect(Math.abs(reference.bodyRight - probe.right), `${label} rest torso right`).toBeLessThanOrEqual(3);
			expect(Math.abs(reference.bodyLeft + reference.bodyRight - width), `${label} rest diameter symmetry`).toBeLessThanOrEqual(3);

			const stageBefore = await rectOf(page.locator('.vrm-stage'));
			const samples: LiveSample[] = [];
			for (let frame = 0; frame < 20; frame += 1) {
				await page.waitForTimeout(50);
				samples.push(await sampleLive(page));
			}
			assertFrozen(samples, width, height, reference, label);
			const stageAfter = await rectOf(page.locator('.vrm-stage'));
			expect(stageAfter, `${label} avatar stage unchanged`).toEqual(stageBefore);
			await assertCardsInFront(page);
			expect(await page.locator('.full-avatar-entry').count(), `${label} entries`).toBe(2);
		}
	}
);

test('Part6 recomputes frozen layout on resize and display-mode re-entry with fresh geometry', async ({
	page
}) => {
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openApp(page, FULL_AVATAR);
	const initial: AvatarReference = {
		bodyLeft: 700,
		bodyRight: 1220,
		viewportWidth: 1920,
		viewportHeight: 1080
	};
	await setSummaryReference(page, initial);
	await addMessage(page, 'user', 'Resize probe');
	await addMessage(page, 'assistant', 'Resize reply');
	await expect(userBox(page)).toContainText('Resize probe');
	await expect(modoraBox(page).locator('.message')).toHaveText('Resize reply');
	await settledBoxes(page);
	let modora = await rectOf(modoraCard(page));
	let user = await rectOf(userCard(page));
	expect(await page.locator('.full-avatar-stack').getAttribute('data-modora-anchor')).toBe('body');
	expect(modora.right).toBeCloseTo(initial.bodyLeft - 20, 0);
	expect(user.x).toBeCloseTo(initial.bodyRight + 20, 0);
	const wideRight = modora.right;

	// Resize produces a fresh position from the new viewport geometry.
	await page.setViewportSize({ width: 960, height: 1080 });
	const resized: AvatarReference = {
		bodyLeft: 300,
		bodyRight: 660,
		viewportWidth: 960,
		viewportHeight: 1080
	};
	await setSummaryReference(page, resized);
	modora = await rectOf(modoraCard(page));
	user = await rectOf(userCard(page));
	expect(await page.locator('.full-avatar-stack').getAttribute('data-modora-anchor')).toBe('body');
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

	const reentered: AvatarReference = {
		bodyLeft: 250,
		bodyRight: 710,
		viewportWidth: 960,
		viewportHeight: 1080
	};
	await setSummaryReference(page, reentered);
	modora = await rectOf(modoraCard(page));
	user = await rectOf(userCard(page));
	expect(await page.locator('.full-avatar-stack').getAttribute('data-modora-anchor')).toBe('body');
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

	const restReference = async (bodyLeft: number, bodyRight: number): Promise<AvatarReference> =>
		page.evaluate(
			({ bodyLeft, bodyRight }) => ({
				bodyLeft,
				bodyRight,
				viewportWidth: window.innerWidth,
				viewportHeight: window.innerHeight,
				displayMode: 'sidebar:full:right'
			}),
			{ bodyLeft, bodyRight }
		);

	const first = await restReference(640, 1280);
	await setSummaryReference(page, first);
	let modora = await rectOf(modoraCard(page));
	let user = await rectOf(userCard(page));
	expect(modora.right).toBeCloseTo(640 - 20, 0);
	expect(user.x).toBeCloseTo(1280 + 20, 0);

	// Same viewport/model/display with different contours is animation-driven
	// churn and must be ignored while frozen.
	const churn = await restReference(560, 1360);
	await setSummaryReference(page, churn);
	modora = await rectOf(modoraCard(page));
	user = await rectOf(userCard(page));
	expect(modora.right).toBeCloseTo(640 - 20, 0);
	expect(user.x).toBeCloseTo(1280 + 20, 0);

	// A new message entering the stack is a recompute trigger and accepts the
	// fresh rest-pose geometry.
	await addMessage(page, 'user', 'New message trigger');
	await expect(userBox(page).last()).toContainText('New message trigger');
	await settledBoxes(page);
	const next = await restReference(700, 1200);
	await setSummaryReference(page, next);
	modora = await rectOf(modoraCard(page));
	user = await rectOf(userCard(page).last());
	expect(modora.right).toBeCloseTo(700 - 20, 0);
	expect(user.x).toBeCloseTo(1200 + 20, 0);
	expect(await page.locator('.full-avatar-stack').getAttribute('data-impossible')).toBeNull();
});

test('Part6 new message entering the stack rises with smooth FLIP while body gaps stay symmetric and the avatar stays untransformed', async ({
	page
}) => {
	test.setTimeout(120_000);
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openApp(page, FULL_AVATAR);
	const reference: AvatarReference = { bodyLeft: 760, bodyRight: 1160 };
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
		expect(frame.user!.x).toBeGreaterThanOrEqual(1160 + 16 - 0.5);
		expect(frame.user!.x).toBeLessThanOrEqual(1160 + 24 + 0.5);
		expect(frame.modora!.right).toBeLessThanOrEqual(760 - 16 + 0.5);
		expect(frame.modora!.right).toBeGreaterThanOrEqual(760 - 24 - 0.5);
		expect(Math.abs(frame.user!.x - (1160 + 20) - (760 - 20 - frame.modora!.right))).toBeLessThanOrEqual(2);
		expect(frame.stageTransform).toBe('none');
	}
	const finalModora = result.final.modora!;
	const finalUser = result.final.user!;
	const finalGap =
		finalModora.y < finalUser.y ? finalUser.y - finalModora.bottom : finalModora.y - finalUser.bottom;
	expect(finalGap).toBeGreaterThanOrEqual(25 - 0.5);
	expect(finalGap).toBeLessThanOrEqual(32 + 0.5);
});

test('Part6 keeps cards visible and in front even when a face region covers them, with no suppression', async ({
	page
}) => {
	test.setTimeout(120_000);
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.setViewportSize({ width: 960, height: 1080 });
	await openApp(page, FULL_AVATAR);
	const stack = page.locator('.full-avatar-stack');
	const stage = page.locator('.vrm-stage');
	const stageBefore = await rectOf(stage);
	const longUser = 'Another sample message needs a readable card over the avatar face zone.';
	const longModora = 'Sample reply stays readable over the avatar face zone too.';
	const overlappingFace: AvatarReference = {
		bodyLeft: 420,
		bodyRight: 540,
		faceLeft: 0,
		faceRight: 960,
		faceTop: 0,
		faceBottom: 1080,
		viewportWidth: 960,
		viewportHeight: 1080
	};
	await setSummaryReference(page, overlappingFace);
	await addMessage(page, 'user', longUser);
	await addMessage(page, 'assistant', longModora);
	await expect(userBox(page)).toContainText(longUser);
	await expect(modoraBox(page).locator('.message')).toHaveText(longModora);
	await settledBoxes(page);

	expect(await stack.getAttribute('data-impossible')).toBeNull();
	expect(await stack.getAttribute('data-modora-suppressed')).toBeNull();
	expect(await stack.getAttribute('data-user-suppressed')).toBeNull();
	expect(await stack.getAttribute('data-modora-anchor')).toBe('body');
	expect(await stack.getAttribute('data-user-anchor')).toBe('body');
	await expect(modoraBox(page)).toBeVisible();
	await expect(userBox(page)).toBeVisible();
	const modora = await rectOf(modoraCard(page));
	const user = await rectOf(userCard(page));
	expect(modora.right).toBeCloseTo(420 - 20, 1);
	expect(user.x).toBeCloseTo(540 + 20, 1);
	expect(Math.abs((420 - modora.right) - (user.x - 540))).toBeLessThanOrEqual(2);
	const visualTop = Math.min(modora.y, user.y, (await rectOf(modoraLabel(page))).y, (await rectOf(userLabel(page))).y);
	const visualBottom = Math.max(modora.bottom, user.bottom);
	expect(visualTop).toBeGreaterThanOrEqual(1080 * 0.3 - 1);
	expect(visualBottom).toBeLessThanOrEqual(1080 * 0.55 + 1);
	await assertCardsInFront(page);
	expect(
		await page.locator('.full-avatar-entry').evaluateAll((entries) =>
			entries.every((entry) => {
				const node = entry as HTMLElement & { checkVisibility?: (options?: object) => boolean };
				return (
					!entry.classList.contains('full-avatar-entry--suppressed') &&
					getComputedStyle(entry).visibility === 'visible' &&
					(node.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) ?? false)
				);
			})
		)
	).toBe(true);
	expect(await stage.evaluate((el) => getComputedStyle(el).transform)).toBe('none');
	expect(await rectOf(stage)).toEqual(stageBefore);

	// A rest torso wider than the window pins both readable cards to the
	// minimum gutter, overlapping the avatar but still visible and in front.
	await clearMessages(page);
	const wideBody: AvatarReference = { bodyLeft: 0, bodyRight: 960, viewportWidth: 960, viewportHeight: 1080 };
	await setSummaryReference(page, wideBody);
	await addMessage(page, 'assistant', longModora);
	await addMessage(page, 'user', longUser);
	await expect(userBox(page)).toContainText(longUser);
	await expect(modoraBox(page).locator('.message')).toHaveText(longModora);
	await settledBoxes(page);
	expect(await stack.getAttribute('data-modora-anchor')).toBe('gutter');
	expect(await stack.getAttribute('data-user-anchor')).toBe('gutter');
	await expect(modoraBox(page)).toBeVisible();
	await expect(userBox(page)).toBeVisible();
	expect((await rectOf(modoraCard(page))).x).toBeCloseTo(24, 0);
	expect((await rectOf(userCard(page))).right).toBeCloseTo(960 - 24, 0);
	await assertCardsInFront(page);
});
