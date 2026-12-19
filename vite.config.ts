import { sveltekit } from '@sveltejs/kit/vite';
import { paraglideVitePlugin } from '@inlang/paraglide-js';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';
import { readFileSync } from 'fs';

const pkg = JSON.parse(readFileSync('./package.json', 'utf-8'));

export default defineConfig({
	plugins: [
		sveltekit(),
		tailwindcss(),
		// Routing lives in project.inlang/paraglide.config.js
		paraglideVitePlugin({ project: './project.inlang', outdir: './src/lib/paraglide' })
	],
	define: {
		'import.meta.env.VITE_APP_VERSION': JSON.stringify(pkg.version),
		// True only when the frontend is built by the Tauri CLI (which sets
		// TAURI_ENV_PLATFORM). Baked in at build time so routing decisions never
		// depend on the Tauri globals being injected at runtime.
		__IS_DESKTOP__: JSON.stringify(!!process.env.TAURI_ENV_PLATFORM)
	},
	build: {
		rollupOptions: {
			output: {
				// three + three-vrm in one vendor chunk whose hash survives app deploys. Threlte
				// stays out: it imports svelte, and Rollup would pull the runtime in with it.
				manualChunks(id) {
					if (/[\\/]node_modules[\\/](three|@pixiv[\\/]three-vrm[^\\/]*)[\\/]/.test(id)) {
						return 'three';
					}
				}
			}
		}
	},
	optimizeDeps: {
		// Pre-bundling moves onnxruntime-web away from its .wasm, which it finds via import.meta.url
		exclude: ['@huggingface/transformers']
	},
	ssr: {
		noExternal: ['bits-ui', '@lucide/svelte']
	}
});
