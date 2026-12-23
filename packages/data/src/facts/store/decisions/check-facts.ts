import { asc, eq } from 'drizzle-orm';
import type { Database, Transaction } from '../../../database/index.ts';
import {
  characters,
  characterTranslations,
  projectLanguages,
  sceneNarrators,
  scenes,
  speakers,
  termBearers,
  terms,
  termTranslations,
} from '../../../database/index.ts';
import type { CheckFacts } from '../../types/decisions.ts';

type Querier = Database | Transaction;

/**
 * What the questions about the project's facts are decided by. It is read table by table, so the
 * caller sees to it that no write comes between: by the project's lock, or by one snapshot.
 */
export async function readCheckFactsIn(querier: Querier, projectId: string): Promise<CheckFacts> {
  const sceneIds = await querier
    .select({ id: scenes.id })
    .from(scenes)
    .where(eq(scenes.projectId, projectId))
    .orderBy(asc(scenes.position), asc(scenes.id));
  return {
    languages: await readLanguagesIn(querier, projectId),
    scenes: sceneIds.map(({ id }) => id),
    speakers: await querier
      .select({ id: speakers.id, designation: speakers.designation })
      .from(speakers)
      .where(eq(speakers.projectId, projectId))
      .orderBy(asc(speakers.id)),
    characters: await readCards(querier, projectId),
    terms: await readTerms(querier, projectId),
    narrators: await querier
      .select({
        sceneId: sceneNarrators.sceneId,
        person: sceneNarrators.person,
        characterId: sceneNarrators.characterId,
        humanFields: sceneNarrators.humanFields,
      })
      .from(sceneNarrators)
      .where(eq(sceneNarrators.projectId, projectId))
      .orderBy(asc(sceneNarrators.sceneId)),
  };
}

/** The languages the project is translated into, always in one order. */
export async function readLanguagesIn(querier: Querier, projectId: string): Promise<string[]> {
  const rows = await querier
    .select({ language: projectLanguages.language })
    .from(projectLanguages)
    .where(eq(projectLanguages.projectId, projectId))
    .orderBy(asc(projectLanguages.language));
  return rows.map(({ language }) => language);
}

async function readCards(querier: Querier, projectId: string): Promise<CheckFacts['characters']> {
  const cards = await querier
    .select({
      id: characters.id,
      sourceName: characters.sourceName,
      aliases: characters.aliases,
      gender: characters.gender,
      isRole: characters.isRole,
    })
    .from(characters)
    .where(eq(characters.projectId, projectId))
    .orderBy(asc(characters.id));
  const names = await querier
    .select({
      characterId: characterTranslations.characterId,
      language: characterTranslations.language,
      name: characterTranslations.name,
    })
    .from(characterTranslations)
    .where(eq(characterTranslations.projectId, projectId));
  const byCard = Map.groupBy(names, ({ characterId }) => characterId);
  return cards.map((card) => {
    const ofCard = byCard.get(card.id) ?? [];
    return { ...card, names: Object.fromEntries(ofCard.map((row) => [row.language, row.name])) };
  });
}

async function readTerms(querier: Querier, projectId: string): Promise<CheckFacts['terms']> {
  const words = await querier
    .select({
      id: terms.id,
      source: terms.source,
      termKind: terms.termKind,
      humanFields: terms.humanFields,
    })
    .from(terms)
    .where(eq(terms.projectId, projectId))
    .orderBy(asc(terms.id));
  const bearers = await querier
    .select({
      termId: termBearers.termId,
      characterId: termBearers.characterId,
      firstSceneId: termBearers.firstSceneId,
      lastSceneId: termBearers.lastSceneId,
    })
    .from(termBearers)
    .where(eq(termBearers.projectId, projectId))
    .orderBy(asc(termBearers.id));
  const translations = await querier
    .select({
      termId: termTranslations.termId,
      language: termTranslations.language,
      target: termTranslations.target,
      forms: termTranslations.forms,
    })
    .from(termTranslations)
    .where(eq(termTranslations.projectId, projectId));
  const bearersByTerm = Map.groupBy(bearers, ({ termId }) => termId);
  const translationsByTerm = Map.groupBy(translations, ({ termId }) => termId);
  return words.map((word) => {
    const ofTerm = translationsByTerm.get(word.id) ?? [];
    return {
      ...word,
      bearers: (bearersByTerm.get(word.id) ?? []).map(({ termId: _, ...bearer }) => bearer),
      targets: Object.fromEntries(ofTerm.map(({ language, target }) => [language, target])),
      forms: Object.fromEntries(ofTerm.map(({ language, forms }) => [language, forms])),
    };
  });
}
