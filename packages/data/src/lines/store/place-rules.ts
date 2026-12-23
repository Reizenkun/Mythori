import type { RulesByPlace } from '@mythori/shared/types/projects.ts';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { Database, Transaction } from '../../database/index.ts';
import { outputPlaces } from '../../database/index.ts';
import type { PlaceOfProject, RulesWritten } from '../types/lines.ts';

/** The line break the window of a place names; null for a window without one, and for no window. */
export const placeLineBreak = sql<
  string | null
>`case when jsonb_typeof(${outputPlaces.window} -> 'lineBreak') = 'string' then ${outputPlaces.window} ->> 'lineBreak' end`;

/** The places where the project shows text, by their names. */
export async function readPlaces(
  querier: Database | Transaction,
  projectId: string,
): Promise<PlaceOfProject[]> {
  return await querier
    .select({
      id: outputPlaces.id,
      name: outputPlaces.name,
      rules: outputPlaces.rules,
      lineBreak: placeLineBreak,
    })
    .from(outputPlaces)
    .where(eq(outputPlaces.projectId, projectId))
    .orderBy(asc(outputPlaces.name));
}

/**
 * Gives each place named its rules, whole, in place of those it had. A place that is not named
 * keeps its own. A name the project has no place for refuses all of them.
 */
export async function writePlaceRules(
  db: Database,
  projectId: string,
  rules: RulesByPlace,
): Promise<RulesWritten> {
  // Copied before any wait: a caller that changes its rules meanwhile changes nothing here.
  const asked = Object.entries(structuredClone(rules));
  return await db.transaction(async (transaction) => {
    const places = await transaction
      .select({ name: outputPlaces.name })
      .from(outputPlaces)
      .where(eq(outputPlaces.projectId, projectId));
    const known = new Set(places.map((place) => place.name));
    const unknown = asked.map(([name]) => name).filter((name) => !known.has(name));
    if (unknown.length > 0) {
      return { kind: 'refused', reason: 'unknown_places', names: unknown };
    }
    for (const [name, placeRules] of asked) {
      await transaction
        .update(outputPlaces)
        .set({ rules: placeRules })
        .where(and(eq(outputPlaces.projectId, projectId), eq(outputPlaces.name, name)));
    }
    return { kind: 'written', places: asked.length };
  });
}
