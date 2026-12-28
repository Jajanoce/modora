// Platform-appropriate URL for a v5 `ui/` bundle, mirroring Rust
// `mod_ui_url` in src-tauri/src/mod_host/ui_protocol.rs. Linux and macOS serve
// the registered custom scheme as `modora-mod://localhost/...`; Windows
// WebView2 uses the `http://modora-mod.localhost/...` workaround form. The URL
// path is `/id/version/<path relative to ui/>`; the manifest `ui/` prefix is
// stripped exactly once and each remaining segment is percent-encoded over
// UTF-8 bytes with only ASCII alphanumerics and `-._~` left unescaped.

export type ModUiPlatform = 'linux' | 'macos' | 'windows';

const U64_MAX = 18446744073709551615n;
const UI_EXTENSIONS = new Set(['html', 'css', 'js', 'svg', 'png', 'webp', 'woff2', 'json']);
const CONTROL_CHARACTER = /[\u0000-\u001F\u007F-\u009F]/;
const SEMVER_PATTERN =
	/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

function asciiLowerOrDigit(character: string): boolean {
	return (character >= 'a' && character <= 'z') || (character >= '0' && character <= '9');
}

function fitsU64(digits: string): boolean {
	return digits.length <= 20 && BigInt(digits) <= U64_MAX;
}

/** Mirrors `manifest::valid_id`: lowercase dotted identifiers with inner hyphens only. */
export function validModUiId(id: string): boolean {
	if (id.length > 255 || !id.includes('.')) return false;
	return id.split('.').every((part) => {
		if (part.length === 0) return false;
		if (!asciiLowerOrDigit(part[0]!) || !asciiLowerOrDigit(part[part.length - 1]!)) return false;
		for (const character of part) {
			if (!asciiLowerOrDigit(character) && character !== '-') return false;
		}
		return true;
	});
}

/** Mirrors `semver::Version::parse` for the version text Rust accepts. */
export function validModUiVersion(version: string): boolean {
	const match = SEMVER_PATTERN.exec(version);
	if (!match || match[0] !== version) return false;
	for (const component of [match[1], match[2], match[3]]) {
		if (!component || !fitsU64(component)) return false;
	}
	const prerelease = match[4];
	if (prerelease !== undefined) {
		for (const identifier of prerelease.split('.')) {
			if (/^\d+$/.test(identifier) && !fitsU64(identifier)) return false;
		}
	}
	return true;
}

function uiContentType(path: string): string | null {
	const name = path.slice(path.lastIndexOf('/') + 1);
	const dot = name.lastIndexOf('.');
	if (dot <= 0) return null;
	const extension = name.slice(dot + 1);
	return UI_EXTENSIONS.has(extension) ? extension : null;
}

/** Mirrors `manifest::normalize_ui_path`: canonical, safe, allowed `ui/...` path. */
export function normalizeModUiPath(path: string): string | null {
	if (
		path === ''
		|| path.includes('\\')
		|| path.includes('\0')
		|| path.includes(':')
		|| path.startsWith('/')
		|| path.endsWith('/')
	) {
		return null;
	}
	const segments = path.split('/');
	if (segments[0] !== 'ui' || segments.length < 2) return null;
	for (let index = 1; index < segments.length; index++) {
		const segment = segments[index]!;
		if (segment === '' || segment === '.' || segment === '..' || CONTROL_CHARACTER.test(segment)) {
			return null;
		}
	}
	return uiContentType(path) === null ? null : path;
}

function percentEncodeSegment(segment: string): string {
	const encoder = new TextEncoder();
	let encoded = '';
	for (const byte of encoder.encode(segment)) {
		const unreserved =
			(byte >= 48 && byte <= 57)
			|| (byte >= 65 && byte <= 90)
			|| (byte >= 97 && byte <= 122)
			|| byte === 45
			|| byte === 46
			|| byte === 95
			|| byte === 126;
		encoded += unreserved ? String.fromCharCode(byte) : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
	}
	return encoded;
}

/** Detects Windows from the WebView user agent; macOS/Linux share the custom scheme. */
export function detectModUiPlatform(
	userAgent: string | undefined = typeof navigator === 'undefined' ? undefined : navigator.userAgent,
): ModUiPlatform {
	if (typeof userAgent === 'string') {
		if (/Windows/i.test(userAgent)) return 'windows';
		if (/Macintosh|Mac OS X/i.test(userAgent)) return 'macos';
		if (/Linux|X11/i.test(userAgent)) return 'linux';
	}
	return 'linux';
}

/**
 * Returns the iframe URL for a manifest-declared `ui/...` path, or null for
 * invalid ids, versions or paths, matching Rust `mod_ui_url` exactly.
 */
export function modUiUrl(
	id: string,
	version: string,
	manifestPath: string,
	platform: ModUiPlatform = detectModUiPlatform(),
): string | null {
	if (!validModUiId(id) || !validModUiVersion(version)) return null;
	const normalized = normalizeModUiPath(manifestPath);
	if (normalized === null || normalized !== manifestPath || !normalized.startsWith('ui/')) return null;
	const relative = normalized.slice('ui/'.length);
	if (relative === '') return null;
	const encoded = relative.split('/').map(percentEncodeSegment).join('/');
	const base = platform === 'windows' ? 'http://modora-mod.localhost' : 'modora-mod://localhost';
	return `${base}/${id}/${version}/${encoded}`;
}
