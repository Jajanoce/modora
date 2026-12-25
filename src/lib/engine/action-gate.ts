// Decides whether an "action" the model asked for actually plays. Cooldowns
// stop her repeating the same gesture every reply or chaining different ones.
import { resolveGestureAllowlist, type AnimationCatalogEntry, type CatalogReadiness } from '../services/animation-projection.ts';
import type { CompanionRoles } from '../services/mod-host/types.ts';

export function resolveAction(
	id: string,
	now: number,
	opts: {
		enabled: readonly { id: string; url: string }[];
		lastFired: ReadonlyMap<string, number>;
		lastAnyFired: number;
		perActionCooldownMs?: number;
		globalCooldownMs?: number;
	}
): { url: string } | null {
	const { perActionCooldownMs = 20000, globalCooldownMs = 8000 } = opts;
	const entry = opts.enabled.find((e) => e.id === id);
	if (!entry) return null;
	const last = opts.lastFired.get(id);
	if (last !== undefined && now - last < perActionCooldownMs) return null;
	if (now - opts.lastAnyFired < globalCooldownMs) return null;
	return { url: entry.url };
}

type CompanionActionOptions = Omit<Parameters<typeof resolveAction>[2], 'enabled'> & {
	roles: Readonly<CompanionRoles> | null | undefined;
	animations: CatalogReadiness<AnimationCatalogEntry>;
	baseEnabled: readonly { id: string; url: string }[];
};

/** Gate an avatar action with the same gesture set the turn prompt listed. */
export function resolveCompanionAction(id: string, now: number, opts: CompanionActionOptions): { url: string } | null {
	const allowlist = resolveGestureAllowlist(opts.roles, opts.animations);
	const { roles: _roles, animations: _animations, baseEnabled, ...gate } = opts;
	return resolveAction(id, now, {
		...gate,
		enabled: allowlist.status === 'base' ? baseEnabled : allowlist.entries
	});
}
