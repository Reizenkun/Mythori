import type { Database } from '@mythori/data/database/index.ts';
import type { PlaceRuleCounts } from '@mythori/data/lines/index.ts';
import {
  countPlaceRules,
  readPlacedTranslations,
  readPlaces,
  writePlaceRules,
} from '@mythori/data/lines/index.ts';
import type { RulesByPlace } from '@mythori/shared/types/projects.ts';

type RulesOutcome =
  | { kind: 'written'; counts: PlaceRuleCounts[] }
  /** With the names the project has no place for, and those of the places it has. */
  | { kind: 'refused'; names: string[]; places: string[] };

/**
 * Gives the places of a project their rules and counts its translations by them, in one
 * transaction: rules whose counting failed are not kept.
 */
export async function writeRules(
  db: Database,
  projectId: string,
  rules: RulesByPlace,
): Promise<RulesOutcome> {
  return await db.transaction(async (transaction) => {
    const written = await writePlaceRules(transaction, projectId, rules);
    const places = await readPlaces(transaction, projectId);
    if (written.kind === 'refused') {
      return { kind: 'refused', names: written.names, places: places.map(({ name }) => name) };
    }
    const texts = await readPlacedTranslations(transaction, projectId);
    return { kind: 'written', counts: countPlaceRules(places, texts) };
  });
}
