import { randomUUIDv7 } from 'node:crypto';
import { TRANSLATION_MAX_CHARACTERS } from '@mythori/shared/schemas/project/projects.ts';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Database, Transaction } from '../../../database/index.ts';
import { databaseOn, lines, ownConnection, projectLanguages } from '../../../database/index.ts';
import type { TestDatabase } from '../../../test-database/index.ts';
import {
  HELD_TEST_TIMEOUT_MS,
  heldLock,
  openTestDatabase,
  TEST_DATABASE_TIMEOUT_MS,
} from '../../../test-database/index.ts';
import { writeTranslation, writeTranslationIn } from '../../store/translation.ts';
import { isLockTimeout } from '../../tools/lock-timeout.ts';
import type { TranslationWrite } from '../../types/translation.ts';
import {
  expectWritten,
  FACTS_VERSION,
  humanWrite,
  LANGUAGE,
  modelWrite,
  newLine,
  newLineProject,
  OTHER_LANGUAGE,
  rowsOf,
  SOURCE_REVISION,
  seedVersions,
  setFactsVersion,
} from './line-rows.ts';

type Project = Awaited<ReturnType<typeof newLineProject>>;
type Writer = 'model' | 'human';

const LONE_HIGH_SURROGATE = 'text \uD83D';
const LONE_LOW_SURROGATE = '\uDE00 text';

let database: TestDatabase | undefined;
let db: Database;
let userId: string;
let workspaceId: string;
let project: Project;
let otherProject: Project;

beforeAll(async () => {
  database = await openTestDatabase();
  ({ db, userId, workspaceId } = database);
  project = await newLineProject(database, workspaceId);
  otherProject = await newLineProject(database, workspaceId);
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

function writeOf(
  writer: Writer,
  lineId: string,
  seq: number | null,
  values: Partial<TranslationWrite> = {},
): TranslationWrite {
  return writer === 'model'
    ? modelWrite(project, lineId, seq, values)
    : humanWrite(project, userId, lineId, seq, values);
}

/** A line of the project whose translation had the versions, each by the one named. */
async function lineBy(
  versions: Parameters<typeof seedVersions>[2],
  values: Partial<typeof lines.$inferInsert> = {},
): Promise<string> {
  const lineId = await newLine(db, project, values);
  await seed(lineId, LANGUAGE, versions);
  return lineId;
}

function seed(
  lineId: string,
  language: string,
  versions: Parameters<typeof seedVersions>[2],
): Promise<void> {
  return seedVersions({ db, userId }, { projectId: project.projectId, lineId, language }, versions);
}

/** Makes the write and checks that it was written, as the version of the number. */
async function written(write: TranslationWrite, seq: number): Promise<void> {
  const before = await rowsOf(db, write.lineId);
  const { sceneId } = project;
  expect(await writeTranslation(db, write)).toEqual({ kind: 'written', seq, sceneId });
  expectWritten(before, await rowsOf(db, write.lineId), write, seq);
}

/** Makes the write and checks that it was refused for the reason, and that no row changed. */
async function refused(write: TranslationWrite, reason: string): Promise<void> {
  const before = await rowsOf(db, write.lineId);
  expect(await writeTranslation(db, write)).toEqual({ kind: 'refused', reason });
  expect(await rowsOf(db, write.lineId)).toEqual(before);
}

describe('an ordinary write', () => {
  test("a model's first translation of a line is its version 1", async () => {
    await written(modelWrite(project, await newLine(db, project), null), 1);
  });

  test("a model replaces a model's translation", async () => {
    const lineId = await lineBy([{ changedBy: 'model' }]);
    await written(modelWrite(project, lineId, 1), 2);
  });

  test("a human replaces a model's translation: the version names him, no model and no job", async () => {
    const lineId = await lineBy([{ changedBy: 'model' }]);
    await written(humanWrite(project, userId, lineId, 1), 2);
  });

  test("a human replaces a human's translation", async () => {
    const lineId = await lineBy([{ changedBy: 'model' }, { changedBy: 'human' }]);
    await written(humanWrite(project, userId, lineId, 2), 3);
  });

  test('a model that its service did not name is written as none', async () => {
    const { jobId } = project;
    const named = { jobId, factsVersion: FACTS_VERSION };
    const source = { changedBy: 'model', modelId: null, ...named } as const;
    await written(modelWrite(project, await newLine(db, project), null, { source }), 1);
  });

  test("an imported translation of an unknown original is replaced, with the line's own original named", async () => {
    const lineId = await lineBy([{ changedBy: 'model', sourceRevision: null }]);
    await written(modelWrite(project, lineId, 1), 2);
  });
});

describe('the version of the facts a translation keeps', () => {
  test('is the one the model names, though the facts were changed since', async () => {
    const own = await newLineProject({ db, userId }, workspaceId);
    const write = modelWrite(own, await newLine(db, own), null);
    await setFactsVersion(db, own.projectId, FACTS_VERSION + 1);
    const before = await rowsOf(db, write.lineId);
    expect(await writeTranslation(db, write)).toMatchObject({ kind: 'written', seq: 1 });
    expectWritten(before, await rowsOf(db, write.lineId), write, 1);
  });

  test("is the project's present one at each of a human's writes, 0 before its first fact", async () => {
    const own = await newLineProject({ db, userId }, workspaceId);
    const lineId = await newLine(db, own);
    let seen: number | null = null;
    for (const factsVersion of [0, 1, 2]) {
      await setFactsVersion(db, own.projectId, factsVersion);
      const write = humanWrite(own, userId, lineId, seen);
      const before = await rowsOf(db, lineId);
      const seq: number = (seen ?? 0) + 1;
      expect(await writeTranslation(db, write)).toMatchObject({ kind: 'written', seq });
      expectWritten(before, await rowsOf(db, lineId), write, seq, factsVersion);
      seen = seq;
    }
  });
});

describe('a model never replaces what a human left', () => {
  test('a translation a human wrote through the same writer', async () => {
    const lineId = await newLine(db, project);
    await written(modelWrite(project, lineId, null), 1);
    await written(humanWrite(project, userId, lineId, 1), 2);
    await refused(modelWrite(project, lineId, 2), 'human_line');
  });

  test("a translation made on a human's word", async () => {
    const lineId = await lineBy([{ changedBy: 'model' }, { changedBy: 'on_human_word' }]);
    await refused(modelWrite(project, lineId, 2), 'human_line');
  });

  test('a translation a human cleared', async () => {
    const lineId = await lineBy([{ changedBy: 'model' }, { changedBy: 'human', text: null }]);
    await refused(modelWrite(project, lineId, 2), 'human_line');
  });

  test('a write that expected another version is told of the human, not of the version', async () => {
    const lineId = await lineBy([{ changedBy: 'model' }, { changedBy: 'human' }]);
    for (const seq of [null, 1, 3]) {
      await refused(modelWrite(project, lineId, seq), 'human_line');
    }
  });

  test('the last change alone counts: a model replaces a model that came after a human', async () => {
    const lineId = await lineBy([
      { changedBy: 'model' },
      { changedBy: 'human' },
      { changedBy: 'model' },
    ]);
    await written(modelWrite(project, lineId, 3), 4);
  });

  test("a line's languages are apart: each write reads and changes its own alone", async () => {
    const lineId = await lineBy([{ changedBy: 'model' }, { changedBy: 'human' }]);
    await seed(lineId, OTHER_LANGUAGE, [{ changedBy: 'human' }, { changedBy: 'model' }]);
    await written(modelWrite(project, lineId, 2, { language: OTHER_LANGUAGE }), 3);
    await refused(modelWrite(project, lineId, 2), 'human_line');
    await written(humanWrite(project, userId, lineId, 2), 3);
  });
});

describe('a refused write leaves every row of the line as it was', () => {
  test.each<[Writer, Writer]>([
    ['model', 'model'],
    ['human', 'model'],
    ['human', 'human'],
  ])("a %s that saw another version of a %s's translation", async (writer, last) => {
    const lineId = await lineBy([{ changedBy: 'model' }, { changedBy: last }]);
    for (const seq of [1, 3]) {
      await refused(writeOf(writer, lineId, seq), 'stale');
    }
  });

  test.each<[Writer, Writer]>([
    ['model', 'model'],
    ['human', 'model'],
    ['human', 'human'],
  ])("a %s that saw no translation where a %s's is", async (writer, last) => {
    await refused(writeOf(writer, await lineBy([{ changedBy: last }]), null), 'stale');
  });

  test.each<Writer>(['model', 'human'])(
    'a %s that saw a translation where there is none',
    async (writer) => {
      await refused(writeOf(writer, await newLine(db, project), 1), 'stale');
    },
  );

  test.each<Writer>(['model', 'human'])('a %s that saw another original', async (writer) => {
    const lineId = await lineBy([{ changedBy: 'model' }]);
    for (const sourceRevision of [SOURCE_REVISION - 1, SOURCE_REVISION + 1]) {
      const expected = { seq: 1, sourceRevision };
      await refused(writeOf(writer, lineId, 1, { expected }), 'original_changed');
    }
  });

  test.each<Writer>(['model', 'human'])(
    'a %s and a line that is not translated',
    async (writer) => {
      const versions = [{ changedBy: 'model' }] as const;
      const removed = await lineBy(versions, { removedInVersionId: project.versionId });
      await refused(writeOf(writer, removed, 1), 'removed');
      const closed = await lineBy(versions, { notTranslatedReason: 'a name of a file' });
      await refused(writeOf(writer, closed, 1), 'closed_for_translation');
    },
  );

  test('a line that is not there', async () => {
    await refused(modelWrite(project, randomUUIDv7(), null), 'not_found');
  });

  test('a line of another project', async () => {
    const lineId = await newLine(db, otherProject);
    await refused(modelWrite(project, lineId, null), 'not_found');
  });

  test('a language the project is not translated into', async () => {
    const lineId = await lineBy([{ changedBy: 'model' }]);
    await refused(modelWrite(project, lineId, null, { language: 'de' }), 'language_not_in_project');
  });
});

describe('the text of a write', () => {
  /** A transaction no statement can be sent through. */
  const untouchable = new Proxy(
    {},
    {
      get: () => {
        throw new Error('the database was asked');
      },
    },
  ) as Transaction;

  test.each<[string, string]>([
    ['no character', ''],
    ['spaces only', ' \u3000\n'],
    ['a null character', 'text\u0000'],
    ['a lone high surrogate', LONE_HIGH_SURROGATE],
    ['a lone low surrogate', LONE_LOW_SURROGATE],
    ['one character too many', 'a'.repeat(TRANSLATION_MAX_CHARACTERS + 1)],
  ])('with %s is refused before the database is asked', async (_, text) => {
    const write = modelWrite(project, randomUUIDv7(), null, { text });
    const refusal = { kind: 'refused', reason: 'text_refused' };
    expect(await writeTranslationIn(untouchable, write)).toEqual(refusal);
  });

  test('of the longest length is written', async () => {
    const text = 'a'.repeat(TRANSLATION_MAX_CHARACTERS);
    await written(modelWrite(project, await newLine(db, project), null, { text }), 1);
  });
});

describe("the caller's transaction and the caller's write", () => {
  test('nothing stays when the transaction fails after the write', async () => {
    const lineId = await lineBy([{ changedBy: 'model' }]);
    const before = await rowsOf(db, lineId);
    const reason = new Error('the caller gave up');
    const writing = db.transaction(async (transaction) => {
      const outcome = await writeTranslationIn(transaction, modelWrite(project, lineId, 1));
      expect(outcome.kind).toBe('written');
      throw reason;
    });
    await expect(writing).rejects.toBe(reason);
    expect(await rowsOf(db, lineId)).toEqual(before);
  });

  /** Each begins the write and changes what it was given while the write is on its way. */
  test.each<[string, (write: TranslationWrite) => Promise<unknown>]>([
    [
      'in a transaction of its own',
      (write) => {
        const writing = writeTranslation(db, write);
        spoil(write);
        return writing;
      },
    ],
    [
      "in the caller's transaction",
      (write) =>
        db.transaction((transaction) => {
          const writing = writeTranslationIn(transaction, write);
          spoil(write);
          return writing;
        }),
    ],
  ])('%s, what was given is written, though the caller changes it meanwhile', async (_, start) => {
    const lineId = await lineBy([{ changedBy: 'model' }]);
    const before = await rowsOf(db, lineId);
    const given = modelWrite(project, lineId, 1);
    const asked = structuredClone(given);
    expect(await start(given)).toMatchObject({ kind: 'written', seq: 2 });
    expect(given).not.toEqual(asked);
    expectWritten(before, await rowsOf(db, lineId), asked, 2);
  });

  test('an error that is no wait for a lock comes out as the same value', async () => {
    const marker = { code: '23505' };
    const failing = { transaction: () => Promise.reject(marker) } as unknown as Database;
    const writing = writeTranslation(failing, modelWrite(project, randomUUIDv7(), null));
    await expect(writing).rejects.toBe(marker);
  });
});

/** Changes every field of the write in place, those inside its objects too. */
function spoil(write: TranslationWrite): void {
  Object.assign(write.expected, { seq: 7, sourceRevision: 7 });
  Object.assign(write.source, { changedBy: 'human', authorId: randomUUIDv7(), modelId: 'other' });
  Object.assign(write.source, { factsVersion: 7 });
  Object.assign(write, { projectId: randomUUIDv7(), lineId: randomUUIDv7() });
  Object.assign(write, { language: OTHER_LANGUAGE, text: 'changed' });
}

describe('the limit of a wait for a lock', () => {
  test('is in effect for the rest of the transaction after a write', async () => {
    const lineId = await newLine(db, project);
    const shown = await db.transaction(async (transaction) => {
      await writeTranslationIn(transaction, modelWrite(project, lineId, null));
      const result = await transaction.execute<{ value: string }>(
        sql`select current_setting('lock_timeout') as value`,
      );
      return result.rows[0]?.value;
    });
    expect(shown).toBe('5s');
  });

  test("is the transaction's own: the session keeps the limit it had", async () => {
    const lineId = await newLine(db, project);
    const client = await ownConnection(db);
    try {
      const session = databaseOn(client);
      const limitOf = async () => {
        const result = await session.execute<{ lock_timeout: string }>(sql`show lock_timeout`);
        return result.rows[0]?.lock_timeout;
      };
      await session.execute(sql`set lock_timeout = '1234ms'`);
      const write = modelWrite(project, lineId, null);
      expect(await writeTranslation(session, write)).toMatchObject({ kind: 'written' });
      expect(await limitOf()).toBe('1234ms');
      expect(await writeTranslation(session, write)).toMatchObject({ kind: 'refused' });
      expect(await limitOf()).toBe('1234ms');
    } finally {
      // Closed and not given back: the limit set above is the session's.
      client.release(true);
    }
  });

  test('ends the wait for a line another transaction holds', {
    timeout: HELD_TEST_TIMEOUT_MS,
  }, async () => {
    const lineId = await lineBy([{ changedBy: 'model' }]);
    await whileLineHeld(lineId, async () => {
      await refused(humanWrite(project, userId, lineId, 1), 'line_busy');
    });
  });

  test("in the caller's transaction, the database's own error says so", {
    timeout: HELD_TEST_TIMEOUT_MS,
  }, async () => {
    const lineId = await lineBy([{ changedBy: 'model' }]);
    const before = await rowsOf(db, lineId);
    await whileLineHeld(lineId, async () => {
      const outcome = await db
        .transaction((transaction) =>
          writeTranslationIn(transaction, humanWrite(project, userId, lineId, 1)),
        )
        .catch((error: unknown) => ({ isLockTimeout: isLockTimeout(error) }));
      expect(outcome).toEqual({ isLockTimeout: true });
    });
    expect(await rowsOf(db, lineId)).toEqual(before);
  });

  test("covers the locks the write's own rows wait for", {
    timeout: HELD_TEST_TIMEOUT_MS,
  }, async () => {
    const lineId = await lineBy([{ changedBy: 'model' }]);
    const isHeld = and(
      eq(projectLanguages.projectId, project.projectId),
      eq(projectLanguages.language, LANGUAGE),
    );
    const held = heldLock(db, async (transaction) => {
      await transaction.select().from(projectLanguages).where(isHeld).for('update');
    });
    try {
      await held.locked;
      await refused(humanWrite(project, userId, lineId, 1), 'line_busy');
    } finally {
      held.release();
      await held.done;
    }
  });
});

/** Does the work while another transaction holds the line's row for longer than a write waits. */
async function whileLineHeld(lineId: string, work: () => Promise<void>): Promise<void> {
  const held = heldLock(db, async (transaction) => {
    await transaction.select().from(lines).where(eq(lines.id, lineId)).for('update');
  });
  try {
    await held.locked;
    await work();
  } finally {
    held.release();
    await held.done;
  }
}
