import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('../../../', import.meta.url)).replace(/\/$/, '');

test('sitemap lists static and docs pages without any blog entry', async () => {
	const server = await createServer({
		root,
		configFile: false,
		server: { middlewareMode: true },
		appType: 'custom',
		resolve: { alias: [{ find: '$lib', replacement: `${root}/src/lib` }] },
		optimizeDeps: { noDiscovery: true, entries: [] },
		plugins: [
			{
				name: 'modora-sitemap-md-stub',
				enforce: 'pre',
				load(id) {
					if (id.endsWith('.md')) return 'export default {};';
				}
			}
		]
	});
	try {
		const { GET, prerender } = await server.ssrLoadModule('/src/routes/sitemap.xml/+server.ts');
		assert.equal(prerender, true);
		const response = await GET({});
		assert.equal(response.status, 200);
		assert.match(response.headers.get('content-type') ?? '', /application\/xml/);
		const xml = await response.text();
		assert.doesNotMatch(xml, /\/blog/);
		assert.match(xml, /<loc>https:\/\/modora\.dev\/docs\/overview\/introduction<\/loc>/);
		assert.match(xml, /<loc>https:\/\/modora\.dev\/terms<\/loc>/);
	} finally {
		await server.close();
	}
});
