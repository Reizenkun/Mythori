import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { projects } from '../../../database/index.ts';
import type { TestDatabase } from '../../../test-database/index.ts';
import {
  HELD_TEST_TIMEOUT_MS,
  heldLock,
  openTestDatabase,
  TEST_DATABASE_TIMEOUT_MS,
  untilWaiting,
} from '../../../test-database/index.ts';
import { changeFact, changeFactIn } from '../../store/change.ts';
import type { FactChange } from '../../types/facts.ts';
import { factRows } from '../fact-rows.ts';
import { humanChange, projectWithFacts } from '../human-changes.ts';
import { LANGUAGE, OTHER_LANGUAGE } from '../new-facts.ts';

type Card = Extract<FactChange['write'], { fact: 'character' }>['set'];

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
  return { projectId, changeOf };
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

// The hold outlasts the limit: a change with no limit would get the project and be made.
test('a change that cannot have the project within its limit is told it is busy, and writes nothing', {
  timeout: HELD_TEST_TIMEOUT_MS,
}, async () => {
  const { projectId, changeOf } = await cardToChange(LANGUAGE);
  const before = await factRows(db, projectId);
  const held = heldLock(db, async (transaction) => {
    const isTheProject = eq(projects.id, projectId);
    await transaction.select().from(projects).where(isTheProject).for('no key update');
  });
  try {
    await held.locked;
    const outcome = await changeFact(db, changeOf({ gender: null, name: null }));
    expect(outcome).toEqual({ kind: 'refused', reason: 'project_busy' });
  } finally {
    held.release();
    await held.done;
  }
  expect(await factRows(db, projectId)).toEqual(before);
});
