import { test, expect, type Page } from '@playwright/test';
import { waitForHydration } from './helpers';

type FakeIdbMode = 'reject' | 'hang';

async function installFakeIndexedDb(page: Page, mode: FakeIdbMode) {
	await page.addInitScript((fakeMode: FakeIdbMode) => {
		const calls = { open: 0, deleteDatabase: 0 };
		(globalThis as unknown as { __storageProbe?: typeof calls }).__storageProbe = calls;
		const fakeIndexedDb = {
			open(_name: string, _version?: number) {
				calls.open++;
				const request = {
					result: null,
					error: null,
					readyState: 'pending',
					onerror: null,
					onsuccess: null,
					onblocked: null,
					onupgradeneeded: null,
					addEventListener() {},
					removeEventListener() {}
				} as Record<string, unknown> & {
					onerror?: ((event: unknown) => void) | null;
				};
				if (fakeMode === 'reject') {
					setTimeout(() => {
						const error = new DOMException('The database could not be opened', 'InvalidStateError');
						request.error = error;
						request.readyState = 'done';
						request.onerror?.({
							target: request,
							preventDefault() {},
							stopPropagation() {}
						});
					}, 10);
				}
				return request;
			},
			deleteDatabase() {
				calls.deleteDatabase++;
				return {};
			},
			async databases() {
				return [];
			}
		};
		Object.defineProperty(globalThis, 'indexedDB', {
			configurable: true,
			value: fakeIndexedDb
		});
	}, mode);
}

const probe = (page: Page) =>
	page.evaluate(() => (globalThis as unknown as { __storageProbe: { open: number; deleteDatabase: number } }).__storageProbe);

for (const mode of ['reject', 'hang'] as const) {
	test(`memory views show a visible error when the database open ${mode}s and never delete it`, async ({
		page
	}) => {
		test.setTimeout(90_000);
		await installFakeIndexedDb(page, mode);
		await page.goto('/app/settings/memory?view=sessions');
		const sessionsError = page.locator('.sessions-view [role="alert"].error');
		await expect(sessionsError).toContainText('Could not load memories from this device.', {
			timeout: 15_000
		});
		await expect(sessionsError.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
		await expect(page.locator('.sessions-view').getByText('Loading memories...')).toHaveCount(0);
		await expect(page.locator('.storage-notice')).toBeVisible();
		await expect(page.locator('.storage-notice')).toContainText('was not changed');
		expect((await probe(page)).deleteDatabase).toBe(0);

		await page.goto('/app/settings/memory?view=facts');
		await expect(page.locator('.facts-view [role="alert"].error')).toContainText(
			'Could not load memories from this device.',
			{ timeout: 15_000 }
		);
		await expect(page.locator('.facts-view .section-meta')).toContainText(/count unavailable/i);
		await expect(page.getByRole('tab', { name: 'Facts', exact: true }).locator('.count')).toHaveText('!');
		await expect(page.locator('.storage-notice')).toBeVisible();
		expect((await probe(page)).deleteDatabase).toBe(0);

		await page.goto('/app/settings/memory?view=graph');
		await expect(page.locator('.graph-message[role="alert"]')).toContainText(
			'Could not load the memory graph.',
			{ timeout: 15_000 }
		);
		await expect(page.locator('.graph-message[role="alert"]')).toContainText(
			'Your saved memories are still available in Facts.'
		);
		expect((await probe(page)).deleteDatabase).toBe(0);
		expect((await probe(page)).open).toBeGreaterThan(0);
	});
}

test('a failed memory save surfaces the visible notice and leaves saved memories intact', async ({
	page
}) => {
	await page.goto('/app/settings/memory?view=facts');
	await waitForHydration(page);
	const textbox = page.getByRole('textbox', { name: 'Memory', exact: true });
	await textbox.fill('Existing memory');
	await page.getByRole('button', { name: 'Add memory', exact: true }).click();
	await expect(page.getByRole('status')).toHaveText('Memory saved.');

	await page.evaluate(async () => {
		const path = '/src/lib/db/index.ts';
		const { db } = await import(/* @vite-ignore */ path);
		const facts = db.facts as unknown as { add: () => Promise<number> };
		facts.add = () => Promise.reject(new Error('write failed'));
	});

	await textbox.fill('Will not save');
	await page.getByRole('button', { name: 'Add memory', exact: true }).click();
	await expect(page.locator('.facts-view [role="alert"].error-text')).toContainText(
		'Could not save that memory.'
	);
	await expect(page.locator('.storage-notice')).toBeVisible();
	await expect(page.locator('.storage-notice')).toContainText('Could not save');
	const saved = await page.evaluate(async () => {
		const path = '/src/lib/services/storage/memory.ts';
		const { getFacts } = await import(/* @vite-ignore */ path);
		return (await getFacts()).map((fact: { content: string }) => fact.content);
	});
	expect(saved).toEqual(['Existing memory']);
});
