import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Transaction } from '../../database/index.ts';
import {
  addresses,
  characters,
  factChangeLines,
  lines,
  projectLanguages,
  speakers,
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
    .where(
      and(
        eq(lines.projectId, projectId),
        isNull(lines.removedInVersionId),
        isNull(lines.notTranslatedReason),
      ),
    );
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
      return { fact, card: present(cards.find(({ id }) => id === factId)), others };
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
    case 'narrator':
      return { fact };
    default:
      return fact satisfies never;
  }
}

function present<Row>(row: Row | undefined): Row {
  if (row === undefined) {
    throw new Error('a fact is gone in the transaction that changed it');
  }
  return row;
}
