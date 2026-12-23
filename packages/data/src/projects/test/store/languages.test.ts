import { randomUUIDv7 } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import type { Database } from '../../../database/index.ts';
import {
  projectLanguages,
  projectMembers,
  projects,
  sourceVersions,
  workspaces,
} from '../../../database/index.ts';
import type { HeldLock, TestDatabase } from '../../../test-database/index.ts';
import {
  HELD_TEST_TIMEOUT_MS,
  heldLock,
  openTestDatabase,
  TEST_DATABASE_TIMEOUT_MS,
} from '../../../test-database/index.ts';
import { addLanguage, LANGUAGE_LOCK_WAIT_LIMIT_MS } from '../../store/languages.ts';
import { createProject } from '../../store/projects.ts';
import type { LanguageAdded, NewLanguage, NewProject } from '../../types/projects.ts';

/** PostgreSQL's code for a lock that could not be had within the time allowed. */
const LOCK_NOT_AVAILABLE = '55P03';
const WAITERS_POLL_MS = 10;
// The holder of the row, the two that meet at it, and the look for their wait.
const MEETING_CONNECTIONS = 4;

let database: TestDatabase | undefined;
let db: Database;
let userId: string;
let workspaceId: string;

beforeAll(async () => {
  database = await openTestDatabase();
  ({ db, userId, workspaceId } = database);
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

/** A project with Japanese as its source and Korean as its one language: its id. */
async function newProject(values: Partial<NewProject> = {}): Promise<string> {
  const outcome = await createProject(db, {
    workspaceId,
    createdBy: userId,
    name: 'project',
    kind: 'developer_files',
    sourceLanguage: 'ja',
    notesLanguage: 'en',
    targetLanguages: ['ko'],
    ...values,
  });
  if (outcome.kind === 'refused') {
    throw new Error(`the project was refused: ${outcome.reason}`);
  }
  return outcome.project.id;
}

/** A game's project whose first language is still to come: createProject makes none like it. */
async function newGameWithNoLanguage(): Promise<string> {
  const id = randomUUIDv7();
  await db.insert(projects).values({
    id,
    workspaceId,
    name: 'game',
    kind: 'game_extraction',
    sourceLanguage: 'ja',
    notesLanguage: 'en',
    createdBy: userId,
  });
  return id;
}

function add(projectId: string, language: string): Promise<LanguageAdded> {
  return addLanguage(db, { workspaceId, projectId, language, addedBy: userId });
}

/** Every row of the project. */
async function rowsOf(projectId: string) {
  return {
    project: await db.select().from(projects).where(eq(projects.id, projectId)),
    members: await db.select().from(projectMembers).where(eq(projectMembers.projectId, projectId)),
    languages: await db
      .select()
      .from(projectLanguages)
      .where(eq(projectLanguages.projectId, projectId))
      .orderBy(projectLanguages.language),
    versions: await db.select().from(sourceVersions).where(eq(sourceVersions.projectId, projectId)),
  };
}

/** The project's row held by another transaction, as an add holds it: gives its session's id. */
function heldProject(projectId: string): HeldLock<number> {
  return heldLock(db, async (transaction) => {
    const [row] = await transaction
      .select({ session: sql<number>`pg_backend_pid()` })
      .from(projects)
      .where(eq(projects.id, projectId))
      .for('no key update');
    if (row === undefined) {
      throw new Error(`there is no project ${projectId}`);
    }
    return row.session;
  });
}

/** How many sessions wait for the holder, or for one that waits for it: a row's waiters queue up. */
async function waitersOf(holder: number): Promise<number> {
  const result = await db.execute<{ waiters: number }>(sql`
    with recursive queue(pid) as (
      select ${holder}::int
      union
      select waiting.pid
        from pg_locks as waiting
        join queue on queue.pid = any(pg_blocking_pids(waiting.pid))
       where not waiting.granted
    )
    select count(*)::int - 1 as waiters from queue`);
  return result.rows[0]?.waiters ?? 0;
}

/**
 * Resolves once two sessions wait for the holder. The first to wait gives up at its limit, so a
 * second that has not come by then no longer meets it.
 */
async function untilTwoWait(holder: number): Promise<void> {
  const deadline = performance.now() + LANGUAGE_LOCK_WAIT_LIMIT_MS;
  while (performance.now() < deadline) {
    if ((await waitersOf(holder)) === 2) {
      return;
    }
    await delay(WAITERS_POLL_MS);
  }
  throw new Error(`two adds did not come to wait within ${LANGUAGE_LOCK_WAIT_LIMIT_MS} ms`);
}

/** What became of an add of each language, both waiting for the project's row at one moment. */
async function addedAtOnce(
  projectId: string,
  languages: [string, string],
): Promise<LanguageAdded[]> {
  // Opened first: on a loaded machine a connection takes seconds, which would run out the first
  // add's limit while the second is still on its way.
  await Promise.all(Array.from({ length: MEETING_CONNECTIONS }, () => db.execute(sql`select 1`)));
  const held = heldProject(projectId);
  let adds: Promise<LanguageAdded>[] = [];
  try {
    const holder = await held.locked;
    adds = languages.map((language) => add(projectId, language));
    const oneEnded = Promise.race(adds).then((): never => {
      throw new Error('an add ended before both were seen to wait');
    });
    await Promise.race([untilTwoWait(holder), oneEnded]);
    held.release();
    await held.done;
    return await Promise.all(adds);
  } finally {
    held.release();
    await held.done;
    await Promise.allSettled(adds);
  }
}

describe('addLanguage', () => {
  test('adds the language, not started, and leaves every other row as it was', async () => {
    const projectId = await newProject();
    const otherId = await newProject();
    const before = await rowsOf(projectId);
    const otherBefore = await rowsOf(otherId);
    expect(await add(projectId, 'PT-br')).toEqual({ kind: 'added' });
    const added = {
      projectId,
      language: 'pt-BR',
      addedBy: userId,
      addedAt: expect.any(Date),
      startedAt: null,
    };
    expect(await rowsOf(projectId)).toEqual({
      ...before,
      languages: [...before.languages, added],
    });
    expect(await rowsOf(otherId)).toEqual(otherBefore);
  });

  test('takes away the mark of the last check of the facts, and a refused one leaves it', async () => {
    const [projectId, otherId] = [await newProject(), await newProject()];
    const checked = { factsCheckedVersion: 3, factsCheckedAt: new Date() };
    for (const id of [projectId, otherId]) {
      await db.update(projects).set(checked).where(eq(projects.id, id));
    }
    expect(await add(projectId, 'ko')).toMatchObject({ kind: 'refused' });
    expect((await rowsOf(projectId)).project).toMatchObject([checked]);
    expect(await add(projectId, 'ru')).toEqual({ kind: 'added' });
    const unchecked = { factsCheckedVersion: null, factsCheckedAt: null };
    expect((await rowsOf(projectId)).project).toMatchObject([unchecked]);
    expect((await rowsOf(otherId)).project).toMatchObject([checked]);
  });

  test.each<[string, string, Partial<NewProject>, string]>([
    ['the project has', 'already_there', {}, 'ko'],
    ['the project has under another spelling', 'already_there', {}, 'KOR'],
    ['the project is translated from', 'is_source', {}, 'ja'],
    ['the project is translated from, spelled otherwise', 'is_source', {}, 'JPN'],
    ['a game would have as its second', 'game_has_one_language', { kind: 'game_extraction' }, 'ru'],
    ['a game has already', 'already_there', { kind: 'game_extraction' }, 'ko'],
  ])('refuses a language %s, and writes nothing', async (_, reason, values, language) => {
    const projectId = await newProject(values);
    const before = await rowsOf(projectId);
    expect(await add(projectId, language)).toEqual({ kind: 'refused', reason });
    expect(await rowsOf(projectId)).toEqual(before);
  });

  test("finds neither another workspace's project nor one that is not there", async () => {
    const otherWorkspaceId = randomUUIDv7();
    await db.insert(workspaces).values({ id: otherWorkspaceId, name: '', ownerId: userId });
    const theirs = await newProject({ workspaceId: otherWorkspaceId });
    const before = await rowsOf(theirs);
    const notFound = { kind: 'refused', reason: 'not_found' };
    // The second is a language the project has: the answer does not tell that it does.
    expect(await add(theirs, 'ru')).toEqual(notFound);
    expect(await add(theirs, 'ko')).toEqual(notFound);
    expect(await add(randomUUIDv7(), 'ru')).toEqual(notFound);
    expect(await rowsOf(theirs)).toEqual(before);
  });

  test('throws for a language that is no tag before the database is asked', async () => {
    const asked = vi.spyOn(db, 'transaction');
    try {
      const adding = add(randomUUIDv7(), 'pt_BR');
      await expect(adding).rejects.toThrow(TypeError);
      await expect(adding).rejects.toThrow('the language to add');
      expect(asked).not.toHaveBeenCalled();
    } finally {
      asked.mockRestore();
    }
  });

  test('adds what it was given, though the caller changes it meanwhile', async () => {
    const projectId = await newProject();
    const given: NewLanguage = { workspaceId, projectId, language: 'ru', addedBy: userId };
    const adding = addLanguage(db, given);
    given.workspaceId = randomUUIDv7();
    given.projectId = randomUUIDv7();
    given.language = 'de';
    given.addedBy = randomUUIDv7();
    expect(await adding).toEqual({ kind: 'added' });
    const { languages } = await rowsOf(projectId);
    expect(languages.map((row) => row.language)).toEqual(['ko', 'ru']);
  });
});

describe('two adds to one project at once', { timeout: HELD_TEST_TIMEOUT_MS }, () => {
  test('of one language: one adds it, and the other finds it there', async () => {
    const projectId = await newProject();
    const outcomes = await addedAtOnce(projectId, ['he', 'iw']);
    expect(outcomes).toHaveLength(2);
    expect(outcomes).toContainEqual({ kind: 'added' });
    expect(outcomes).toContainEqual({ kind: 'refused', reason: 'already_there' });
    const { languages } = await rowsOf(projectId);
    expect(languages.map((row) => row.language)).toEqual(['he', 'ko']);
  });

  test('of two languages to a game that has none: one adds its own, and the other is refused', async () => {
    const projectId = await newGameWithNoLanguage();
    const outcomes = await addedAtOnce(projectId, ['ko', 'ru']);
    expect(outcomes).toHaveLength(2);
    expect(outcomes).toContainEqual({ kind: 'added' });
    expect(outcomes).toContainEqual({ kind: 'refused', reason: 'game_has_one_language' });
    const { languages } = await rowsOf(projectId);
    expect(languages).toHaveLength(1);
  });

  test('an add that waits for the row longer than its limit gives up, and writes nothing', async () => {
    const projectId = await newProject();
    const before = await rowsOf(projectId);
    const held = heldProject(projectId);
    try {
      await held.locked;
      await expect(add(projectId, 'ru')).rejects.toHaveProperty('cause.code', LOCK_NOT_AVAILABLE);
      expect(await rowsOf(projectId)).toEqual(before);
    } finally {
      held.release();
      await held.done;
    }
  });
});
