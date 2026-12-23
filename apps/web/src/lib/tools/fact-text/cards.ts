import type { ChangedRow } from '@mythori/shared/types/project/facts-api.ts';

function bearerOf(value: unknown): string[] {
  const isBearer = typeof value === 'object' && value !== null && 'characterId' in value;
  return isBearer ? [String(value.characterId)] : [];
}

/**
 * The ids of the characters' cards that a field of a fact holds, each once; null for a field that
 * holds something else.
 */
export function cardsIn(field: string, value: unknown): string[] | null {
  switch (field) {
    case 'characterId':
      return value === null ? [] : [String(value)];
    case 'bearers':
      return Array.isArray(value) ? [...new Set(value.flatMap(bearerOf))] : [];
    default:
      return null;
  }
}

/** Whether a change tells of characters by the ids of their cards alone. */
export function namesCards(rows: readonly ChangedRow[]): boolean {
  return rows
    .flatMap(({ before, after }) => [...Object.entries(before ?? {}), ...Object.entries(after)])
    .some(([field, value]) => (cardsIn(field, value) ?? []).length > 0);
}
