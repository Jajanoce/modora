import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detectModUiPlatform, modUiUrl } from './ui-url.ts';

const MOD_ID = 'fixture.ui';
const VERSION = '1.0.0';

test('Linux and macOS use the modora-mod custom scheme without a ui/ prefix', () => {
	for (const platform of ['linux', 'macos'] as const) {
		assert.equal(
			modUiUrl(MOD_ID, VERSION, 'ui/index.html', platform),
			'modora-mod://localhost/fixture.ui/1.0.0/index.html',
			platform,
		);
		assert.equal(
			modUiUrl(MOD_ID, VERSION, 'ui/assets/style.css', platform),
			'modora-mod://localhost/fixture.ui/1.0.0/assets/style.css',
			platform,
		);
	}
});

test('Windows uses the http modora-mod.localhost workaround form', () => {
	assert.equal(
		modUiUrl(MOD_ID, VERSION, 'ui/index.html', 'windows'),
		'http://modora-mod.localhost/fixture.ui/1.0.0/index.html',
	);
	assert.equal(
		modUiUrl(MOD_ID, VERSION, 'ui/assets/app.js', 'windows'),
		'http://modora-mod.localhost/fixture.ui/1.0.0/assets/app.js',
	);
});

test('the URL strips exactly one leading ui/ prefix like Rust ui_relative', () => {
	assert.equal(
		modUiUrl(MOD_ID, VERSION, 'ui/ui/app.js', 'linux'),
		'modora-mod://localhost/fixture.ui/1.0.0/ui/app.js',
	);
	assert.equal(
		modUiUrl(MOD_ID, VERSION, 'ui/ui/ui/app.js', 'windows'),
		'http://modora-mod.localhost/fixture.ui/1.0.0/ui/ui/app.js',
	);
});

test('version strings are preserved verbatim in the URL', () => {
	assert.equal(
		modUiUrl(MOD_ID, '1.0.0-rc.1+build.5', 'ui/index.html', 'linux'),
		'modora-mod://localhost/fixture.ui/1.0.0-rc.1+build.5/index.html',
	);
});

test('modUiUrl enforces the Rust u64 major boundary', () => {
	assert.equal(
		modUiUrl('fixture.ui', '18446744073709551615.0.0', 'ui/index.html', 'linux'),
		'modora-mod://localhost/fixture.ui/18446744073709551615.0.0/index.html',
	);
	assert.equal(modUiUrl('fixture.ui', '18446744073709551616.0.0', 'ui/index.html', 'linux'), null);
});

test('percent-encoding matches Rust percent_encode_segment over UTF-8 bytes', () => {
	const base = 'modora-mod://localhost/fixture.ui/1.0.0/';
	const cases: Array<[manifestPath: string, expectedRelative: string]> = [
		['ui/a b.js', 'a%20b.js'],
		['ui/a-%2e%2e.js', 'a-%252e%252e.js'],
		['ui/%2e%2e/x.js', '%252e%252e/x.js'],
		['ui/a#b?c.js', 'a%23b%3Fc.js'],
		['ui/a-_.~z.js', 'a-_.~z.js'],
		['ui/é/日.js', '%C3%A9/%E6%97%A5.js'],
		['ui/assets/style.css', 'assets/style.css'],
	];
	for (const [path, expected] of cases) {
		assert.equal(modUiUrl(MOD_ID, VERSION, path, 'linux'), `${base}${expected}`, path);
	}
});

test('modUiUrl rejects invalid ids like Rust valid_id', () => {
	const maxId = `${'a'.repeat(252)}.ui`;
	assert.equal(maxId.length, 255);
	assert.equal(
		modUiUrl(maxId, VERSION, 'ui/index.html', 'linux'),
		`modora-mod://localhost/${maxId}/1.0.0/index.html`,
	);
	for (const id of [
		'fixture',
		'.fixture',
		'fixture.',
		'fixture..ui',
		'Bad.Id',
		'fixture.UI',
		'fixture_ui',
		'-fixture.ui',
		'fixture.ui-',
		'a-b.c_d',
		`${'a'.repeat(253)}.ui`,
	]) {
		assert.equal(modUiUrl(id, VERSION, 'ui/index.html', 'linux'), null, id);
	}
});

test('modUiUrl rejects invalid semver versions like Rust semver::Version::parse', () => {
	for (const version of [
		'',
		'1',
		'1.0',
		'01.2.3',
		'1.02.3',
		'1.2.03',
		'1.2.3-',
		'1.2.3+',
		'1.2-3',
		'v1.2.3',
		'1.2.3-01',
		'1.2.3 ',
		' 1.2.3',
		'1.2.3+build..1',
		'18446744073709551616.0.0',
	]) {
		assert.equal(modUiUrl(MOD_ID, version, 'ui/index.html', 'linux'), null, version);
	}
	assert.equal(
		modUiUrl(MOD_ID, '1.2.3-alpha.1+build.01', 'ui/index.html', 'linux'),
		'modora-mod://localhost/fixture.ui/1.2.3-alpha.1+build.01/index.html',
	);
});

test('modUiUrl rejects malformed ui paths and disallowed extensions like normalize_ui_path', () => {
	for (const path of [
		'',
		'index.html',
		'ui',
		'ui/',
		'ui/index',
		'ui/index.HTML',
		'ui/index.exe',
		'ui/.html',
		'ui/..',
		'ui/../mod.json',
		'ui/a/../b.js',
		'ui/./index.html',
		'ui/a//b.js',
		'ui//index.html',
		'/ui/index.html',
		'ui/index.html/',
		'ui/a\\b.js',
		'ui/a\0b.js',
		'ui/a:b.js',
		'ui/a\u0001b.js',
		'ui/a\u007fb.js',
		'ui/a\u009fb.js',
	]) {
		assert.equal(modUiUrl(MOD_ID, VERSION, path, 'linux'), null, JSON.stringify(path));
	}
});

test('default platform detection follows the webview user agent', () => {
	assert.equal(detectModUiPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'windows');
	assert.equal(detectModUiPlatform('Mozilla/5.0 (X11; Linux x86_64)'), 'linux');
	assert.equal(detectModUiPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'), 'macos');
	assert.equal(detectModUiPlatform(undefined), 'linux');
});
