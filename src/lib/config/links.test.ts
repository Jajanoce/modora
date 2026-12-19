import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
const brandKeys = ['nav_home', 'home_meta_title', 'hero_lede', 'letter_lede', 'letter_body', 'mark_note', 'mark_label', 'sc_label', 'footer_copyright'];

test('localPath builds path-based app links', async () => {
	const { localPath } = await import('./links.ts');
	assert.equal(localPath('app'), '/app');
	assert.equal(localPath('app', '/settings'), '/app/settings');
	assert.equal(localPath('app', 'settings/persona?view=state'), '/app/settings/persona?view=state');
});

test('local LLM help links point to the README, not the removed guide', () => {
	for (const path of [
		'src/lib/components/onboarding/steps/ServicesStep.svelte',
		'src/lib/components/settings/LlmSettings.svelte'
	]) {
		const source = read(path);
		assert.match(source, /import \{ GITHUB_REPO \} from '\$lib\/config\/site';/, path);
		assert.match(source, /`\$\{GITHUB_REPO\}#readme`/, path);
		assert.doesNotMatch(source, /guides\/local-llm-setup/, path);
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
	const info = read('src/lib/components/ui/InfoModal.svelte');
	assert.match(info, /About Modora/);
	assert.match(info, /import \{ GITHUB_REPO \} from '\$lib\/config\/site';/);
	assert.match(info, /DOCUMENTATION_URL = .*GITHUB_REPO.*#readme/);
	assert.match(info, /href=\{DOCUMENTATION_URL\}/);
	assert.doesNotMatch(info, /Terms of Use/);
	assert.doesNotMatch(info, /Utsuwa|JuiceBoxxGames/);
	const site = read('src/lib/config/site.ts');
	assert.match(site, /SITE_URL = 'https:\/\/modora\.dev'/);
	assert.doesNotMatch(site, /docs/i);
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
});
