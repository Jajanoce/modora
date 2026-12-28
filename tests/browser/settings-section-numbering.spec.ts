import { test, expect, type Page } from '@playwright/test';
import { waitForHydration } from './helpers';

type NumberedSection = { title: string; number: string };

function sequential(titles: string[]): NumberedSection[] {
	return titles.map((title, index) => ({
		title,
		number: String(index + 1).padStart(2, '0')
	}));
}

// CSS counter() values are laid out, not exposed by getComputedStyle (which keeps the
// unresolved `counter(settings-card, ...)` expression). The CDP DOMSnapshot layout
// tree carries the resolved text painted for each ::before pseudo-element, so this
// reads the rendered section numbers without screenshots or changing the markup.
async function renderedSectionNumbers(page: Page): Promise<NumberedSection[]> {
	const cdp = await page.context().newCDPSession(page);
	try {
		await cdp.send('DOM.enable');
		const snapshot = await cdp.send('DOMSnapshot.captureSnapshot', {
			computedStyles: [],
			includePaintOrder: false,
			includeDOMRects: false
		});
		const document = snapshot.documents[0];
		if (!document) return [];
		const { strings } = snapshot;
		const nodes = document.nodes;
		const nodeNames = nodes.nodeName ?? [];
		const nodeValues = nodes.nodeValue ?? [];
		const parentIndexes = nodes.parentIndex ?? [];
		const children = new Map<number, number[]>();
		let root = 0;
		for (let index = 0; index < nodeNames.length; index++) {
			const parent = parentIndexes[index] ?? -1;
			if (parent < 0) {
				root = index;
				continue;
			}
			const siblings = children.get(parent) ?? [];
			siblings.push(index);
			children.set(parent, siblings);
		}
		const layoutText = new Map<number, string>();
		for (let index = 0; index < document.layout.nodeIndex.length; index++) {
			const textIndex = document.layout.text?.[index];
			if (textIndex === undefined) continue;
			const nodeIndex = document.layout.nodeIndex[index] ?? -1;
			const text = strings[textIndex] ?? '';
			layoutText.set(nodeIndex, (layoutText.get(nodeIndex) ?? '') + text);
		}
		const nodeName = (index: number) => strings[nodeNames[index] ?? 0] ?? '';
		const nodeValue = (index: number) => strings[nodeValues[index] ?? 0] ?? '';
		const textOf = (index: number) => {
			let text = '';
			const collect = (node: number) => {
				if (nodeName(node) === '#text') text += nodeValue(node);
				for (const child of children.get(node) ?? []) collect(child);
			};
			for (const child of children.get(index) ?? []) collect(child);
			return text.trim();
		};
		const sections: NumberedSection[] = [];
		const visit = (node: number) => {
			if (nodeName(node) === 'H3') {
				const before = (children.get(node) ?? []).find((child) => nodeName(child) === '::before');
				const number = before === undefined ? undefined : layoutText.get(before);
				if (number) sections.push({ title: textOf(node), number });
			}
			for (const child of children.get(node) ?? []) visit(child);
		};
		visit(root);
		return sections;
	} finally {
		await cdp.detach();
	}
}

test('Character profile numbers every section in one sequence across its columns and tabs', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.goto('/app/settings/persona');
	await waitForHydration(page);
	const profile = ['Identity', 'Appearance', 'Personality', 'System prompt', 'Experience'];
	await expect.poll(() => renderedSectionNumbers(page)).toEqual(sequential(profile));

	await page.getByRole('tab', { name: 'State & activity' }).click();
	await expect(page.getByRole('heading', { name: 'Companion state', exact: true })).toBeVisible();
	const state = await renderedSectionNumbers(page);
	expect(state[0]).toEqual({ title: 'Companion state', number: '01' });
	expect(state.map((section) => section.number)).toEqual(
		state.map((_, index) => String(index + 1).padStart(2, '0'))
	);

	await page.getByRole('tab', { name: 'Profile', exact: true }).click();
	await expect.poll(() => renderedSectionNumbers(page)).toEqual(sequential(profile));
});

test('Display numbers its sections in sequence across its multi-column layout', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.goto('/app/settings/display');
	await waitForHydration(page);
	await expect.poll(() => renderedSectionNumbers(page)).toEqual(
		sequential(['Appearance', 'Chat display', 'Typing indicator', 'Behavior', 'Overlay'])
	);
	await page
		.getByRole('group', { name: 'Chat display mode' })
		.getByRole('button', { name: 'Immersive', exact: true })
		.click();
	await expect.poll(() => renderedSectionNumbers(page)).toEqual(
		sequential(['Appearance', 'Chat display', 'Typing indicator', 'Behavior', 'Floating bar', 'Overlay'])
	);
});

test('Animations numbers its three sections in sequence across columns', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.goto('/app/settings/animations');
	await waitForHydration(page);
	await expect.poll(() => renderedSectionNumbers(page)).toEqual(
		sequential(['Base behavior', 'Your animations', 'Built-in emotes'])
	);
});

test('Memory tabs restart their section numbering at 01 per tab panel', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.goto('/app/settings/memory?view=facts');
	await waitForHydration(page);
	await expect.poll(() => renderedSectionNumbers(page)).toEqual(
		sequential(['Remembered facts', 'Add a memory'])
	);

	await page.getByRole('tab', { name: 'Sessions', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Current session', exact: true })).toBeVisible();
	expect(await renderedSectionNumbers(page)).toEqual([{ title: 'Current session', number: '01' }]);

	await page.getByRole('tab', { name: 'Saved', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Saved sessions', exact: true })).toBeVisible();
	expect(await renderedSectionNumbers(page)).toEqual([{ title: 'Saved sessions', number: '01' }]);

	await page.getByRole('tab', { name: 'Settings', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Memory storage', exact: true })).toBeVisible();
	expect(await renderedSectionNumbers(page)).toEqual([{ title: 'Memory storage', number: '01' }]);

	await page.getByRole('tab', { name: 'Facts', exact: true }).click();
	await expect.poll(() => renderedSectionNumbers(page)).toEqual(
		sequential(['Remembered facts', 'Add a memory'])
	);
});
