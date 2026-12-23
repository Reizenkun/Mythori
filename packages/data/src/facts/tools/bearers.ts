import type { Bearer } from '@mythori/shared/types/project/facts.ts';
import type { TermBearer } from '../types/facts.ts';

/** The one text of a bearer: a card in two stretches is two bearers. */
function keyOf({ characterId, firstSceneId, lastSceneId }: TermBearer): string {
  return [characterId, firstSceneId ?? '', lastSceneId ?? ''].join(' ');
}

/**
 * The bearers as their rows hold them, in one order whatever order they come in: two lists that
 * say the same are equal. The ids are in small letters, as the database gives them back.
 */
export function bearerList(bearers: readonly (Bearer | TermBearer)[]): TermBearer[] {
  const rows = bearers.map(({ characterId, firstSceneId, lastSceneId }) => ({
    characterId: characterId.toLowerCase(),
    firstSceneId: firstSceneId?.toLowerCase() ?? null,
    lastSceneId: lastSceneId?.toLowerCase() ?? null,
  }));
  return rows.sort((one, other) => (keyOf(one) < keyOf(other) ? -1 : 1));
}

/** Whether a card stands twice in the list with the same stretch, or with none. */
export function isBearerTwice(bearers: readonly Bearer[]): boolean {
  return new Set(bearerList(bearers).map(keyOf)).size < bearers.length;
}
