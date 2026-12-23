import { and, eq, isNull, type SQL, sql } from 'drizzle-orm';
import type { Transaction } from '../../database/index.ts';
import {
  addresses,
  characters,
  factChangeLines,
  lines,
  projectLanguages,
  sceneNarrators,
  speakers,
  termBearers,
  terms,
} from '../../database/index.ts';
import { isTouched, touchesOf } from '../tools/touched.ts';
import type { AppliedChange } from '../types/facts.ts';
import type { ChangedFact, TouchLine } from '../types/touched.ts';
import { voiceOf } from './read.ts';

/**
 * Keeps the lines each change touches, whether or not a line has a translation: those that say or
 * name the fact themselves. A change of a language touches their translations into that language, a
 * change of what the original says those into every language of the project. Gives how many
 * different lines the changes touch; it writes one row for each change, line and language.
 */
export async function recordTouchedIn(
  transaction: Transaction,
  projectId: string,
  changes: readonly AppliedChange[],
): Promise<number> {
  const openLines = await readTouchLines(transaction, projectId);
  const touchedIds = new Set<string>();
  for (const change of changes) {
    const touches = touchesOf(change, await readChangedFact(transaction, projectId, change));
    const lineIds = openLines.filter((line) => isTouched(line, touches)).map(({ id }) => id);
    const languages =
      change.language === null ? await readLanguages(transaction, projectId) : [change.language];
    // Two parameters for all the rows: a parameter for each would be more than a statement takes.
    await transaction.execute(sql`
      insert into ${factChangeLines} (project_id, change_id, line_id, language)
      select ${projectId}::uuid, ${change.changeId}::uuid, touched.line_id, told.language
      from unnest(${sql.param(lineIds)}::uuid[]) as touched (line_id)
      cross join unnest(${sql.param(languages)}::text[]) as told (language)`);
    for (const id of lineIds) {
      touchedIds.add(id);
    }
  }
  return touchedIds.size;
}

/** The project's lines a fact can touch: a removed line and one closed for translation are none. */
export async function readTouchLines(
  transaction: Transaction,
  projectId: string,
): Promise<TouchLine[]> {
  return await touchLinesOf(
    transaction,
    and(
      eq(lines.projectId, projectId),
      isNull(lines.removedInVersionId),
      isNull(lines.notTranslatedReason),
    ),
  );
}

/** The lines of the condition, as the search for the lines of a fact reads them. */
export async function touchLinesOf(
  transaction: Transaction,
  condition: SQL | undefined,
): Promise<TouchLine[]> {
  return await transaction
    .select({
      id: lines.id,
      sceneId: lines.sceneId,
      kind: lines.kind,
      speakerState: lines.speakerState,
      speaker: speakers.designation,
      source: lines.source,
      speakerDisplay: lines.speakerDisplay,
    })
    .from(lines)
    .leftJoin(speakers, eq(speakers.id, lines.speakerId))
    .where(condition);
}

async function readLanguages(transaction: Transaction, projectId: string): Promise<string[]> {
  const rows = await transaction
    .select({ language: projectLanguages.language })
    .from(projectLanguages)
    .where(eq(projectLanguages.projectId, projectId));
  return rows.map(({ language }) => language);
}

/** What the lines say or name of the changed fact, as the original writes it. */
async function readChangedFact(
  transaction: Transaction,
  projectId: string,
  { fact, factId }: AppliedChange,
): Promise<ChangedFact> {
  switch (fact) {
    case 'character': {
      const cards = await transaction
        .select({ id: characters.id, source: characters.sourceName, aliases: characters.aliases })
        .from(characters)
        .where(eq(characters.projectId, projectId));
      const others = cards.filter(({ id }) => id !== factId);
      const card = present(cards.find(({ id }) => id === factId));
      const titles = await readTitles(transaction, projectId, factId);
      const narrated = await readNarrated(transaction, projectId, factId);
      return { fact, card, others, titles, narrated };
    }
    case 'term': {
      const [term] = await transaction
        .select({ source: terms.source })
        .from(terms)
        .where(and(eq(terms.projectId, projectId), eq(terms.id, factId)));
      return { fact, ...present(term) };
    }
    case 'address': {
      const [address] = await transaction
        .select({
          speakerId: addresses.speakerId,
          sourceName: characters.sourceName,
          lineKind: addresses.lineKind,
        })
        .from(addresses)
        .leftJoin(characters, eq(characters.id, addresses.speakerId))
        .where(and(eq(addresses.projectId, projectId), eq(addresses.id, factId)));
      return { fact, voice: voiceOf(present(address)) };
    }
    case 'narrator': {
      const [narrator] = await transaction
        .select({ sceneId: sceneNarrators.sceneId })
        .from(sceneNarrators)
        .where(and(eq(sceneNarrators.projectId, projectId), eq(sceneNarrators.id, factId)));
      return { fact, ...present(narrator) };
    }
    default:
      return fact satisfies never;
  }
}

/** The terms that name a person and are said of the card, in any scene, as the original writes them. */
async function readTitles(
  transaction: Transaction,
  projectId: string,
  characterId: string,
): Promise<string[]> {
  const titles = await transaction
    .selectDistinct({ source: terms.source })
    .from(termBearers)
    .innerJoin(terms, eq(terms.id, termBearers.termId))
    .where(
      and(
        eq(termBearers.projectId, projectId),
        eq(termBearers.characterId, characterId),
        eq(terms.termKind, 'person'),
      ),
    );
  return titles.map(({ source }) => source);
}

/** The scenes whose narrator is the card. */
async function readNarrated(
  transaction: Transaction,
  projectId: string,
  characterId: string,
): Promise<string[]> {
  const narrated = await transaction
    .select({ sceneId: sceneNarrators.sceneId })
    .from(sceneNarrators)
    .where(
      and(eq(sceneNarrators.projectId, projectId), eq(sceneNarrators.characterId, characterId)),
    );
  return narrated.map(({ sceneId }) => sceneId);
}

function present<Row>(row: Row | undefined): Row {
  if (row === undefined) {
    throw new Error('a fact is gone in the transaction that changed it');
  }
  return row;
}
