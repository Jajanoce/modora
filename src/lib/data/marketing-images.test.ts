import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

type ImageEntry = {
	src: string;
	srcset: string;
	width: number;
	height: number;
	poster?: { src: string; srcset: string };
};

const manifest = JSON.parse(
	readFileSync(new URL('./marketing-images.json', import.meta.url), 'utf8')
) as Record<string, ImageEntry>;

test('marketing image manifest lists only landing and download assets', () => {
	assert.deepEqual(Object.keys(manifest).sort(), [
		'/marketing/companion-light.webp',
		'/marketing/desktop-app.webp'
	]);
	for (const [source, entry] of Object.entries(manifest)) {
		assert.match(source, /^\/marketing\//, source);
		assert.match(entry.src, /^\/(?:marketing|optimized\/marketing)\//, source);
		for (const candidate of entry.srcset.split(', ')) {
			assert.match(candidate, /^\/(?:marketing|optimized\/marketing)\/\S+ \d+w$/, source);
		}
		if (entry.poster) {
			assert.match(entry.poster.src, /^\/optimized\/marketing\//, source);
			for (const candidate of entry.poster.srcset.split(', ')) {
				assert.match(candidate, /^\/optimized\/marketing\/\S+ \d+w$/, source);
			}
		}
	}
});
