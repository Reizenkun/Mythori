import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { facts, projectImportParts, projects } from '../../../database/index.ts';
import { FACTS_LOCK_WAIT_LIMIT_MS, readFacts } from '../../../facts/index.ts';
import type { HeldLock, TestDatabase } from '../../../test-database/index.ts';
import {
  HELD_TEST_TIMEOUT_MS,
  heldLock,
  openTestDatabase,
  TEST_DATABASE_TIMEOUT_MS,
} from '../../../test-database/index.ts';
import { importFacts } from '../../store/import-facts.ts';
import { importLines } from '../../store/import-lines.ts';
import type { FactsImport } from '../../types/import.ts';
import { factsPartOf, factsVersionOf, NO_ROWS, rowsOf } from '../fact-rows.ts';
import { smallBundle } from '../small-bundle.ts';
import { changed, FACTS_COUNTS, firstWith, smallFacts } from '../small-facts.ts';

vi.mock('../../../facts/index.ts', { spy: true });

type Change = Parameters<typeof changed>[1];

const WAITERS_POLL_MS = 10;
/** The holder's connection, one for each of two imports, and one to look for them. */
const MEETING_CONNECTIONS = 4;

const LINES_DIGEST = 'the digest of the lines beside the facts';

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

afterEach(() => {
  vi.resetAllMocks();
});

function imported(bundle: unknown): Promise<FactsImport> {
  return importFacts(db, { workspaceId, userId }, bundle, { linesDigest: LINES_DIGEST });
}

/** Imports the lines of the small bundle under the mark: the id of their project. */
async function withLines(mark: string): Promise<string> {
  const lines = await importLines(db, { workspaceId, userId }, smallBundle(mark));
  if (lines.kind !== 'imported') {
    throw new Error(`the lines were not imported: ${lines.kind}`);
  }
  return lines.projectId;
}

/** The project holds no fact, and nothing says that its facts were imported. */
async function expectNothingOf(projectId: string): Promise<void> {
  expect(await rowsOf(db, projectId)).toEqual(NO_ROWS);
  expect(await factsPartOf(db, projectId)).toBeUndefined();
  expect(await factsVersionOf(db, projectId)).toBe(0);
}

describe('facts that are not taken', () => {
  test('are those of a project the workspace does not have', async () => {
    const outcome = await imported(smallFacts('no such project'));
    const issues = [{ path: 'mark', message: expect.any(String) }];
    expect(outcome).toEqual({ kind: 'refused', reason: 'lines_not_imported', issues });
  });

  test("are those of another workspace's project", async () => {
    const mark = 'of a workspace';
    const projectId = await withLines(mark);
    const target = { workspaceId: randomUUID(), userId };
    const outcome = await importFacts(db, target, smallFacts(mark), { linesDigest: LINES_DIGEST });
    expect(outcome).toMatchObject({ kind: 'refused', reason: 'lines_not_imported' });
    await expectNothingOf(projectId);
  });

  test('are those of a project of the mark whose lines were not imported', async () => {
    const mark = 'no lines';
    const projectId = await withLines(mark);
    await db.delete(projectImportParts).where(eq(projectImportParts.projectId, projectId));
    const outcome = await imported(smallFacts(mark));
    expect(outcome).toMatchObject({ kind: 'refused', reason: 'lines_not_imported' });
    await expectNothingOf(projectId);
  });

  test('are those of a language the project is not translated into', async () => {
    const mark = 'another language';
    const projectId = await withLines(mark);
    const outcome = await imported({ ...smallFacts(mark), language: 'ko' });
    const issues = [{ path: 'language', message: expect.any(String) }];
    expect(outcome).toEqual({ kind: 'refused', reason: 'language_not_in_project', issues });
    await expectNothingOf(projectId);
  });

  test('are those of a project that has a fact no import brought', async () => {
    const mark = 'a fact there';
    const projectId = await withLines(mark);
    const own = { id: randomUUID(), projectId, kind: 'term' } as const;
    await db.insert(facts).values(own);
    const outcome = await imported(smallFacts(mark));
    const issues = [{ path: 'mark', message: expect.any(String) }];
    expect(outcome).toEqual({ kind: 'refused', reason: 'facts_exist', issues });
    expect(await rowsOf(db, projectId)).toEqual({ ...NO_ROWS, facts: [own] });
    expect(await factsPartOf(db, projectId)).toBeUndefined();
  });

  test.each<[string, string, Change]>([
    [
      'a character key twice',
      'characters.3.key',
      ({ characters: list }) => list.push(firstWith(list, { sourceName: 'Ann' })),
    ],
    ['a term key twice', 'terms.3.key', ({ terms: list }) => list.push(firstWith(list, {}))],
    [
      'a key of a form of address twice',
      'addresses.2.key',
      ({ addresses: list }) => list.push(firstWith(list, { voice: { lineKind: 'choice' } })),
    ],
    [
      'a text the form does not take',
      'terms.0.note',
      ({ terms: list }) => {
        list[0] = firstWith(list, { note: ' ' });
      },
    ],
  ])('are those of a bundle with %s, and it is named', async (what, path, change) => {
    const mark = `form: ${what}`;
    const projectId = await withLines(mark);
    const outcome = await imported(changed(mark, change));
    const issues = [{ path, message: expect.any(String) }];
    expect(outcome).toEqual({ kind: 'refused', reason: 'bundle', issues });
    await expectNothingOf(projectId);
  });

  test.each<[string, Change]>([
    [
      'two characters of one name',
      ({ characters: list }) => list.push(firstWith(list, { key: 'another' })),
    ],
    [
      'two forms of address of one voice',
      ({ addresses: list }) => list.push(firstWith(list, { key: 'another' })),
    ],
    [
      'a form of address of a character with no card',
      ({ addresses: list }) => {
        list[0] = firstWith(list, { voice: { characterKey: 'nobody' } });
      },
    ],
  ])('are those that do not hold together: %s', async (what, change) => {
    const mark = `together: ${what}`;
    const projectId = await withLines(mark);
    const outcome = await imported(changed(mark, change));
    expect(outcome).toMatchObject({ kind: 'refused', reason: 'facts_refused' });
    expect(outcome.kind === 'refused' ? outcome.issues : []).not.toEqual([]);
    await expectNothingOf(projectId);
  });

  test('are refused without a word of the project', async () => {
    const marker = 'a-text-of-the-project';
    const bundle = smallFacts('no word');
    const term = { ...bundle.terms[0], termKind: marker, [marker]: marker };
    const outcome = await imported({ ...bundle, terms: [term] });
    expect(outcome.kind).toBe('refused');
    expect(JSON.stringify(outcome)).not.toContain(marker);
  });
});

test('facts that do not count as their bundle leave nothing', async () => {
  const mark = 'facts counted wrong';
  const projectId = await withLines(mark);
  const actual = await vi.importActual<{ readFacts: typeof readFacts }>('../../../facts/index.ts');
  vi.mocked(readFacts).mockImplementationOnce(async (...args) => {
    const view = await actual.readFacts(...args);
    return { ...view, addresses: view.addresses.slice(1) };
  });
  await expect(imported(smallFacts(mark))).rejects.toThrow('the facts were not imported');
  await expectNothingOf(projectId);
  expect(await imported(smallFacts(mark))).toMatchObject({
    kind: 'imported',
    counts: FACTS_COUNTS,
  });
});

/** The project's row held by another transaction, as an import holds it: gives its session's id. */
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
  const { rows } = await db.execute<{ waiters: number }>(sql`
    with recursive queue(pid) as (
      select ${holder}::int
      union
      select waiting.pid
        from pg_locks as waiting
        join queue on queue.pid = any(pg_blocking_pids(waiting.pid))
       where not waiting.granted
    )
    select count(*)::int - 1 as waiters from queue`);
  return rows[0]?.waiters ?? 0;
}

/**
 * Resolves once two sessions wait for the holder. The first to wait gives up at its limit, so a
 * second that has not come by then no longer meets it.
 */
async function untilTwoWait(holder: number): Promise<void> {
  const deadline = performance.now() + FACTS_LOCK_WAIT_LIMIT_MS;
  while (performance.now() < deadline) {
    if ((await waitersOf(holder)) === 2) {
      return;
    }
    await delay(WAITERS_POLL_MS);
  }
  throw new Error(`two imports did not come to wait within ${FACTS_LOCK_WAIT_LIMIT_MS} ms`);
}

test('of two imports at once one brings the facts, and the other finds them', {
  timeout: HELD_TEST_TIMEOUT_MS,
}, async () => {
  const mark = 'facts at once';
  const projectId = await withLines(mark);
  // Opened first: on a loaded machine a connection takes seconds, which would run out the first
  // import's limit while the second is still on its way.
  await Promise.all(Array.from({ length: MEETING_CONNECTIONS }, () => db.execute(sql`select 1`)));
  const held = heldProject(projectId);
  let imports: Promise<FactsImport>[] = [];
  try {
    const holder = await held.locked;
    imports = [imported(smallFacts(mark)), imported(smallFacts(mark))];
    const oneEnded = Promise.race(imports).then((): never => {
      throw new Error('an import ended before both were seen to wait');
    });
    await Promise.race([untilTwoWait(holder), oneEnded]);
    held.release();
    await held.done;
    const outcomes = await Promise.all(imports);
    expect(outcomes.map(({ kind }) => kind).sort()).toEqual(['already_imported', 'imported']);
    expect(outcomes).toEqual(
      outcomes.map(({ kind }) => ({ kind, projectId, counts: FACTS_COUNTS })),
    );
    const rows = await rowsOf(db, projectId);
    expect(rows.facts).toHaveLength(
      FACTS_COUNTS.characters + FACTS_COUNTS.terms + FACTS_COUNTS.addresses,
    );
    expect(await factsVersionOf(db, projectId)).toBe(1);
  } finally {
    held.release();
    await held.done;
    await Promise.allSettled(imports);
  }
});
