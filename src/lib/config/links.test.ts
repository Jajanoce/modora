import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('../../../', import.meta.url)).replace(/\/$/, '');
const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
const brandKeys = ['nav_home', 'home_meta_title', 'hero_lede', 'letter_lede', 'letter_body', 'mark_note', 'mark_label', 'sc_label', 'footer_copyright'];

test('links use Modora production subdomains and fall back to path links elsewhere', async (t) => {
	const globals = globalThis as unknown as Record<string, unknown>;
	const server = await createServer({
		root, configFile: false, server: { middlewareMode: true }, appType: 'custom',
		resolve: { alias: [
			{ find: '$app/state', replacement: '\0modora-links:$app/state' },
			{ find: '$lib', replacement: `${root}/src/lib` }
		] },
		optimizeDeps: { noDiscovery: true, entries: [] },
		plugins: [{
			name: 'modora-links-app-state',
			resolveId(id) { if (id === '\0modora-links:$app/state') return id; },
			load(id) {
				if (id === '\0modora-links:$app/state') {
					return 'export const page = { get url() { return globalThis.__modoraLinksPage?.url; } };';
				}
			}
		}]
	});
	try {
		const { sectionUrl, mainUrl, localPath } = await server.ssrLoadModule('/src/lib/config/links.ts');
		const at = (href: string) => { globals.__modoraLinksPage = { url: new URL(href) }; };

		await t.test('production hosts use modora.dev subdomains', () => {
			at('https://modora.dev/');
			assert.equal(sectionUrl('docs', '/guides/voice'), 'https://docs.modora.dev/guides/voice');
			assert.equal(sectionUrl('app'), 'https://app.modora.dev');
			assert.equal(mainUrl('/download'), 'https://modora.dev/download');
			at('https://app.modora.dev/settings');
			assert.equal(mainUrl('/terms'), 'https://modora.dev/terms');
			assert.equal(sectionUrl('docs', 'guides'), 'https://docs.modora.dev/guides');
			assert.equal(localPath('app', '/settings'), '/settings');
			assert.equal(localPath('docs', '/guides'), '/docs/guides');
		});

		await t.test('local dev, previews, and former hosts stay path-based', () => {
			for (const host of ['http://localhost:5173/', 'https://modora-git-branch.vercel.app/', 'https://docs.utsuwa.ai/', 'https://app.utsuwa.ai/settings']) {
				at(host);
				assert.equal(sectionUrl('docs', '/guides'), '/docs/guides', host);
				assert.equal(sectionUrl('app'), '/app', host);
				assert.equal(mainUrl('/download'), '/download', host);
				assert.equal(mainUrl('/terms'), '/terms', host);
				assert.equal(localPath('docs', '/guides'), '/docs/guides', host);
			}
		});

		await t.test('prerender defaults to production links', () => {
			delete globals.__modoraLinksPage;
			assert.equal(sectionUrl('docs', '/overview'), 'https://docs.modora.dev/overview');
			assert.equal(mainUrl(), 'https://modora.dev');
			at('https://sveltekit-prerender/');
			assert.equal(mainUrl('/terms'), 'https://modora.dev/terms');
		});
	} finally {
		await server.close();
		delete globals.__modoraLinksPage;
	}
});

test('brand copy, legal pages, markup, and config use Modora neutrally', () => {
	for (const locale of ['en', 'ja']) {
		const messages = JSON.parse(read(`messages/${locale}.json`)) as Record<string, string>;
		for (const key of brandKeys) {
			assert.equal(typeof messages[key], 'string', `${locale}.${key}`);
			assert.match(messages[key], /Modora/, `${locale}.${key}`);
			assert.doesNotMatch(messages[key], /Utsuwa|Juice Boxx|器/, `${locale}.${key}`);
		}
		assert.match(messages.footer_copyright, /AGPL-3\.0/);
		assert.equal(Object.hasOwn(messages, 'nav_blog'), false, `${locale}.nav_blog`);
		assert.equal(messages.letter_link, locale === 'en' ? 'Learn more' : '詳しく見る');
	}
	const terms = read('src/routes/(legal)/terms/+page.svelte');
	const privacy = read('src/routes/(legal)/privacy/+page.svelte');
	for (const [name, page] of [['terms', terms], ['privacy', privacy]]) {
		assert.doesNotMatch(page, /Utsuwa|JuiceBoxxGames|Juice Boxx|utsuwa\.ai/, name);
		assert.doesNotMatch(page, /Ohio|limited liability company/i, name);
		assert.match(page, /Modora/, name);
		assert.match(page, /modora\.dev/, name);
		assert.match(page, /\$\{GITHUB_REPO\}\/issues/, name);
	}
	assert.equal((terms.match(/GNU AGPL-3\.0-or-later/g) ?? []).length, 2);
	assert.equal((terms.match(/\$\{GITHUB_REPO\}\/blob\/main\/LICENSE/g) ?? []).length, 2);
	assert.match(terms, /id="what-modora-is"/);
	assert.doesNotMatch(terms, /what-utsuwa-is/);
	assert.match(terms, /original\s+owners/);
	const info = read('src/lib/components/ui/InfoModal.svelte');
	assert.match(info, /About Modora/);
	assert.match(info, /href=\{mainUrl\('\/terms'\)\}/);
	assert.doesNotMatch(info, /Utsuwa|JuiceBoxxGames|github\.com\//);
	const letter = read('src/lib/components/marketing/SiteLetter.svelte');
	assert.doesNotMatch(letter, /Utsuwa|JuiceBoxx|vessel/i);
	assert.doesNotMatch(letter, /器/);
	assert.match(letter, /tone === 'sky' \? '\/brand-assets\/seal-dark\.svg' : '\/brand-assets\/seal-light\.svg'/);
	assert.match(letter, /import \{ sectionUrl \} from '\$lib\/config\/links';/);
	assert.match(letter, /href = sectionUrl\('docs', '\/overview\/introduction'\)/);
	assert.doesNotMatch(letter, /\/blog/);
	for (const path of [
		'src/lib/components/marketing/SiteNav.svelte',
		'src/lib/components/marketing/SiteFooter.svelte',
		'src/lib/components/docs/DocsHeader.svelte'
	]) {
		assert.doesNotMatch(read(path), /nav_blog|\/blog/, path);
	}
	const site = read('src/lib/config/site.ts');
	assert.match(site, /SITE_URL = 'https:\/\/modora\.dev'/);
	assert.match(site, /DOCS_URL = 'https:\/\/docs\.modora\.dev'/);
	assert.match(site, /UPSTREAM_REPO = 'https:\/\/github\.com\/JuiceBoxxGames\/utsuwa'/);
	assert.match(site, /GITHUB_REPO = 'https:\/\/github\.com\/Jajanoce\/modora'/);
	assert.match(site, /GITHUB_RELEASES = `\$\{GITHUB_REPO\}\/releases`/);
	assert.doesNotMatch(site, /GITHUB_REPO = UPSTREAM_REPO/);
	assert.doesNotMatch(site, /GITHUB_RELEASES = `\$\{UPSTREAM_REPO\}\/releases`/);
	assert.match(
		site,
		/\/\/ The Modora repository exists at GITHUB_REPO, private for now\. UPSTREAM_REPO is kept for AGPL source\/attribution\./
	);
	assert.doesNotMatch(site, /Modora has no public repository yet|Repoint to the Modora repo once published/);
	const pkgSource = read('package.json');
	const pkg = JSON.parse(pkgSource) as {
		repository?: { type?: string; url?: string };
		bugs?: { url?: string };
		homepage?: string;
	};
	assert.deepEqual(pkg.repository, { type: 'git', url: 'git+https://github.com/Jajanoce/modora.git' });
	assert.deepEqual(pkg.bugs, { url: 'https://github.com/Jajanoce/modora/issues' });
	assert.equal(pkg.homepage, 'https://github.com/Jajanoce/modora#readme');
	assert.match(
		pkgSource,
		/"author": "Modora contributors",\n\t"repository": \{\n\t\t"type": "git",\n\t\t"url": "git\+https:\/\/github\.com\/Jajanoce\/modora\.git"\n\t\},\n\t"bugs": \{\n\t\t"url": "https:\/\/github\.com\/Jajanoce\/modora\/issues"\n\t\},\n\t"homepage": "https:\/\/github\.com\/Jajanoce\/modora#readme",\n/
	);
	const download = read('src/routes/download/+page.ts');
	assert.doesNotMatch(download, /JuiceBoxxGames/);
	assert.match(download, /prerender = true/);
	assert.match(
		download,
		/\/\/ The Modora repository exists, but no desktop releases are published yet; don't query the releases API\./
	);
	assert.doesNotMatch(download, /Modora has no public release repository yet/);
	for (const path of [
		'src/lib/config/links.ts', 'src/lib/config/host-routing.ts', 'src/hooks.ts', 'vercel.json', 'static/robots.txt'
	]) {
		const source = read(path);
		assert.doesNotMatch(source, /utsuwa\.ai|Utsuwa|JuiceBoxxGames/i, path);
		assert.match(source, /modora\.dev/, path);
	}
});

test('download page load returns empty assets without fetching upstream releases', async () => {
	const { load, prerender } = await import('../../routes/download/+page.ts');
	assert.equal(prerender, true);
	let fetched = false;
	const result = await load({
		fetch: async () => {
			fetched = true;
			throw new Error('unexpected upstream fetch');
		}
	} as never);
	assert.deepEqual(result, { assets: {} });
	assert.equal(fetched, false);
});
