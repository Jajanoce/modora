import type { BubbleProjection } from '../services/mod-host/types.ts';

function isRevision(value: unknown): value is number {
	return Number.isSafeInteger(value) && (value as number) >= 0;
}

/**
 * True only when `nextRevision` may replace a policy already accepted at
 * `previousRevision` (BUBBLE-CONTROL-PLAN-DRAFT §2): revisions are monotonic, so
 * an equal revision is still current and anything older or malformed is stale.
 * Argument order is (previous, next) so the floor cannot be mistaken.
 */
export function acceptRevision(previousRevision: number, nextRevision: number): boolean {
	return isRevision(nextRevision) && nextRevision >= previousRevision;
}

/**
 * The single visibility rule of the projection (plan §2):
 * `suppress = owner !== null && mode === 'hide-when-present' && hasRealContent`.
 * A missing projection fails open to native behaviour, and `observe` /
 * `show-normal` never suppress. This only decides, it never renders.
 */
export function shouldSuppress(projection: BubbleProjection | null, hasRealContent: boolean): boolean {
	return projection !== null
		&& projection.bubble.owner !== null
		&& projection.bubble.mode === 'hide-when-present'
		&& hasRealContent;
}

/**
 * The `mod-host-revision` payload carries only `{ revision }`; anything else is
 * ignored so a malformed event can never move the accepted revision.
 */
export function parseRevisionPayload(payload: unknown): number | null {
	if (typeof payload !== 'object' || payload === null) return null;
	const { revision } = payload as { revision?: unknown };
	return isRevision(revision) ? revision : null;
}
