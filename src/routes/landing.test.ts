import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '');
const read = (path: string) => readFileSync(`${root}/${path}`, 'utf8');

test('landing load returns no blog posts', async () => {
	const server = await createServer({
		root,
		configFile: false,
		server: { middlewareMode: true },
		appType: 'custom',
		resolve: { alias: [{ find: '$lib', replacement: `${root}/src/lib` }] },
		optimizeDeps: { noDiscovery: true, entries: [] },
		plugins: [
			{
				name: 'modora-landing-md-stub',
				enforce: 'pre',
				load(id) {
					if (/\.md\?metadata$/.test(id)) {
						return 'export const metadata = { title: "x", description: "y", date: "2026-01-01", image: "/x.jpg" };';
					}
					if (id.endsWith('.md')) return 'export default {};';
				}
			}
		]
	});
	try {
		const { load, prerender } = await server.ssrLoadModule('/src/routes/+page.ts');
		assert.equal(prerender, true);
		const result = await load({});
		assert.deepEqual(result, {});
	} finally {
		await server.close();
	}
});

test('landing page no longer imports or renders HomeStories', () => {
	const page = read('src/routes/+page.svelte');
	assert.doesNotMatch(page, /HomeStories/);
	assert.doesNotMatch(page, /data\.posts/);
});

test('HomeStories component file is removed', () => {
	assert.equal(existsSync(`${root}/src/lib/components/marketing/HomeStories.svelte`), false);
});
