/** Safe navigation target for the "open Settings" cross-window event (INC-OVERLAY-SETTINGS-001). */
export const DEFAULT_SETTINGS_PATH = '/app/settings';
export const OPEN_SETTINGS_EVENT = 'utsuwa-open-settings';

/**
 * Resolves the in-app path carried by the event payload. Only paths under /app/settings are
 * accepted (query and hash allowed), so a stray or hostile payload cannot navigate the main
 * window anywhere else; everything else falls back to the Settings root.
 */
export function resolveSettingsTarget(payload: unknown): string {
	const path = (payload as { path?: unknown } | null | undefined)?.path;
	if (typeof path !== 'string' || path === '') return DEFAULT_SETTINGS_PATH;
	if (path.includes('\\')) return DEFAULT_SETTINGS_PATH;
	const clean = path.split(/[?#]/, 1)[0];
	const isSettings = clean === DEFAULT_SETTINGS_PATH || clean.startsWith(`${DEFAULT_SETTINGS_PATH}/`);
	if (!isSettings) return DEFAULT_SETTINGS_PATH;
	const segments = clean.split('/');
	if (segments.some((s) => s === '..' || s === '.' || /%2e/i.test(s))) return DEFAULT_SETTINGS_PATH;
	return path;
}
