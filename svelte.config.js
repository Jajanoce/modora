import adapterAuto from '@sveltejs/adapter-auto';
import adapterStatic from '@sveltejs/adapter-static';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

const isTauri = !!process.env.TAURI_ENV_PLATFORM;

/** @type {import('@sveltejs/kit').Config} */
const config = {
	extensions: ['.svelte'],

	preprocess: [vitePreprocess()],

	kit: {
		adapter: isTauri ? adapterStatic({ fallback: 'index.html' }) : adapterAuto(),
		// Lock down the desktop webview: with fs and http capabilities, a script
		// injection would be dangerous, so forbid inline/remote script execution.
		// SvelteKit hashes its own inline scripts in 'hash' mode. Applied only to
		// the Tauri build — the web deployment has no filesystem access and its
		// CSP is managed separately. connect/img stay permissive because users
		// point the app at arbitrary provider endpoints and it pulls the on-device
		// embedding model from a CDN; the protection is locking script-src.
		csp: isTauri
			? {
					mode: 'hash',
					directives: {
						'default-src': ['self'],
						'script-src': ['self', 'wasm-unsafe-eval'],
						'style-src': ['self', 'unsafe-inline'],
						'img-src': ['self', 'data:', 'blob:', 'https:'],
						'media-src': ['self', 'data:', 'blob:'],
						'font-src': ['self', 'data:'],
						// 'ipc:' + 'http://ipc.localhost' are Tauri v2's invoke() transport.
						'connect-src': ['self', 'https:', 'http:', 'data:', 'blob:', 'ipc:', 'http://ipc.localhost'],
						// Read-only mod UI protocol: `modora-mod://…` on Linux/macOS and
						// `http://modora-mod.localhost/…` on Windows WebView2. child-src
						// is the fallback for WebKit versions without frame-src.
						'frame-src': ['modora-mod:', 'http://modora-mod.localhost'],
						'child-src': ['modora-mod:', 'http://modora-mod.localhost'],
						'worker-src': ['self', 'blob:'],
						'object-src': ['none'],
						'base-uri': ['self']
					}
				}
			: undefined
	}
};

export default config;
