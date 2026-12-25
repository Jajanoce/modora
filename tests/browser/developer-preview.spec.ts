import { expect, test, type Page } from '@playwright/test';
import { openApp } from './helpers';

type WebGLProbe = {
	created: number;
	lost: number;
	attachedCreated: number;
	attachedLost: number;
	detachedCreated: number;
	detachedLost: number;
};

async function installWebGLProbe(page: Page) {
	await page.addInitScript(() => {
		const probe = {
			created: 0,
			lost: 0,
			attachedCreated: 0,
			attachedLost: 0,
			detachedCreated: 0,
			detachedLost: 0
		};
		(globalThis as { __webglProbe?: typeof probe }).__webglProbe = probe;
		const seen = new WeakSet<object>();
		const originalGetContext = HTMLCanvasElement.prototype.getContext;
		HTMLCanvasElement.prototype.getContext = function (
			this: HTMLCanvasElement,
			type: string,
			...args: unknown[]
		) {
			const context = originalGetContext.apply(this, [type, ...args] as Parameters<
				typeof originalGetContext
			>);
			if (
				context &&
				(type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') &&
				!seen.has(context as object)
			) {
				seen.add(context as object);
				const attached = this.isConnected;
				probe.created += 1;
				if (attached) probe.attachedCreated += 1;
				else probe.detachedCreated += 1;
				this.addEventListener(
					'webglcontextlost',
					() => {
						probe.lost += 1;
						if (attached) probe.attachedLost += 1;
						else probe.detachedLost += 1;
					},
					{ once: true }
				);
			}
			return context;
		} as typeof HTMLCanvasElement.prototype.getContext;
	});
}

const readProbe = (page: Page) =>
	page.evaluate(() => ({ ...((globalThis as { __webglProbe?: WebGLProbe }).__webglProbe!) }));

async function openDeveloperFromApp(page: Page) {
	await openApp(page);
	await expect
		.poll(async () => {
			const probe = await readProbe(page);
			return probe.attachedCreated - probe.attachedLost;
		})
		.toBe(1);
	await page.getByRole('button', { name: 'Controls', exact: true }).click();
	await page.getByRole('button', { name: 'Settings', exact: true }).click();
	await page.getByRole('link', { name: 'Developer', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Developer Tools', exact: true })).toBeVisible();
	await expect(page.locator('.viewport canvas').first()).toBeVisible();
}

test('leaving the main screen for Developer releases every previous WebGL context', async ({
	page
}) => {
	await installWebGLProbe(page);
	await openDeveloperFromApp(page);
	await expect
		.poll(async () => {
			const probe = await readProbe(page);
			return {
				live: probe.created - probe.lost,
				detachedCreated: probe.detachedCreated,
				detachedLost: probe.detachedLost
			};
		})
		.toEqual({ live: 1, detachedCreated: 1, detachedLost: 1 });
});

test('Developer keeps its rounded frame without clipping the canvas ancestor', async ({ page }) => {
	await openApp(page);
	await page.getByRole('button', { name: 'Controls', exact: true }).click();
	await page.getByRole('button', { name: 'Settings', exact: true }).click();
	await page.getByRole('link', { name: 'Developer', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Developer Tools', exact: true })).toBeVisible();
	const frame = await page.locator('.viewport').evaluate((el) => {
		const style = getComputedStyle(el);
		return {
			overflow: style.overflow,
			borderRadius: style.borderRadius,
			boxShadow: style.boxShadow
		};
	});
	expect(frame.borderRadius).not.toBe('0px');
	expect(frame.boxShadow).not.toBe('none');
	expect(frame.overflow).toBe('visible');
});
