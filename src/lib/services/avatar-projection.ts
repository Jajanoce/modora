// Resolve the projected avatar role against the initialized VRM gallery by
// exact stable id equality only. Never mutates the gallery, active model,
// previews, blobs or storage; foreign paths and URLs are never looked up.
import type { CompanionRoles } from './mod-host/types.ts';

export type AvatarCatalogEntry = { readonly id: string; readonly url: string };
export type AvatarCatalog =
	| { readonly status: 'ready'; readonly lookup: (id: string) => AvatarCatalogEntry | null }
	| { readonly status: 'not-ready' };
export type CompanionAvatarWarning = {
	readonly code: 'E_AVATAR_MISSING';
	readonly id: string;
	readonly reason: 'foreign' | 'unknown' | 'not-ready';
};
export type CompanionAvatarResolution =
	| { readonly status: 'base'; readonly id: null; readonly url: null; readonly warnings: readonly [] }
	| {
		readonly status: 'resolved';
		readonly id: string | null;
		readonly url: string | null;
		readonly warnings: readonly CompanionAvatarWarning[];
	};

const BASE: CompanionAvatarResolution = { status: 'base', id: null, url: null, warnings: [] };

/** Opaque ids match the host bounds: no paths, URLs, whitespace or control characters. */
export function isOpaqueAvatarId(id: string): boolean {
	return id.length > 0 && id.length <= 2048 && /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/.test(id);
}

export function resolveCompanionAvatar(
	roles: Readonly<CompanionRoles> | null | undefined,
	catalog: AvatarCatalog
): CompanionAvatarResolution {
	if (roles == null || !('avatar' in roles)) return BASE;
	const raw = roles.avatar;
	if (raw == null || (typeof raw === 'string' && raw.trim() === '')) {
		return { status: 'resolved', id: null, url: null, warnings: [] };
	}
	const missing = (reason: CompanionAvatarWarning['reason']): CompanionAvatarResolution => ({
		status: 'resolved', id: null, url: null,
		warnings: [{ code: 'E_AVATAR_MISSING', id: typeof raw === 'string' ? raw : String(raw), reason }]
	});
	if (typeof raw !== 'string' || !isOpaqueAvatarId(raw)) return missing('foreign');
	if (catalog.status !== 'ready') return missing('not-ready');
	const entry = catalog.lookup(raw);
	if (!entry || entry.id !== raw) return missing('unknown');
	return { status: 'resolved', id: entry.id, url: entry.url, warnings: [] };
}

/** Wait for gallery readiness before resolving; failure warns and keeps the base model. */
export async function resolveCompanionAvatarWhenReady(
	roles: Readonly<CompanionRoles> | null | undefined,
	ready: PromiseLike<unknown>,
	catalog: () => { readonly failed: boolean; readonly lookup: (id: string) => AvatarCatalogEntry | null }
): Promise<CompanionAvatarResolution> {
	try {
		await ready;
	} catch {
		return resolveCompanionAvatar(roles, { status: 'not-ready' });
	}
	const current = catalog();
	return resolveCompanionAvatar(roles, current.failed
		? { status: 'not-ready' }
		: { status: 'ready', lookup: current.lookup });
}
