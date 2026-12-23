import { randomUUIDv7 } from 'node:crypto';
import { translationText } from '@mythori/shared/schemas/project/projects.ts';
import type { LineIssue } from '@mythori/shared/types/project/projects-api.ts';
import { and, eq, sql } from 'drizzle-orm';
import type { Database, Transaction } from '../../database/index.ts';
import {
  lines,
  lineTranslations,
  lineTranslationVersions,
  projectLanguages,
  projects,
} from '../../database/index.ts';
import { isLockTimeout } from '../tools/lock-timeout.ts';
import { refusingIssues } from '../tools/refusing-checks.ts';
import type {
  TranslationRefusal,
  TranslationWrite,
  TranslationWritten,
  VersionSource,
} from '../types/translation.ts';

/**
 * How long a write waits for a lock another transaction holds, before it gives up with
 * PostgreSQL's error 55P03. Without a limit, a transaction that holds the line and never ends
 * would hold the write for ever, with nothing on the screen.
 */
const LINE_LOCK_WAIT_LIMIT_MS = 5000;

/** The number of a line's first translation in a language. */
const FIRST_SEQ = 1;

type Line = Pick<
  typeof lines.$inferSelect,
  'sceneId' | 'source' | 'tokens' | 'sourceRevision' | 'notTranslatedReason' | 'removedInVersionId'
>;
type Current = Pick<typeof lineTranslations.$inferSelect, 'currentSeq' | 'lastChangedBy'>;
/** What the version to write has beside what was asked. */
type Numbers = Pick<typeof lineTranslationVersions.$inferInsert, 'seq' | 'factsVersion'>;
/** A refusal that needs no more words than its reason. */
type PlainRefusal = Exclude<TranslationRefusal, 'checks_refused'>;

/**
 * Writes the translation in a transaction of its own: see writeTranslationIn. A lock not had in
 * time is an answer here, `line_busy`; every other error passes as it came.
 */
export async function writeTranslation(
  db: Database,
  write: TranslationWrite,
): Promise<TranslationWritten | { kind: 'refused'; reason: 'line_busy' }> {
  // Copied here too: a caller that changes its write while a connection is waited for changes
  // nothing.
  const asked = structuredClone(write);
  try {
    return await db.transaction((transaction) => writeTranslationIn(transaction, asked));
  } catch (error) {
    if (isLockTimeout(error)) {
      return { kind: 'refused', reason: 'line_busy' };
    }
    throw error;
  }
}

/**
 * Writes a new version of the line's translation and makes it the current one. Every translation
 * is written here, but for the history a project is imported with.
 *
 * A model never replaces a translation whose last change is a human's or was made on a human's
 * word, whatever version it expected; the program on a human's word does so only with his consent
 * to it. Each replaces only the translation it was made from.
 *
 * A text the checks refuse is written by nobody but the human who typed it and keeps it against
 * those checks.
 *
 * Each wait for a lock is limited from here to the end of the transaction, the caller's own later
 * statements included: the limit is not put back. A lock not had in time, like every error,
 * passes as it came and leaves the transaction aborted: the caller can only roll it back.
 */
export async function writeTranslationIn(
  transaction: Transaction,
  write: TranslationWrite,
): Promise<TranslationWritten> {
  // Copied before any wait: a caller that changes its write meanwhile changes nothing here.
  const asked = structuredClone(write);
  if (!translationText.safeParse(asked.text).success) {
    return refused('text_refused');
  }
  // The command refuses a bound parameter: its text is built from the constant alone.
  await transaction.execute(sql.raw(`set local lock_timeout = ${LINE_LOCK_WAIT_LIMIT_MS}`));
  const line = await lockLine(transaction, asked);
  if (line === undefined) {
    return refused('not_found');
  }
  const sourceLanguage = await sourceLanguageOf(transaction, asked);
  if (sourceLanguage === undefined) {
    return refused('language_not_in_project');
  }
  const lineRefusal = refusalByLine(line, asked);
  if (lineRefusal !== null) {
    return refused(lineRefusal);
  }
  // Read only now, under the line's lock: before it, a write still on its way would not be seen.
  const current = await readCurrent(transaction, asked);
  const currentRefusal = refusalByCurrent(current, asked);
  if (currentRefusal !== null) {
    return refused(currentRefusal);
  }
  const issues = issuesOf(asked, line, sourceLanguage);
  if (issues.length > 0) {
    return { kind: 'refused', reason: 'checks_refused', issues };
  }
  const seq = current === undefined ? FIRST_SEQ : current.currentSeq + 1;
  const numbers = { seq, factsVersion: await factsVersionOf(transaction, asked) };
  await insertVersion(transaction, asked, numbers);
  await setCurrent(transaction, asked, numbers);
  return { kind: 'written', seq, sceneId: line.sceneId };
}

function refused(reason: PlainRefusal): TranslationWritten {
  return { kind: 'refused', reason };
}

/** The project's line, locked until the transaction ends: two writes of one line take turns. */
async function lockLine(
  transaction: Transaction,
  { projectId, lineId }: TranslationWrite,
): Promise<Line | undefined> {
  const [line] = await transaction
    .select({
      sceneId: lines.sceneId,
      source: lines.source,
      tokens: lines.tokens,
      sourceRevision: lines.sourceRevision,
      notTranslatedReason: lines.notTranslatedReason,
      removedInVersionId: lines.removedInVersionId,
    })
    .from(lines)
    .where(and(eq(lines.projectId, projectId), eq(lines.id, lineId)))
    .for('update');
  return line;
}

/** The original's language; undefined when the project is not translated into the write's. */
async function sourceLanguageOf(
  transaction: Transaction,
  { projectId, language }: TranslationWrite,
): Promise<string | undefined> {
  const [found] = await transaction
    .select({ sourceLanguage: projects.sourceLanguage })
    .from(projectLanguages)
    .innerJoin(projects, eq(projects.id, projectLanguages.projectId))
    .where(and(eq(projectLanguages.projectId, projectId), eq(projectLanguages.language, language)));
  return found?.sourceLanguage;
}

/** Why the line takes no such translation; null when it does. */
function refusalByLine(line: Line, { expected }: TranslationWrite): PlainRefusal | null {
  if (line.removedInVersionId !== null) {
    return 'removed';
  }
  if (line.notTranslatedReason !== null) {
    return 'closed_for_translation';
  }
  return line.sourceRevision === expected.sourceRevision ? null : 'original_changed';
}

/** The translation the line has now in the write's language. */
async function readCurrent(
  transaction: Transaction,
  { lineId, language }: TranslationWrite,
): Promise<Current | undefined> {
  const [current] = await transaction
    .select({
      currentSeq: lineTranslations.currentSeq,
      lastChangedBy: lineTranslations.lastChangedBy,
    })
    .from(lineTranslations)
    .where(and(eq(lineTranslations.lineId, lineId), eq(lineTranslations.language, language)));
  return current;
}

/** Why the write may not replace the translation the line has now; null when it may. */
function refusalByCurrent(
  current: Current | undefined,
  { expected, source }: TranslationWrite,
): PlainRefusal | null {
  // Before the look at the version: a model that saw the human's text may not replace it either.
  const isHumans = current !== undefined && current.lastChangedBy !== 'model';
  if (isHumans && !mayReplaceHumans(source)) {
    return 'human_line';
  }
  const seq = current?.currentSeq ?? null;
  return seq === expected.seq ? null : 'stale';
}

/** Whether the source may replace what a human, or the program on his word, changed last. */
function mayReplaceHumans(source: VersionSource): boolean {
  switch (source.changedBy) {
    case 'model':
      return false;
    case 'on_human_word':
      return source.replacesHumanLine;
    case 'human':
      return true;
    default:
      return source satisfies never;
  }
}

/** What the checks refuse the text for, but for what its human keeps it against. */
function issuesOf(
  { text, language, source }: TranslationWrite,
  { source: original, tokens }: Line,
  sourceLanguage: string,
): LineIssue[] {
  const issues = refusingIssues({ text, source: original, tokens, sourceLanguage, language });
  const kept = source.changedBy === 'human' ? (source.keptAgainst ?? []) : [];
  return issues.filter(({ code }) => !kept.includes(code));
}

/**
 * The version of the project's facts the text was made by. The source names it; for a human's own
 * text it is the present one, read only now, after the wait for the line.
 */
async function factsVersionOf(
  transaction: Transaction,
  { projectId, source }: TranslationWrite,
): Promise<number> {
  if (source.changedBy !== 'human') {
    return source.factsVersion;
  }
  const [project] = await transaction
    .select({ factsVersion: projects.factsVersion })
    .from(projects)
    .where(eq(projects.id, projectId));
  if (project === undefined) {
    throw new Error('the project of a locked line was not found');
  }
  return project.factsVersion;
}

async function insertVersion(
  transaction: Transaction,
  { projectId, lineId, language, text, expected, source }: TranslationWrite,
  numbers: Numbers,
): Promise<void> {
  await transaction.insert(lineTranslationVersions).values({
    id: randomUUIDv7(),
    projectId,
    lineId,
    language,
    ...numbers,
    text,
    changedBy: source.changedBy,
    authorId: source.changedBy === 'model' ? null : source.authorId,
    modelId: source.changedBy === 'human' ? null : source.modelId,
    jobId: source.changedBy === 'human' ? null : source.jobId,
    // The line's own number: a write that expected another one was refused.
    sourceRevision: expected.sourceRevision,
  });
}

/** Makes the version just written the line's current translation in its language. */
async function setCurrent(
  transaction: Transaction,
  { projectId, lineId, language, text, expected, source }: TranslationWrite,
  { seq, factsVersion }: Numbers,
): Promise<void> {
  const translation = {
    text,
    currentSeq: seq,
    lastChangedBy: source.changedBy,
    sourceRevision: expected.sourceRevision,
    factsVersion,
  };
  if (seq === FIRST_SEQ) {
    // A plain insert: a row that is there all the same fails the write and is never replaced.
    await transaction
      .insert(lineTranslations)
      .values({ projectId, lineId, language, ...translation });
    return;
  }
  await transaction
    .update(lineTranslations)
    .set({ ...translation, updatedAt: sql`now()` })
    .where(and(eq(lineTranslations.lineId, lineId), eq(lineTranslations.language, language)));
}
