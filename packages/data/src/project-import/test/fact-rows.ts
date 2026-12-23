import { asc, eq } from 'drizzle-orm';
import type { Database } from '../../database/index.ts';
import {
  addresses,
  addressTranslations,
  characters,
  characterTranslations,
  facts,
  projectImportParts,
  projects,
  sceneNarrators,
  termBearers,
  terms,
  termTranslations,
} from '../../database/index.ts';

/** Every row the facts of the project have, each list in an order of its own. */
export async function rowsOf(db: Database, projectId: string) {
  return {
    facts: await db
      .select()
      .from(facts)
      .where(eq(facts.projectId, projectId))
      .orderBy(asc(facts.id)),
    characters: await db
      .select()
      .from(characters)
      .where(eq(characters.projectId, projectId))
      .orderBy(asc(characters.id)),
    characterTranslations: await db
      .select()
      .from(characterTranslations)
      .where(eq(characterTranslations.projectId, projectId))
      .orderBy(asc(characterTranslations.characterId)),
    terms: await db
      .select()
      .from(terms)
      .where(eq(terms.projectId, projectId))
      .orderBy(asc(terms.id)),
    termTranslations: await db
      .select()
      .from(termTranslations)
      .where(eq(termTranslations.projectId, projectId))
      .orderBy(asc(termTranslations.termId)),
    termBearers: await db
      .select()
      .from(termBearers)
      .where(eq(termBearers.projectId, projectId))
      .orderBy(asc(termBearers.id)),
    addresses: await db
      .select()
      .from(addresses)
      .where(eq(addresses.projectId, projectId))
      .orderBy(asc(addresses.id)),
    addressTranslations: await db
      .select()
      .from(addressTranslations)
      .where(eq(addressTranslations.projectId, projectId))
      .orderBy(asc(addressTranslations.addressId)),
    sceneNarrators: await db
      .select()
      .from(sceneNarrators)
      .where(eq(sceneNarrators.projectId, projectId))
      .orderBy(asc(sceneNarrators.id)),
  };
}

export const NO_ROWS = {
  facts: [],
  characters: [],
  characterTranslations: [],
  terms: [],
  termTranslations: [],
  termBearers: [],
  addresses: [],
  addressTranslations: [],
  sceneNarrators: [],
};

export async function factsPartOf(db: Database, projectId: string) {
  const parts = await db
    .select()
    .from(projectImportParts)
    .where(eq(projectImportParts.projectId, projectId));
  return parts.find(({ part }) => part === 'facts');
}

export async function factsVersionOf(db: Database, projectId: string): Promise<number | undefined> {
  const [project] = await db.select().from(projects).where(eq(projects.id, projectId));
  return project?.factsVersion;
}
