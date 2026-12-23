import { and, asc, eq } from 'drizzle-orm';
import type { Database, Transaction } from '../../database/index.ts';
import {
  addresses,
  addressTranslations,
  characters,
  characterTranslations,
  projects,
  sceneNarrators,
  speakers,
  terms,
  termTranslations,
} from '../../database/index.ts';
import type {
  AddressView,
  CharacterView,
  FactsView,
  NarratorView,
  TermView,
} from '../types/facts.ts';
import { readBearers } from './bearers.ts';

/**
 * The project's facts as the language has them, with their version: the cards by their names in
 * the original, the terms by their sources, the forms of address by their speakers and then by the
 * kinds of lines. A project that is not there has no facts.
 */
export function readFacts(db: Database, projectId: string, language: string): Promise<FactsView> {
  return db.transaction(
    async (transaction) => {
      const [project] = await transaction
        .select({ version: projects.factsVersion })
        .from(projects)
        .where(eq(projects.id, projectId));
      return {
        version: project?.version ?? 0,
        characters: await readCharacters(transaction, projectId, language),
        terms: await readTerms(transaction, projectId, language),
        addresses: await readAddresses(transaction, projectId, language),
      };
    },
    // One snapshot for its reads: a change between two of them would give facts of one version
    // under the number of another.
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

/** Who narrates the scene; null while nobody has said anything of it, or it is not the project's. */
export async function readNarrator(
  db: Database,
  projectId: string,
  sceneId: string,
): Promise<NarratorView | null> {
  const [narrator] = await db
    .select({
      person: sceneNarrators.person,
      character: { id: characters.id, sourceName: characters.sourceName },
      humanFields: sceneNarrators.humanFields,
    })
    .from(sceneNarrators)
    .leftJoin(characters, eq(characters.id, sceneNarrators.characterId))
    .where(and(eq(sceneNarrators.projectId, projectId), eq(sceneNarrators.sceneId, sceneId)));
  return narrator ?? null;
}

async function readCharacters(
  transaction: Transaction,
  projectId: string,
  language: string,
): Promise<CharacterView[]> {
  const rows = await transaction
    .select({
      id: characters.id,
      sourceName: characters.sourceName,
      aliases: characters.aliases,
      speakerId: speakers.id,
      isRole: characters.isRole,
      gender: characters.gender,
      description: characters.description,
      name: characterTranslations.name,
      manner: characterTranslations.manner,
      note: characterTranslations.note,
      ofOriginal: characters.humanFields,
      ofLanguage: characterTranslations.humanFields,
    })
    .from(characters)
    .leftJoin(
      characterTranslations,
      and(
        eq(characterTranslations.characterId, characters.id),
        eq(characterTranslations.language, language),
      ),
    )
    .leftJoin(
      speakers,
      and(
        eq(speakers.projectId, characters.projectId),
        eq(speakers.designation, characters.sourceName),
      ),
    )
    .where(eq(characters.projectId, projectId))
    .orderBy(asc(characters.sourceName));
  return rows.map(({ speakerId, ofOriginal, ofLanguage, ...card }) => ({
    ...card,
    isSpeaker: speakerId !== null,
    humanFields: [...ofOriginal, ...(ofLanguage ?? [])],
  }));
}

async function readTerms(
  transaction: Transaction,
  projectId: string,
  language: string,
): Promise<TermView[]> {
  const rows = await transaction
    .select({
      id: terms.id,
      source: terms.source,
      termKind: terms.termKind,
      target: termTranslations.target,
      forms: termTranslations.forms,
      note: termTranslations.note,
      ofOriginal: terms.humanFields,
      ofLanguage: termTranslations.humanFields,
    })
    .from(terms)
    .leftJoin(
      termTranslations,
      and(eq(termTranslations.termId, terms.id), eq(termTranslations.language, language)),
    )
    .where(eq(terms.projectId, projectId))
    .orderBy(asc(terms.source), asc(terms.id));
  const ofTerms = Map.groupBy(
    await readBearers(transaction, { projectId }),
    ({ termId }) => termId,
  );
  return rows.map(({ ofOriginal, ofLanguage, forms, ...term }) => ({
    ...term,
    bearers: (ofTerms.get(term.id) ?? []).map(({ termId: _, ...bearer }) => bearer),
    forms: forms ?? {},
    humanFields: [...ofOriginal, ...(ofLanguage ?? [])],
  }));
}

async function readAddresses(
  transaction: Transaction,
  projectId: string,
  language: string,
): Promise<AddressView[]> {
  const rows = await transaction
    .select({
      id: addresses.id,
      speakerId: addresses.speakerId,
      sourceName: characters.sourceName,
      lineKind: addresses.lineKind,
      form: addressTranslations.form,
      humanFields: addressTranslations.humanFields,
    })
    .from(addresses)
    .leftJoin(characters, eq(characters.id, addresses.speakerId))
    .leftJoin(
      addressTranslations,
      and(
        eq(addressTranslations.addressId, addresses.id),
        eq(addressTranslations.language, language),
      ),
    )
    .where(eq(addresses.projectId, projectId))
    // The kinds of lines have no speaker: PostgreSQL puts an empty value last.
    .orderBy(asc(characters.sourceName), asc(addresses.lineKind));
  return rows.map(({ id, form, humanFields, ...voice }) => ({
    id,
    voice: voiceOf(voice),
    form,
    humanFields: humanFields ?? [],
  }));
}

export function voiceOf({
  speakerId,
  sourceName,
  lineKind,
}: {
  speakerId: string | null;
  sourceName: string | null;
  lineKind: typeof addresses.$inferSelect.lineKind;
}): AddressView['voice'] {
  if (speakerId !== null && sourceName !== null) {
    return { speakerId, sourceName };
  }
  if (lineKind !== null) {
    return { lineKind };
  }
  throw new Error('a form of address has neither a speaker nor a kind of lines');
}
