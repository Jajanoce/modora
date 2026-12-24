import { mkdirSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { openApp, waitForHydration } from './helpers';

const captureDir = 'test-results/v34-t2/captures';
const routes = [
	'persona',
	'display',
	'animations',
	'llm',
	'tts',
	'stt',
	'mcp',
	'memory',
	'data',
	'mods',
	'developer'
] as const;

const themes = {
	day: { scheme: 'light', dark: false, canvas: 'rgb(243, 242, 238)' },
	night: { scheme: 'dark', dark: true, canvas: 'rgb(26, 26, 24)' }
} as const;

const frameMax = (route: string) => (route === 'memory' || route === 'data' ? 1200 : 1040);

async function layout(page: Page) {
	return page.evaluate(() => {
		const content = document.querySelector<HTMLElement>('.settings-content')!;
		const frame = content.firstElementChild as HTMLElement;
		let scroller: HTMLElement | null = null;
		for (let el: HTMLElement | null = frame; el && el !== document.body; el = el.parentElement) {
			const style = getComputedStyle(el);
			if (/(auto|scroll)/.test(style.overflowY)) {
				scroller = el;
				break;
			}
		}
		const frameStyle = getComputedStyle(frame);
		const frameRect = frame.getBoundingClientRect();
		const scrollerRect = scroller?.getBoundingClientRect();
		return {
			innerWidth: window.innerWidth,
			dark: document.documentElement.classList.contains('dark'),
			layoutBg: getComputedStyle(document.querySelector('.settings-layout')!).backgroundColor,
			scrollerTag: scroller?.tagName ?? null,
			scrollerClass: scroller?.className ?? null,
			scrollerOverflowY: scroller ? getComputedStyle(scroller).overflowY : null,
			scrollerLeft: scrollerRect?.left ?? null,
			scrollerRight: scrollerRect?.right ?? null,
			scrollerClientWidth: scroller?.clientWidth ?? null,
			scrollerGutter: scroller ? scroller.offsetWidth - scroller.clientWidth : 0,
			frameLeft: frameRect.left,
			frameRight: frameRect.right,
			frameWidth: frameRect.width,
			frameMaxWidth: frameStyle.maxWidth,
			framePadding: frameStyle.padding,
			frameOverflowY: frameStyle.overflowY,
			frameGutter: frame.offsetWidth - frame.clientWidth
		};
	});
}

async function scrollCheck(page: Page) {
	return page.evaluate(() => {
		const content = document.querySelector<HTMLElement>('.settings-content')!;
		const frame = content.firstElementChild as HTMLElement;
		let scroller: HTMLElement | null = null;
		for (let el: HTMLElement | null = frame; el && el !== document.body; el = el.parentElement) {
			const style = getComputedStyle(el);
			if (/(auto|scroll)/.test(style.overflowY)) {
				scroller = el;
				break;
			}
		}
		if (!scroller) return null;
		const rect = scroller.getBoundingClientRect();
		const max = scroller.scrollHeight - scroller.clientHeight;
		scroller.scrollTop = 0;
		scroller.scrollTop = Math.min(120, max);
		const position = scroller.scrollTop;
		scroller.scrollTop = 0;
		return {
			max,
			position,
			right: rect.right,
			innerWidth: window.innerWidth,
			gutter: scroller.offsetWidth - scroller.clientWidth
		};
	});
}

const capture = async (page: Page, name: string) => {
	mkdirSync(captureDir, { recursive: true });
	await page.mouse.move(0, 0);
	await page.evaluate(() => document.fonts.ready.then(() => undefined));
	await page.screenshot({ path: `${captureDir}/${name}.png`, animations: 'disabled' });
};

const resize = async (page: Page, width: number, height: number) => {
	await page.setViewportSize({ width, height });
	await page.waitForFunction(
		({ width, height }) => {
			const app = document.querySelector('.app');
			if (!app) return false;
			const box = app.getBoundingClientRect();
			return window.innerWidth === width && Math.round(box.width) === width && Math.round(box.height) === height;
		},
		{ width, height }
	);
	await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
};

for (const [name, theme] of Object.entries(themes)) {
	test(`V34-T2 S8 S10 every Settings menu scrollbar sits at the window edge (${name})`, async ({ page }) => {
		test.setTimeout(120_000);
		await page.route('**/api/mcp/tools', (route) => route.fulfill({ json: { tools: [], errors: [] } }));
		await page.emulateMedia({ colorScheme: theme.scheme, reducedMotion: 'reduce' });
		await openApp(page);

		for (const route of routes) {
			await page.goto(`/app/settings/${route}`);
			await waitForHydration(page);
			await expect(page.locator('.settings-content > *')).toHaveCount(1);

			for (const width of [1440, 1024]) {
				await resize(page, width, 900);
				const state = await layout(page);
				const label = `${route} at ${width}px`;
				expect(state.scrollerOverflowY, `${label} scroller overflow`).toMatch(/^(auto|scroll)$/);
				expect(state.scrollerRight, `${label} scroller right edge`).toBeCloseTo(state.innerWidth, 0);
				expect(state.frameOverflowY, `${label} frame overflow`).not.toMatch(/^(auto|scroll)$/);
				expect(state.frameGutter, `${label} frame scrollbar`).toBe(0);
				expect(state.frameMaxWidth, `${label} max-width`).toBe(`${frameMax(route)}px`);
				expect(state.framePadding, `${label} padding`).toBe('30px 36px 56px');
				const maxWidth = frameMax(route);
				const clientWidth = state.scrollerClientWidth!;
				expect(state.frameWidth, `${label} frame width`).toBeCloseTo(Math.min(maxWidth, clientWidth), 0);
				expect(state.scrollerGutter, `${label} gutter`).toBeGreaterThanOrEqual(0);
				expect(state.frameRight, `${label} frame right`).toBeLessThanOrEqual(
					state.scrollerRight! - state.scrollerGutter + 1
				);
				const frameCenter = (state.frameLeft + state.frameRight) / 2;
				const clientCenter = state.scrollerLeft! + clientWidth / 2;
				expect(Math.abs(frameCenter - clientCenter), `${label} centered`).toBeLessThan(1);
				expect(state.dark, `${label} theme`).toBe(theme.dark);
				expect(state.layoutBg, `${label} canvas`).toBe(theme.canvas);

				// A short viewport guarantees content overflow on every menu, including empty ones.
				await resize(page, width, 150);
				const scroll = await scrollCheck(page);
				expect(scroll, `${label} scroller exists`).not.toBeNull();
				expect(scroll!.max, `${label} scrollable`).toBeGreaterThan(0);
				expect(scroll!.position, `${label} scroll position`).toBeGreaterThan(0);
				expect(scroll!.right, `${label} short scroller right edge`).toBeCloseTo(scroll!.innerWidth, 0);
				expect(scroll!.gutter, `${label} short scrollbar gutter`).toBeGreaterThanOrEqual(0);
			}

			await resize(page, 1440, 900);
			await capture(page, `v34-t2-${name}-${route}`);
			if (route === 'display') {
				await resize(page, 1024, 768);
				await capture(page, `v34-t2-${name}-display-1024`);
			}
		}
	});
}
