import {
  type AnyColumn,
  and,
  asc,
  countDistinct,
  desc,
  eq,
  inArray,
  isNull,
  or,
  sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Database, Transaction } from '../../database/index.ts';
import {
  addresses,
  characters,
  factChangeLines,
  factChanges,
  facts,
  lines,
  lineTranslations,
  sceneNarrators,
  scenes,
  speakers,
  terms,
} from '../../database/index.ts';
import { readSceneOrder } from '../../lines/index.ts';
import { bearersAt } from '../tools/bearers-at.ts';
import { isTouched } from '../tools/touched.ts';
import type {
  ChangeDetails,
  ChangedRow,
  ChangeLineRow,
  ChangeLinesWindow,
  ChangeView,
} from '../types/changes.ts';
import type { Touch, TouchLine } from '../types/touched.ts';
import { readTitlesOf } from './bearers.ts';
import { readTermWords, touchLinesOf } from './touched-lines.ts';

/** A project's changes as one language of its translation has them. */
interface Asked {
  projectId: string;
  language: string;
}

/** The lines of a version counted. */
type Counts = Pick<ChangeView, 'lines' | 'waiting' | 'waitingKept'>;
/** A row of a change with what it shares with the version's others. */
type StoredRow = ChangedRow & Pick<ChangeView, 'version' | 'at' | 'changedBy'>;

const NO_LINES: Counts = { lines: 0, waiting: 0, waitingKept: 0 };

/**
 * The changes of the project's facts that touch a line in the language, the newest first. One
 * that only confirmed a value touches none and is not among them.
 */
export function listChanges(
  db: Database,
  projectId: string,
  language: string,
): Promise<ChangeView[]> {
  const asked = { projectId, language };
  return inOneSnapshot(db, async (transaction) => {
    const counted = await countLines(transaction, asked);
    const rows = await readRows(transaction, asked, [...counted.keys()]);
    return viewsOf(rows, counted);
  });
}

/**
 * The change that made the version, with no line counted when it touches none; null when no change
 * of what the project's facts say in the language, or for every language, made it.
 */
export function readChange(
  db: Database,
  projectId: string,
  language: string,
  version: number,
): Promise<ChangeDetails | null> {
  const asked = { projectId, language };
  return inOneSnapshot(db, async (transaction) => {
    const counted = await countLines(transaction, asked, version);
    const rows = await readRows(transaction, asked, [version]);
    const [view] = viewsOf(rows, counted);
    if (view === undefined) {
      return null;
    }
    const severalBearers = await countSeveralBearers(transaction, asked, view);
    return { ...view, severalBearers };
  });
}

/**
 * The lines of the window, by the order of the scenes and of the lines in each. The places of the
 * window are counted in that order, from 0.
 */
export async function readChangeLines(
  db: Database,
  { projectId, language, version, from, to }: ChangeLinesWindow,
): Promise<ChangeLineRow[]> {
  const touched = touchedIds(db, { projectId, language }, version);
  return await db
    .select({
      lineId: lines.id,
      sceneId: lines.sceneId,
      sceneKey: scenes.key,
      sceneTitle: sql<string | null>`coalesce(${scenes.givenTitle}, ${scenes.title})`,
      position: lines.position,
      speaker: sql<string | null>`coalesce(${lines.speakerDisplay}, ${speakers.designation})`,
      source: lines.source,
      text: lineTranslations.text,
      lastChangedBy: lineTranslations.lastChangedBy,
      isWaiting: isWaitingFor(version),
    })
    .from(lines)
    .leftJoin(scenes, eq(scenes.id, lines.sceneId))
    .leftJoin(speakers, eq(speakers.id, lines.speakerId))
    .leftJoin(
      lineTranslations,
      and(eq(lineTranslations.lineId, lines.id), eq(lineTranslations.language, language)),
    )
    .where(and(eq(lines.projectId, projectId), inArray(lines.id, touched)))
    .orderBy(asc(scenes.position), asc(scenes.id), asc(lines.position), asc(lines.id))
    .offset(from)
    .limit(to - from);
}

/** The ids of the lines the version touches in the language: a query for a part of another. */
function touchedIds(db: Database | Transaction, { projectId, language }: Asked, version: number) {
  return db
    .select({ lineId: factChangeLines.lineId })
    .from(factChangeLines)
    .innerJoin(factChanges, eq(factChanges.id, factChangeLines.changeId))
    .where(
      and(
        eq(factChangeLines.projectId, projectId),
        eq(factChangeLines.language, language),
        eq(factChanges.version, version),
      ),
    );
}

/** One snapshot for the reads: a change or a translation between two of them would not fit. */
function inOneSnapshot<Read>(
  db: Database,
  read: (transaction: Transaction) => Promise<Read>,
): Promise<Read> {
  return db.transaction(read, { isolationLevel: 'repeatable read', accessMode: 'read only' });
}

/**
 * Whether the line has a translation made by the facts from before the version. One that names no
 * version of the facts was made while they were not kept here: before any version.
 */
function isWaitingFor(version: number | AnyColumn) {
  const madeBy = sql`coalesce(${lineTranslations.factsVersion}, 0)`;
  return sql<boolean>`(${lineTranslations.text} is not null and ${madeBy} < ${version})`;
}

/** The lines each version touches in the language, or the one version alone. */
async function countLines(
  transaction: Transaction,
  { projectId, language }: Asked,
  version?: number,
): Promise<Map<number, Counts>> {
  // Two rows of one version can touch one line: each number is of lines, not of rows.
  const { lineId } = factChangeLines;
  const waits = isWaitingFor(factChanges.version);
  const counted = await transaction
    .select({
      version: factChanges.version,
      lines: countDistinct(lineId),
      waiting: sql`count(distinct ${lineId}) filter (where ${waits})`.mapWith(Number),
      waitingKept:
        sql`count(distinct ${lineId}) filter (where ${waits} and ${lineTranslations.lastChangedBy} <> 'model')`.mapWith(
          Number,
        ),
    })
    .from(factChangeLines)
    .innerJoin(factChanges, eq(factChanges.id, factChangeLines.changeId))
    .leftJoin(
      lineTranslations,
      and(eq(lineTranslations.lineId, lineId), eq(lineTranslations.language, language)),
    )
    .where(
      and(
        eq(factChangeLines.projectId, projectId),
        eq(factChangeLines.language, language),
        version === undefined ? undefined : eq(factChanges.version, version),
      ),
    )
    .groupBy(factChanges.version);
  return new Map(counted.map(({ version: made, ...counts }) => [made, counts]));
}

/**
 * How many of the change's lines hold a title that several characters bear in the line's scene:
 * the changed term, or one the changed character bears. The title and who bears it are told as the
 * facts have them now, not as they were at the change.
 */
async function countSeveralBearers(
  transaction: Transaction,
  asked: Asked,
  { version, rows }: ChangeView,
): Promise<number> {
  const { projectId } = asked;
  const factIds = rows.map(({ factId }) => factId);
  const titles = await readTitlesOf(transaction, projectId, factIds);
  const shared = titles.filter(({ bearers }) => bearers.length > 1);
  if (shared.length === 0) {
    return 0;
  }
  const sceneOrder = await readSceneOrder(transaction, projectId);
  const wordsOf = await readTermWords(transaction, projectId);
  const touched = inArray(lines.id, touchedIds(transaction, asked, version));
  const ofChange = await touchLinesOf(transaction, and(eq(lines.projectId, projectId), touched));
  const held = shared.map((title) => {
    const holds: Touch = { by: 'term', ...wordsOf(title.id) };
    return { title, holds };
  });
  const isOfSeveral = (line: TouchLine) =>
    held.some(
      ({ title, holds }) =>
        bearersAt(title, line.sceneId, sceneOrder).length > 1 && isTouched(line, [holds]),
    );
  return ofChange.filter(isOfSeveral).length;
}

/** The rows of the versions that the language shows, the newest version's first. */
async function readRows(
  transaction: Transaction,
  { projectId, language }: Asked,
  versions: readonly number[],
): Promise<StoredRow[]> {
  const voices = alias(characters, 'voices');
  const rows = await transaction
    .select({
      changeId: factChanges.id,
      version: factChanges.version,
      at: factChanges.createdAt,
      changedBy: factChanges.changedBy,
      factId: factChanges.factId,
      fact: facts.kind,
      original: sql<string | null>`coalesce(${characters.sourceName}, ${terms.source},
        ${voices.sourceName}, ${scenes.givenTitle}, ${scenes.title}, ${scenes.key})`,
      lineKind: addresses.lineKind,
      sceneId: sceneNarrators.sceneId,
      language: factChanges.language,
      before: factChanges.before,
      after: factChanges.after,
    })
    .from(factChanges)
    .innerJoin(facts, eq(facts.id, factChanges.factId))
    .leftJoin(characters, eq(characters.id, factChanges.factId))
    .leftJoin(terms, eq(terms.id, factChanges.factId))
    .leftJoin(addresses, eq(addresses.id, factChanges.factId))
    .leftJoin(voices, eq(voices.id, addresses.speakerId))
    .leftJoin(sceneNarrators, eq(sceneNarrators.id, factChanges.factId))
    .leftJoin(scenes, eq(scenes.id, sceneNarrators.sceneId))
    .where(
      and(
        eq(factChanges.projectId, projectId),
        inArray(factChanges.version, [...versions]),
        or(isNull(factChanges.language), eq(factChanges.language, language)),
      ),
    )
    .orderBy(desc(factChanges.version), sql`${factChanges.language} nulls first`);
  return rows.map(({ original, lineKind, ...row }) => ({
    ...row,
    label: labelOf(original, lineKind),
  }));
}

function labelOf(
  original: string | null,
  lineKind: typeof addresses.$inferSelect.lineKind,
): ChangedRow['label'] {
  if (original !== null) {
    return original;
  }
  if (lineKind !== null) {
    return { lineKind };
  }
  throw new Error('a changed fact has no name in the original and no kind of lines');
}

/** The versions of the rows in their order, each with its rows and its lines counted. */
function viewsOf(rows: readonly StoredRow[], counted: ReadonlyMap<number, Counts>): ChangeView[] {
  const views = new Map<number, ChangeView>();
  for (const { version, at, changedBy, ...row } of rows) {
    const view = views.get(version);
    if (view === undefined) {
      const counts = counted.get(version) ?? NO_LINES;
      views.set(version, { version, at, changedBy, rows: [row], ...counts });
    } else {
      view.rows.push(row);
    }
  }
  return [...views.values()];
}
