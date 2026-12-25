// Resolve the four separate companion asset catalogs: animation-library idle,
// thinking and gesture roles plus the separate photo pose manifest. Absent roles
// keep base behavior; present-but-blank roles contribute no profile clip;
// non-blank ids resolve by exact id, dropping only unavailable refs with warnings.
import type { CompanionRoles } from './mod-host/types.ts';
import type { AnimationEntry } from '../stores/animation-library-parser.ts';
import type { PoseEntry } from './poses.ts';

export type CompanionAssetWarningCode = 'E_ANIMATION_UNAVAILABLE' | 'E_POSE_UNAVAILABLE';
export type CompanionAssetCategory = 'idle' | 'thinking' | 'gesture' | 'poses';
export type CompanionAssetWarning = { readonly code: CompanionAssetWarningCode; readonly category: CompanionAssetCategory; readonly id: string; readonly reason: 'unknown' | 'revoked' | 'not-ready' };
export type AnimationCatalogEntry = AnimationEntry;
export type PoseCatalogEntry = Pick<PoseEntry, 'id' | 'name'>;
export type CatalogReadiness<T> = { readonly status: 'ready'; readonly entries: readonly T[] } | { readonly status: 'not-ready' };
export type CompanionCategoryResolution = { readonly status: 'base' | 'resolved'; readonly ids: readonly string[]; readonly warnings: readonly CompanionAssetWarning[] };
export type CompanionAnimationPlan = { readonly idle: CompanionCategoryResolution; readonly thinking: CompanionCategoryResolution; readonly gesture: CompanionCategoryResolution; readonly poses: CompanionCategoryResolution; readonly warnings: readonly CompanionAssetWarning[] };
export type GestureAllowlist =
	| { readonly status: 'base' }
	| { readonly status: 'resolved'; readonly entries: readonly AnimationCatalogEntry[]; readonly warnings: readonly CompanionAssetWarning[] };
export type CompanionAnimationReadiness = { readonly animations: Promise<readonly AnimationCatalogEntry[]>; readonly poses: Promise<readonly PoseCatalogEntry[]> };

type RoleState = { readonly kind: 'absent' } | { readonly kind: 'unset' } | { readonly kind: 'ids'; readonly ids: readonly string[] };
interface ResolvedCategory<T> extends CompanionCategoryResolution { readonly entries: readonly T[] }

function readRole(roles: Readonly<CompanionRoles> | null | undefined, key: keyof CompanionRoles): RoleState {
	if (roles == null || !(key in roles)) return { kind: 'absent' };
	const raw = roles[key];
	const values: readonly unknown[] = Array.isArray(raw) ? raw : raw == null ? [] : [raw];
	const ids = [...new Set(values.filter((v): v is string => typeof v === 'string' && v.trim() !== ''))];
	return ids.length === 0 ? { kind: 'unset' } : { kind: 'ids', ids };
}

function resolveCategory<T extends { readonly id: string }>(
	roles: Readonly<CompanionRoles> | null | undefined,
	key: keyof CompanionRoles,
	category: CompanionAssetCategory,
	code: CompanionAssetWarningCode,
	catalog: CatalogReadiness<T>,
	eligible: (entry: T) => boolean = () => true
): ResolvedCategory<T> {
	const role = readRole(roles, key);
	if (role.kind === 'absent') return { status: 'base', ids: [], warnings: [], entries: [] };
	if (role.kind === 'unset') return { status: 'resolved', ids: [], warnings: [], entries: [] };
	if (catalog.status === 'not-ready') {
		return { status: 'resolved', ids: [], entries: [], warnings: role.ids.map((id) => ({ code, category, id, reason: 'not-ready' as const })) };
	}
	const ids: string[] = [], entries: T[] = [], warnings: CompanionAssetWarning[] = [];
	for (const id of role.ids) {
		const entry = catalog.entries.find((candidate) => candidate.id === id);
		if (entry && eligible(entry)) { ids.push(id); entries.push(entry); }
		else warnings.push({ code, category, id, reason: entry ? 'revoked' : 'unknown' });
	}
	return { status: 'resolved', ids, warnings, entries };
}

const isIdle = (entry: AnimationCatalogEntry) => entry.kind !== 'emote';
const isGesture = (entry: AnimationCatalogEntry) => entry.llmEnabled && entry.kind !== 'idle';
const summary = ({ status, ids, warnings }: ResolvedCategory<unknown>): CompanionCategoryResolution => ({ status, ids, warnings });

export function resolveCompanionAnimations(input: {
	readonly roles: Readonly<CompanionRoles> | null | undefined;
	readonly animations: CatalogReadiness<AnimationCatalogEntry>;
	readonly poses: CatalogReadiness<PoseCatalogEntry>;
}): CompanionAnimationPlan {
	const { roles, animations, poses } = input;
	const idle = resolveCategory(roles, 'animations.idle', 'idle', 'E_ANIMATION_UNAVAILABLE', animations, isIdle);
	const thinking = resolveCategory(roles, 'animations.thinking', 'thinking', 'E_ANIMATION_UNAVAILABLE', animations);
	const gesture = resolveCategory(roles, 'animations.gesture', 'gesture', 'E_ANIMATION_UNAVAILABLE', animations, isGesture);
	const pose = resolveCategory(roles, 'poses', 'poses', 'E_POSE_UNAVAILABLE', poses);
	return {
		idle: summary(idle), thinking: summary(thinking), gesture: summary(gesture), poses: summary(pose),
		warnings: [...idle.warnings, ...thinking.warnings, ...gesture.warnings, ...pose.warnings]
	};
}

/** One projected gesture set shared by the prompt action list and the action gate. */
export function resolveGestureAllowlist(
	roles: Readonly<CompanionRoles> | null | undefined,
	animations: CatalogReadiness<AnimationCatalogEntry>
): GestureAllowlist {
	const gesture = resolveCategory(roles, 'animations.gesture', 'gesture', 'E_ANIMATION_UNAVAILABLE', animations, isGesture);
	return gesture.status === 'base' ? { status: 'base' } : { status: 'resolved', entries: gesture.entries, warnings: gesture.warnings };
}

/** Wait for catalog readiness, then resolve; failed readiness is deterministic drop+warn. */
export async function planCompanionAnimationTurn(
	roles: Readonly<CompanionRoles> | null | undefined,
	readiness: CompanionAnimationReadiness
): Promise<CompanionAnimationPlan> {
	const settled = <T>(source: Promise<readonly T[]>): Promise<CatalogReadiness<T>> =>
		source.then((entries) => ({ status: 'ready', entries }), () => ({ status: 'not-ready' }));
	const [animations, poses] = await Promise.all([settled(readiness.animations), settled(readiness.poses)]);
	return resolveCompanionAnimations({ roles, animations, poses });
}
