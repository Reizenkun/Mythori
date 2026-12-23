import { randomUUIDv7 } from 'node:crypto';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { Transaction } from '../../database/index.ts';
import { characters, scenes, termBearers, terms } from '../../database/index.ts';
import type { TermBearer, TermView } from '../types/facts.ts';
import { hasCards } from './create.ts';

type BearerOfTerm = TermView['bearers'][number] & { termId: string };

/**
 * Whom the terms of the project are said of, or the one term: by the names of their cards, and a
 * card's stretches in the order of the scenes, the whole game first.
 */
export async function readBearers(
  transaction: Transaction,
  { projectId, termId }: { projectId: string; termId?: string },
): Promise<BearerOfTerm[]> {
  return await transaction
    .select({
      termId: termBearers.termId,
      characterId: termBearers.characterId,
      sourceName: characters.sourceName,
      firstSceneId: termBearers.firstSceneId,
      lastSceneId: termBearers.lastSceneId,
    })
    .from(termBearers)
    .innerJoin(characters, eq(characters.id, termBearers.characterId))
    .leftJoin(scenes, eq(scenes.id, termBearers.firstSceneId))
    .where(
      and(
        eq(termBearers.projectId, projectId),
        termId === undefined ? undefined : eq(termBearers.termId, termId),
      ),
    )
    .orderBy(
      asc(characters.sourceName),
      sql`${scenes.position} nulls first`,
      asc(termBearers.firstSceneId),
      asc(termBearers.lastSceneId),
    );
}

/**
 * The titles among the facts, and those one of the facts bears, a character, in any scene: each is
 * a term that names a person, as the original writes it, with all its bearers.
 */
export async function readTitlesOf(
  transaction: Transaction,
  projectId: string,
  factIds: readonly string[],
): Promise<{ source: string; bearers: BearerOfTerm[] }[]> {
  const ofPersons = await transaction
    .select({ id: terms.id, source: terms.source })
    .from(terms)
    .where(and(eq(terms.projectId, projectId), eq(terms.termKind, 'person')));
  const ofTerms = Map.groupBy(
    await readBearers(transaction, { projectId }),
    ({ termId }) => termId,
  );
  return ofPersons.flatMap(({ id, source }) => {
    const bearers = ofTerms.get(id) ?? [];
    const named = [id, ...bearers.map(({ characterId }) => characterId)];
    return factIds.some((factId) => named.includes(factId)) ? [{ source, bearers }] : [];
  });
}

/**
 * Whether the project can keep the bearers: every card and every scene is its own, and no stretch
 * ends before it begins, by the order the project has its scenes in.
 */
export async function areOfProject(
  transaction: Transaction,
  projectId: string,
  bearers: readonly TermBearer[],
): Promise<boolean> {
  const cardIds = bearers.map(({ characterId }) => characterId);
  if (!(await hasCards(transaction, projectId, cardIds))) {
    return false;
  }
  const ends = bearers.flatMap(({ firstSceneId, lastSceneId }) =>
    firstSceneId === null || lastSceneId === null ? [] : [[firstSceneId, lastSceneId] as const],
  );
  const inOrder = await transaction
    .select({ id: scenes.id })
    .from(scenes)
    .where(and(eq(scenes.projectId, projectId), inArray(scenes.id, ends.flat())))
    .orderBy(asc(scenes.position), asc(scenes.id));
  const places = new Map(inOrder.map(({ id }, place) => [id, place]));
  return ends.every(([first, last]) => {
    const [from, to] = [places.get(first), places.get(last)];
    return from !== undefined && to !== undefined && from <= to;
  });
}

/** Puts the bearers in the place of all the term had. */
export async function replaceBearers(
  transaction: Transaction,
  { projectId, termId }: { projectId: string; termId: string },
  bearers: readonly TermBearer[],
): Promise<void> {
  await transaction.delete(termBearers).where(eq(termBearers.termId, termId));
  if (bearers.length > 0) {
    await transaction
      .insert(termBearers)
      .values(bearers.map((bearer) => ({ id: randomUUIDv7(), projectId, termId, ...bearer })));
  }
}
