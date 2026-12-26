import type { ModView } from '../../../../lib/services/mod-host/types.ts';

export type ModScreenCandidate = Pick<ModView, 'id' | 'kind' | 'active' | 'uiEntry'>;

/**
 * Route for an active v5 screens mod that declares a `ui/` entry; null keeps the
 * existing inline ScreenPanel (v3/v4) or activation hint rendering.
 */
export function modScreenHref(mod: ModScreenCandidate): string | null {
	if (mod.kind !== 'screens' || !mod.active) return null;
	if (typeof mod.uiEntry !== 'string' || mod.uiEntry.length === 0) return null;
	return `/app/settings/mods/${encodeURIComponent(mod.id)}`;
}
