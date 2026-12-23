import { asc, eq, sql } from 'drizzle-orm';
import type { Database } from '../../database/index.ts';
import {
  addresses,
  addressTranslations,
  characters,
  characterTranslations,
  factChanges,
  facts,
  projects,
  terms,
  termTranslations,
} from '../../database/index.ts';

/**
 * Every row that is of the project's facts, by their ids and languages, and the version the
 * project holds. The changes stand by their versions, the original's before a language's.
 */
export async function factRows(db: Database, projectId: string) {
  const cardRows = characterTranslations;
  const formRows = addressTranslations;
  return {
    projects: await db
      .select({ version: projects.factsVersion })
      .from(projects)
      .where(eq(projects.id, projectId)),
    heads: await db
      .select()
      .from(facts)
      .where(eq(facts.projectId, projectId))
      .orderBy(asc(facts.id)),
    characters: await db
      .select()
      .from(characters)
      .where(eq(characters.projectId, projectId))
      .orderBy(asc(characters.id)),
    terms: await db
      .select()
      .from(terms)
      .where(eq(terms.projectId, projectId))
      .orderBy(asc(terms.id)),
    addresses: await db
      .select()
      .from(addresses)
      .where(eq(addresses.projectId, projectId))
      .orderBy(asc(addresses.id)),
    characterTranslations: await db
      .select()
      .from(cardRows)
      .where(eq(cardRows.projectId, projectId))
      .orderBy(asc(cardRows.characterId), asc(cardRows.language)),
    termTranslations: await db
      .select()
      .from(termTranslations)
      .where(eq(termTranslations.projectId, projectId))
      .orderBy(asc(termTranslations.termId), asc(termTranslations.language)),
    addressTranslations: await db
      .select()
      .from(formRows)
      .where(eq(formRows.projectId, projectId))
      .orderBy(asc(formRows.addressId), asc(formRows.language)),
    changes: await db
      .select()
      .from(factChanges)
      .where(eq(factChanges.projectId, projectId))
      .orderBy(asc(factChanges.version), sql`${factChanges.language} nulls first`),
  };
}
