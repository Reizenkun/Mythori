import { randomUUIDv7 } from 'node:crypto';
import { expect } from 'vitest';
import { scenes } from '../../../database/index.ts';
import type { TestDatabase } from '../../../test-database/index.ts';
import { createFactsIn } from '../../store/create.ts';
import { humanChange, projectWithFacts } from '../human-changes.ts';
import { newCharacter, newFacts } from '../new-facts.ts';

/** The card made beside the one of the facts: its name stands before that one's. */
export const OTHER_CARD_NAME = 'アキ';

/**
 * A project of the test's own with facts, a term a character may bear among them, a second card,
 * and three scenes in the order `first`, `middle`, `last`. It is not the order of their ids:
 * `middle` has the smallest, and only its id puts it before `last`, whose position is the same.
 */
export async function titledProject(database: TestDatabase) {
  const { db, userId } = database;
  const facts = await projectWithFacts(database);
  const { projectId } = facts;
  const other = newCharacter({ sourceName: OTHER_CARD_NAME });
  const outcome = await db.transaction((transaction) =>
    createFactsIn(transaction, newFacts(projectId, { characters: [other] })),
  );
  expect(outcome).toEqual({ kind: 'created', version: 2 });
  const [middle = '', first = '', last = ''] = Array.from({ length: 3 }, () =>
    randomUUIDv7(),
  ).sort();
  await db.insert(scenes).values([
    { id: middle, projectId, key: 'middle', position: 1 },
    { id: first, projectId, key: 'first', position: 0 },
    { id: last, projectId, key: 'last', position: 1 },
  ]);
  const source = { changedBy: 'human', authorId: userId } as const;
  return {
    ...facts,
    otherCardId: other.id,
    first,
    middle,
    last,
    /** A change of a fact of the project by the user, in the first language unless one is given. */
    changeOf: (
      write: Parameters<typeof humanChange>[0],
      values: Parameters<typeof humanChange>[1] = {},
    ) => humanChange(write, { projectId, source, ...values }),
  };
}
