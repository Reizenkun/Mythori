import { setTimeout as delay } from 'node:timers/promises';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Database } from '../../../../database/index.ts';
import { characters, decisions, projects } from '../../../../database/index.ts';
import type { TestDatabase } from '../../../../test-database/index.ts';
import {
  HELD_TEST_TIMEOUT_MS,
  heldLock,
  openTestDatabase,
  TEST_DATABASE_TIMEOUT_MS,
  untilWaiting,
} from '../../../../test-database/index.ts';
import { changeFact, changeFactIn } from '../../../store/change.ts';
import { FACTS_LOCK_WAIT_LIMIT_MS } from '../../../store/create.ts';
import { openDecisionsIn } from '../../../store/decisions/decisions.ts';
import type { FactChange, FactWrite } from '../../../types/facts.ts';
import { factRows } from '../../fact-rows.ts';
import { humanChange, projectWithFacts } from '../../human-changes.ts';
import { LANGUAGE, OTHER_LANGUAGE } from '../../new-facts.ts';
import { titledProject } from '../../projects/titled-project.ts';

type Card = Extract<FactChange['write'], { fact: 'character' }>['set'];

const WAITERS_POLL_MS = 10;
// The holder of the project, the two that meet at it, and the look for their wait.
const MEETING_CONNECTIONS = 4;

let database: TestDatabase;
let db: Database;
let userId: string;

beforeAll(async () => {
  database = await openTestDatabase();
  ({ db, userId } = database);
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

/** A project with facts of its own, and changes of its card by the user, in the language. */
async function cardToChange(language: string) {
  const { projectId, cardId: id } = await projectWithFacts(database);
  const source = { changedBy: 'human', authorId: userId } as const;
  const changeOf = (set: Card): FactChange =>
    humanChange({ fact: 'character', id, set }, { projectId, source, language });
  return { projectId, cardId: id, changeOf };
}

/**
 * Two changes at once: the first is made and not committed while the second comes, waits for the
 * project, and goes on after the commit. Gives what the second was told.
 */
async function secondOf(first: FactChange, second: FactChange) {
  const held = heldLock(db, (transaction) => changeFactIn(transaction, first));
  let waiting: ReturnType<typeof changeFact> | undefined;
  try {
    expect(await held.locked).toMatchObject({ kind: 'changed', version: 2 });
    waiting = changeFact(db, second);
    await untilWaiting(held, waiting);
    held.release();
    await held.done;
    return await waiting;
  } finally {
    held.release();
    await Promise.allSettled([held.done, waiting]);
  }
}

describe('two changes of the facts of one project at once', {
  timeout: HELD_TEST_TIMEOUT_MS,
}, () => {
  test('of one field: the later stands, and says what the first wrote', async () => {
    const { projectId, changeOf } = await cardToChange(LANGUAGE);
    const outcome = await secondOf(changeOf({ name: 'first' }), changeOf({ name: 'second' }));
    const [first, second] = [
      { before: { name: '등대지기' }, after: { name: 'first' } },
      { before: { name: 'first' }, after: { name: 'second' } },
    ];
    expect(outcome).toMatchObject({ kind: 'changed', version: 3, changes: [second] });
    expect(await factRows(db, projectId)).toMatchObject({
      projects: [{ version: 3 }],
      characterTranslations: [{ name: 'second' }],
      changes: [
        { version: 2, ...first },
        { version: 3, ...second },
      ],
    });
  });

  test.each([
    ['of a row that is there', LANGUAGE, ['name', 'manner', 'note']],
    ['of a row the first makes', OTHER_LANGUAGE, ['manner', 'note']],
  ])('of two fields %s: both values and both marks stand', async (_, language, humanFields) => {
    const { projectId, changeOf } = await cardToChange(language);
    const outcome = await secondOf(changeOf({ manner: 'first' }), changeOf({ note: 'second' }));
    expect(outcome).toMatchObject({ kind: 'changed', version: 3 });
    const { characterTranslations } = await factRows(db, projectId);
    const row = characterTranslations.find((translation) => translation.language === language);
    expect(row).toMatchObject({ manner: 'first', note: 'second', humanFields });
  });

  test('of a card made a role and of its gender: the second sees the role, and is refused', async () => {
    const { projectId, changeOf } = await cardToChange(LANGUAGE);
    const outcome = await secondOf(
      changeOf({ isRole: true, gender: null }),
      changeOf({ gender: 'female' }),
    );
    expect(outcome).toEqual({ kind: 'refused', reason: 'value_refused' });
    expect(await factRows(db, projectId)).toMatchObject({
      projects: [{ version: 2 }],
      characters: [{ isRole: true, gender: null }],
      changes: [{ version: 2 }],
    });
  });

  // Of a field no human had set: the second is none only because it sees the first one's mark too.
  test('to one value: the second finds it there, set by a human, and makes no version', async () => {
    const { projectId, changeOf } = await cardToChange(LANGUAGE);
    const outcome = await secondOf(changeOf({ manner: 'same' }), changeOf({ manner: 'same' }));
    expect(outcome).toEqual({ kind: 'unchanged' });
    const { projects: held, changes } = await factRows(db, projectId);
    expect({ held, changes: changes.length }).toEqual({ held: [{ version: 2 }], changes: 1 });
  });
});

// The second begins while the first has settled its question and has not said so to anyone yet.
test('two changes at once settle a question each, and none twice', {
  timeout: HELD_TEST_TIMEOUT_MS,
}, async () => {
  const { projectId, cardId, changeOf } = await cardToChange(OTHER_LANGUAGE);
  const isTheCard = eq(characters.id, cardId);
  await db.update(characters).set({ gender: null, humanFields: [] }).where(isTheCard);
  const ofCard = { subject: { factId: cardId }, lineIds: [] };
  const opened = await db.transaction((transaction) =>
    openDecisionsIn(transaction, projectId, [
      { question: 'character_gender', ...ofCard, language: null },
      { question: 'character_name', ...ofCard, language: OTHER_LANGUAGE },
    ]),
  );
  expect(opened).toBe(2);
  const outcome = await secondOf(changeOf({ gender: 'female' }), changeOf({ name: 'Mina' }));
  expect(outcome).toMatchObject({ kind: 'changed', version: 3, settled: 1 });
  const settled = await db
    .select({ question: decisions.question, version: decisions.settledVersion })
    .from(decisions)
    .where(eq(decisions.projectId, projectId))
    .orderBy(asc(decisions.settledVersion));
  expect(settled).toEqual([
    { question: 'character_gender', version: 2 },
    { question: 'character_name', version: 3 },
  ]);
});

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

/** Resolves once two sessions wait for the holder, within the limit after which the first gives up. */
async function untilTwoWait(holder: number): Promise<void> {
  const deadline = performance.now() + FACTS_LOCK_WAIT_LIMIT_MS;
  while (performance.now() < deadline) {
    if ((await waitersOf(holder)) === 2) {
      return;
    }
    await delay(WAITERS_POLL_MS);
  }
  throw new Error(`two changes did not come to wait within ${FACTS_LOCK_WAIT_LIMIT_MS} ms`);
}

/** What became of the two changes, both waiting for the project at one moment. */
async function changedAtOnce(projectId: string, changes: [FactChange, FactChange]) {
  // Opened first: on a loaded machine a connection takes seconds, which would run out the first
  // change's limit while the second is still on its way.
  await Promise.all(Array.from({ length: MEETING_CONNECTIONS }, () => db.execute(sql`select 1`)));
  const held = heldLock(db, async (transaction) => {
    const [row] = await transaction
      .select({ session: sql<number>`pg_backend_pid()` })
      .from(projects)
      .where(eq(projects.id, projectId))
      .for('no key update');
    return row?.session ?? 0;
  });
  let changing: ReturnType<typeof changeFact>[] = [];
  try {
    const holder = await held.locked;
    changing = changes.map((change) => changeFact(db, change));
    const oneEnded = Promise.race(changing).then((): never => {
      throw new Error('a change ended before both were seen to wait');
    });
    await Promise.race([untilTwoWait(holder), oneEnded]);
    held.release();
    await held.done;
    return await Promise.all(changing);
  } finally {
    held.release();
    await Promise.allSettled([held.done, ...changing]);
  }
}

test('two first words about the narrator of one scene make one fact, by two versions', {
  timeout: HELD_TEST_TIMEOUT_MS,
}, async () => {
  const {
    projectId,
    first: sceneId,
    cardId: characterId,
    changeOf,
  } = await titledProject(database);
  const sent = [
    { person: 'first', characterId } as const,
    { person: 'third', characterId: null } as const,
  ];
  const [byOne, byOther] = sent.map((set) => changeOf({ fact: 'narrator', sceneId, set }));
  if (byOne === undefined || byOther === undefined) {
    throw new Error('the test makes two changes');
  }
  const outcomes = await changedAtOnce(projectId, [byOne, byOther]);
  // Whichever came first, the one with the later version is the one that stands.
  const versions = outcomes.map((outcome) => (outcome.kind === 'changed' ? outcome.version : 0));
  expect(versions.toSorted()).toEqual([3, 4]);
  const [earlier, later] = versions[0] === 3 ? sent : sent.toReversed();
  const { narrators, heads, changes, projects: held } = await factRows(db, projectId);
  expect(held).toEqual([{ version: 4 }]);
  expect(narrators).toMatchObject([{ sceneId, ...later }]);
  expect(heads.filter(({ kind }) => kind === 'narrator')).toHaveLength(1);
  const factId = narrators[0]?.id;
  expect(changes).toMatchObject([
    { version: 3, factId, before: null, after: earlier },
    { version: 4, factId, before: earlier, after: later },
  ]);
});

// The hold outlasts the limit: a change with no limit would get the project and be made.
test.each<{
  name: string;
  write: (project: Awaited<ReturnType<typeof titledProject>>) => FactWrite;
}>([
  {
    name: 'a change',
    write: ({ cardId: id }) => ({ fact: 'character', id, set: { gender: null, name: null } }),
  },
  {
    name: 'the first word about a narrator',
    write: ({ first: sceneId }) => ({ fact: 'narrator', sceneId, set: { person: 'third' } }),
  },
])(
  '$name that cannot have the project within its limit is told it is busy, and writes nothing',
  {
    timeout: HELD_TEST_TIMEOUT_MS,
  },
  async ({ write }) => {
    const project = await titledProject(database);
    const { projectId, changeOf } = project;
    const before = await factRows(db, projectId);
    const held = heldLock(db, async (transaction) => {
      const isTheProject = eq(projects.id, projectId);
      await transaction.select().from(projects).where(isTheProject).for('no key update');
    });
    try {
      await held.locked;
      const outcome = await changeFact(db, changeOf(write(project)));
      expect(outcome).toEqual({ kind: 'refused', reason: 'project_busy' });
    } finally {
      held.release();
      await held.done;
    }
    expect(await factRows(db, projectId)).toEqual(before);
  },
);
