import type { TermBearer } from '../types/facts.ts';

/**
 * The characters the term is said of in the scene, each once: those who bear it in the whole game,
 * and those in whose stretch the scene stands. `sceneOrder` has the place of each scene of the
 * project; a line of no scene stands in no stretch.
 */
export function bearersAt(
  term: { bearers: readonly TermBearer[] },
  sceneId: string | null,
  sceneOrder: ReadonlyMap<string, number>,
): string[] {
  const placeOf = (id: string) => sceneOrder.get(id) ?? Number.NaN;
  const place = sceneId === null ? Number.NaN : placeOf(sceneId);
  const here = term.bearers.filter(
    ({ firstSceneId, lastSceneId }) =>
      firstSceneId === null ||
      lastSceneId === null ||
      // False when one of the scenes has no place: no number is above or below NaN.
      (placeOf(firstSceneId) <= place && place <= placeOf(lastSceneId)),
  );
  return [...new Set(here.map(({ characterId }) => characterId))];
}
