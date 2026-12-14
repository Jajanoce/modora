import { mapModHostError, modHostErrorMessageKey } from './errors.ts';
import type { ScreenDeclaration, ScreenRecord } from './types.ts';

/** Row label: the declared titleField's non-empty string value, otherwise the record id. */
export function screenRecordLabel(screen: Pick<ScreenDeclaration, 'titleField'>, record: ScreenRecord): string {
	const value = record.values[screen.titleField];
	return typeof value === 'string' && value.length > 0 ? value : record.id;
}

/** Message key for a loaded view's problem code; an unknown code falls back to the unknown message. */
export function screenProblemMessageKey(problem: string | null) {
	return problem === null ? null : modHostErrorMessageKey(mapModHostError(problem));
}
