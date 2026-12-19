/**
 * Link builder for app routes. The desktop app serves the app under /app on the
 * local Tauri origin, so links stay path-based.
 */

type Section = 'app';

function norm(path: string): string {
	if (!path) return '';
	return path.startsWith('/') ? path : `/${path}`;
}

/** Relative browser path for an app route. */
export function localPath(section: Section, path = ''): string {
	return `/${section}${norm(path)}`;
}
