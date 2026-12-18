import test from 'node:test';
import assert from 'node:assert/strict';

import { routeByHost } from './host-routing.ts';

const route = (href: string) => routeByHost(new URL(href))?.href;

test('docs subdomain paths are served from /docs', () => {
	assert.equal(route('https://docs.modora.dev/'), 'https://docs.modora.dev/docs');
	assert.equal(route('https://docs.modora.dev/guides/voice?q=1'), 'https://docs.modora.dev/docs/guides/voice?q=1');
});

test('app subdomain paths are served from /app', () => {
	assert.equal(route('https://app.modora.dev/'), 'https://app.modora.dev/app');
	assert.equal(route('https://app.modora.dev/settings/llm'), 'https://app.modora.dev/app/settings/llm');
});

// /_app/env.js is served by the app itself; prefixing it kept the docs from hydrating (#207)
test('subdomains leave kit, API, and already-prefixed paths alone', () => {
	assert.equal(route('https://docs.modora.dev/_app/env.js'), undefined);
	assert.equal(route('https://docs.modora.dev/api/chat'), undefined);
	assert.equal(route('https://docs.modora.dev/docs/guides/voice'), undefined);
	assert.equal(route('https://app.modora.dev/api/chat'), undefined);
});

// www serves the whole site in place, /app included: people have saves on that origin
test('www, preview, and local hosts are untouched', () => {
	assert.equal(route('https://www.modora.dev/'), undefined);
	assert.equal(route('https://www.modora.dev/app'), undefined);
	assert.equal(route('https://www.modora.dev/docs/guides'), undefined);
	assert.equal(route('https://modora-git-branch.vercel.app/docs/guides'), undefined);
	assert.equal(route('http://localhost:5173/docs/guides'), undefined);
});

test('former production hosts are unrecognized', () => {
	assert.equal(route('https://docs.utsuwa.ai/'), undefined);
	assert.equal(route('https://app.utsuwa.ai/settings/llm'), undefined);
	assert.equal(route('https://utsuwa.ai/'), undefined);
});
