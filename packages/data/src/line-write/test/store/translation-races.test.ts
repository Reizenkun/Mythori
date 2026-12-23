import type { LineIssueCode } from '@mythori/shared/types/project/projects-api.ts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { lines } from '../../../database/index.ts';
import type { TestDatabase } from '../../../test-database/index.ts';
import {
  HELD_TEST_TIMEOUT_MS,
  heldLock,
  openTestDatabase,
  TEST_DATABASE_TIMEOUT_MS,
  untilWaiting,
} from '../../../test-database/index.ts';
import { writeTranslation, writeTranslationIn } from '../../store/translation.ts';
import type { TranslationWrite, VersionSource } from '../../types/translation.ts';
import {
  expectWritten,
  FACTS_VERSION,
  humanWrite,
  LANGUAGE,
  modelWrite,
  newLine,
  newLineProject,
  rowsOf,
  seedVersions,
  setFactsVersion,
  wordWrite,
} from './line-rows.ts';

let database: TestDatabase | undefined;
let db: Database;
let userId: string;
let workspaceId: string;
let project: Awaited<ReturnType<typeof newLineProject>>;

beforeAll(async () => {
  database = await openTestDatabase();
  ({ db, userId, workspaceId } = database);
  project = await newLineProject(database, workspaceId);
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

/** A line whose one translation is a model's. */
async function modelsLine(): Promise<string> {
  const lineId = await newLine(db, project);
  const line = { projectId: project.projectId, lineId, language: LANGUAGE };
  await seedVersions({ db, userId }, line, [{ changedBy: 'model' }]);
  return lineId;
}

/**
 * Two writes of one line at once, both made from the translation it has now: the first is written
 * and not committed while the second comes, waits for the line, and goes on after the commit.
 * Checks that the line holds the first one's text and no other; gives what the second was told.
 */
async function secondOf(first: TranslationWrite, second: TranslationWrite, firstSeq: number) {
  const before = await rowsOf(db, first.lineId);
  const held = heldLock(db, (transaction) => writeTranslationIn(transaction, first));
  let waiting: ReturnType<typeof writeTranslation> | undefined;
  try {
    expect(await held.locked).toMatchObject({ kind: 'written', seq: firstSeq });
    waiting = writeTranslation(db, second);
    await untilWaiting(held, waiting);
    held.release();
    await held.done;
    const outcome = await waiting;
    expectWritten(before, await rowsOf(db, first.lineId), first, firstSeq);
    return outcome;
  } finally {
    held.release();
    await Promise.allSettled([held.done, waiting]);
  }
}

describe('two writes of one line at once', { timeout: HELD_TEST_TIMEOUT_MS }, () => {
  test("over a model's translation: a model that waited for a human leaves his text", async () => {
    const lineId = await modelsLine();
    const [human, model] = [humanWrite(project, userId, lineId, 1), modelWrite(project, lineId, 1)];
    expect(await secondOf(human, model, 2)).toEqual({ kind: 'refused', reason: 'human_line' });
  });

  test("over a model's translation: a human who waited for a model did not see its text", async () => {
    const lineId = await modelsLine();
    const [human, model] = [humanWrite(project, userId, lineId, 1), modelWrite(project, lineId, 1)];
    expect(await secondOf(model, human, 2)).toEqual({ kind: 'refused', reason: 'stale' });
  });

  test('of a line with no translation: a model that waited for a human leaves his text', async () => {
    const lineId = await newLine(db, project);
    const [human, model] = [
      humanWrite(project, userId, lineId, null),
      modelWrite(project, lineId, null),
    ];
    expect(await secondOf(human, model, 1)).toEqual({ kind: 'refused', reason: 'human_line' });
  });

  test('of a line with no translation: a human who waited for a model did not see its text', async () => {
    const lineId = await newLine(db, project);
    const [human, model] = [
      humanWrite(project, userId, lineId, null),
      modelWrite(project, lineId, null),
    ];
    expect(await secondOf(model, human, 1)).toEqual({ kind: 'refused', reason: 'stale' });
  });
});

test("a human's write that waited for its line keeps the facts version of after the wait", {
  timeout: HELD_TEST_TIMEOUT_MS,
}, async () => {
  const own = await newLineProject({ db, userId }, workspaceId);
  const lineId = await newLine(db, own);
  const write = humanWrite(own, userId, lineId, null);
  const before = await rowsOf(db, lineId);
  const held = heldLock(db, async (transaction) => {
    await transaction.select().from(lines).where(eq(lines.id, lineId)).for('update');
    // Raised before the write comes: its wait for the line has a limit of its own.
    await setFactsVersion(transaction, own.projectId, FACTS_VERSION + 1);
  });
  let waiting: ReturnType<typeof writeTranslation> | undefined;
  try {
    await held.locked;
    waiting = writeTranslation(db, write);
    await untilWaiting(held, waiting);
    held.release();
    expect(await waiting).toMatchObject({ kind: 'written', seq: 1 });
    expectWritten(before, await rowsOf(db, lineId), write, 1, FACTS_VERSION + 1);
  } finally {
    held.release();
    await Promise.allSettled([held.done, waiting]);
  }
});

/**
 * What the write is told when the caller changes it while it waits for its line. Checks that no
 * row of the line changed.
 */
async function outcomeWhenChanged(write: TranslationWrite, change: () => void) {
  const { lineId } = write;
  const before = await rowsOf(db, lineId);
  const held = heldLock(db, async (transaction) => {
    await transaction.select().from(lines).where(eq(lines.id, lineId)).for('update');
  });
  let waiting: ReturnType<typeof writeTranslation> | undefined;
  try {
    await held.locked;
    waiting = writeTranslation(db, write);
    await untilWaiting(held, waiting);
    change();
    held.release();
    const outcome = await waiting;
    expect(await rowsOf(db, lineId)).toEqual(before);
    return outcome;
  } finally {
    held.release();
    await Promise.allSettled([held.done, waiting]);
  }
}

describe('what the caller adds while the write waits for its line', {
  timeout: HELD_TEST_TIMEOUT_MS,
}, () => {
  test("the human's consent to replace his line gives the write none", async () => {
    const lineId = await newLine(db, project);
    const line = { projectId: project.projectId, lineId, language: LANGUAGE };
    await seedVersions({ db, userId }, line, [{ changedBy: 'human' }]);
    const write = wordWrite(project, userId, lineId, 1);
    const outcome = await outcomeWhenChanged(write, () => {
      Object.assign(write.source, { replacesHumanLine: true });
    });
    expect(outcome).toEqual({ kind: 'refused', reason: 'human_line' });
    // The same write with the consent in it from the start is made.
    expect(await writeTranslation(db, write)).toMatchObject({ kind: 'written', seq: 2 });
  });

  test('a check the human would keep his text against refuses it all the same', async () => {
    const lineId = await modelsLine();
    const keptAgainst: LineIssueCode[] = [];
    const source: VersionSource = { changedBy: 'human', authorId: userId, keptAgainst };
    const write = humanWrite(project, userId, lineId, 1, { text: '집에 帰る', source });
    const outcome = await outcomeWhenChanged(write, () => {
      keptAgainst.push('line.source_left');
    });
    const issues = [{ code: 'line.source_left', found: '帰' }];
    expect(outcome).toEqual({ kind: 'refused', reason: 'checks_refused', issues });
    // The same write with the check in it from the start is made.
    expect(await writeTranslation(db, write)).toMatchObject({ kind: 'written', seq: 2 });
  });
});
