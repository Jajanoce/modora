import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
const removedMarketingKeys = [
	'cta_alt', 'cta_title', 'feature_ar_alt', 'feature_ar_body', 'feature_ar_note', 'feature_ar_title',
	'feature_custom_alt', 'feature_custom_body', 'feature_custom_note', 'feature_custom_title', 'feature_photo_body', 'feature_photo_caption_1',
	'feature_photo_caption_2', 'feature_photo_note', 'feature_photo_title', 'features_note', 'features_title', 'footer_copyright',
	'footer_legal', 'footer_license', 'footer_privacy', 'footer_product', 'footer_releases', 'footer_resources',
	'footer_terms', 'hero_alt_avatar_c', 'hero_alt_tsuki', 'hero_download', 'hero_lede', 'hero_title_full',
	'hero_title_line', 'hero_word_body', 'hero_word_home', 'hero_word_memory', 'hero_word_voice', 'home_meta_description',
	'home_meta_description_short', 'home_meta_title', 'language', 'letter_body', 'letter_lede', 'letter_link',
	'letter_title', 'mark_label', 'mark_note', 'models_label', 'nav_blog', 'nav_docs',
	'nav_download', 'nav_features', 'nav_home', 'nav_main', 'nav_try', 'platforms_after',
	'platforms_before', 'platforms_between1', 'platforms_between2', 'sc_label', 'sc_memory_note', 'sc_memory_sub',
	'sc_memory_title', 'sc_msg_1', 'sc_msg_2', 'sc_msg_3', 'sc_msg_4', 'sc_msg_5',
	'sc_orb_interests', 'sc_orb_people', 'sc_own_avatar', 'sc_own_model', 'sc_own_proof', 'sc_own_title',
	'sc_own_voice', 'sc_presence_alt', 'sc_presence_note', 'sc_presence_sub', 'sc_presence_title', 'sc_scribble',
	'sc_sticker_album', 'sc_sticker_bonsai', 'sc_sticker_cat', 'sc_sticker_coworker', 'sc_sticker_grandma', 'sc_sticker_language',
	'sc_sticker_night', 'sc_sticker_runs', 'sc_sticker_sister', 'sc_sticker_trip', 'sc_tab_memory', 'sc_tab_ownership',
	'sc_tab_presence', 'sc_tabs_label', 'sc_you', 'sc_you_bio_1', 'sc_you_bio_2',
];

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
		for (const key of removedMarketingKeys) {
			assert.equal(Object.hasOwn(messages, key), false, `${locale}.${key}`);
		}
		for (const [key, value] of Object.entries(messages)) {
			if (key === '$schema') continue;
			assert.equal(typeof value, 'string', `${locale}.${key}`);
			assert.doesNotMatch(value, /Utsuwa|Juice Boxx|器/, `${locale}.${key}`);
		}
	}
	const info = read('src/lib/components/ui/InfoModal.svelte');
	assert.match(info, /About Modora/);
	assert.match(info, /import \{ GITHUB_REPO \} from '\$lib\/config\/site';/);
	assert.match(info, /href=\{GITHUB_REPO\}/);
	assert.match(info, /<Icon name="github" size=\{18\} \/>/);
	assert.match(info, /<span class="row-label">GitHub<\/span>/);
	assert.doesNotMatch(info, /DOCUMENTATION_URL|Documentation/);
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
