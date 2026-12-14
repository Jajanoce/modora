import type { ScreenDeclaration, ScreenRecord } from './types.ts';

/** Row label: the declared titleField's non-empty string value, otherwise the record id. */
export function screenRecordLabel(screen: Pick<ScreenDeclaration, 'titleField'>, record: ScreenRecord): string {
	const value = record.values[screen.titleField];
	return typeof value === 'string' && value.length > 0 ? value : record.id;
}
