import { invoke } from '@tauri-apps/api/core';

/**
 * Environment-gated Linux workaround flags computed once by the Rust
 * `platform_env` module (see docs/linux-environment-workarounds.md).
 */
export interface PlatformWorkarounds {
	/** WebKitGTK compositing workarounds (CachyOS or Hyprland). */
	webkitCompositing: boolean;
	/** Bluetooth A2DP compatibility eligibility (CachyOS or PipeWire). */
	a2dpCompatEligible: boolean;
}

export interface PlatformWorkaroundsDeps {
	/** Synchronous Tauri runtime check. */
	isTauri: () => boolean;
	/** Invokes a Rust command. */
	invoke: (command: string) => Promise<unknown>;
	/** Playwright/browser-test override, read only outside Tauri. */
	testOverride?: () => Partial<PlatformWorkarounds> | undefined;
}

declare global {
	interface Window {
		/**
		 * Browser-test-only override for the workaround flags. Read only outside
		 * Tauri (Playwright/Vite tests); production code never sets it. Missing
		 * flags default to false.
		 */
		__MODORA_PLATFORM_WORKAROUNDS__?: Partial<PlatformWorkarounds>;
	}
}

const DISABLED: Readonly<PlatformWorkarounds> = Object.freeze({
	webkitCompositing: false,
	a2dpCompatEligible: false
});

function normalizeWorkarounds(raw: unknown): PlatformWorkarounds {
	const source =
		raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
	return {
		webkitCompositing: source.webkitCompositing === true,
		a2dpCompatEligible: source.a2dpCompatEligible === true
	};
}

async function resolveWorkarounds(deps: PlatformWorkaroundsDeps): Promise<PlatformWorkarounds> {
	if (!deps.isTauri()) {
		const override = deps.testOverride?.();
		return override ? normalizeWorkarounds(override) : { ...DISABLED };
	}
	try {
		return normalizeWorkarounds(await deps.invoke('platform_workarounds'));
	} catch (error) {
		console.warn('[platform] platform_workarounds failed; using all-false defaults', error);
		return { ...DISABLED };
	}
}

/**
 * Creates a client that invokes once and caches the result (including an
 * all-false fallback on error), so concurrent callers share one IPC call.
 */
export function createPlatformWorkaroundsClient(
	deps: PlatformWorkaroundsDeps
): () => Promise<PlatformWorkarounds> {
	let cached: Promise<PlatformWorkarounds> | undefined;
	return () => {
		cached ??= resolveWorkarounds(deps);
		return cached;
	};
}

// Mirrors isTauri() in ./platform, kept local so Node unit tests can import this
// module without resolving SvelteKit's $app/environment virtual module.
function hasTauriGlobals(): boolean {
	return (
		typeof window !== 'undefined' &&
		('__TAURI_INTERNALS__' in window || '__TAURI__' in window)
	);
}

function windowTestOverride(): Partial<PlatformWorkarounds> | undefined {
	if (typeof window === 'undefined') return undefined;
	const override = window.__MODORA_PLATFORM_WORKAROUNDS__;
	return override && typeof override === 'object' ? override : undefined;
}

let defaultClient: (() => Promise<PlatformWorkarounds>) | undefined;

/**
 * Returns the cached platform workaround flags. Outside Tauri (browser/tests)
 * or when the Rust command fails, every flag is false. Playwright tests may set
 * `window.__MODORA_PLATFORM_WORKAROUNDS__` before the first call to exercise
 * either branch; the override is ignored inside Tauri.
 */
export function getPlatformWorkarounds(): Promise<PlatformWorkarounds> {
	defaultClient ??= createPlatformWorkaroundsClient({
		isTauri: hasTauriGlobals,
		invoke: (command) => invoke(command),
		testOverride: windowTestOverride
	});
	return defaultClient();
}
