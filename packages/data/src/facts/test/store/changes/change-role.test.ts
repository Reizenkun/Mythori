import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Database } from '../../../../database/index.ts';
import { characters } from '../../../../database/index.ts';
import type { TestDatabase } from '../../../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../../../test-database/index.ts';
import { changeFact } from '../../../store/change.ts';
import { readFacts } from '../../../store/read.ts';
import type { FactChange, FactWrite } from '../../../types/facts.ts';
import { expectChanged, expectNoChange } from '../../changed-facts.ts';
import { humanChange, projectWithFacts } from '../../human-changes.ts';
import { LANGUAGE, OTHER_LANGUAGE } from '../../new-facts.ts';

type CardSet = Extract<FactWrite, { fact: 'character' }>['set'];

/** What the card's own row holds before the change: a field left out is as its project has it. */
type CardRow = Partial<typeof characters.$inferInsert>;

const REFUSED = { kind: 'refused', reason: 'value_refused' } as const;

let database: TestDatabase;
let db: Database;

beforeAll(async () => {
  database = await openTestDatabase();
  db = database.db;
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

/**
 * A project of the test's own whose card is a man's, with the gender a human's; the row given is
 * written over it. `changeOf` makes a change of that card by the user.
 */
async function cardWith(row: CardRow = {}) {
  const { projectId, cardId } = await projectWithFacts(database);
  if (Object.keys(row).length > 0) {
    await db.update(characters).set(row).where(eq(characters.id, cardId));
  }
  const source = { changedBy: 'human', authorId: database.userId } as const;
  const changeOf = (set: CardSet, language = LANGUAGE): FactChange =>
    humanChange({ fact: 'character', id: cardId, set }, { projectId, source, language });
  return { projectId, cardId, changeOf };
}

describe('a card made a role, or one person again', () => {
  test.each<{ name: string; row?: CardRow; set: CardSet; before: object; humanFields: string[] }>([
    {
      name: 'a role whose gender is emptied with it, both in one change',
      set: { isRole: true, gender: null },
      before: { isRole: false, gender: 'male' },
      humanFields: ['gender', 'isRole'],
    },
    {
      name: 'a role, when nobody had said a gender',
      row: { gender: null, humanFields: [] },
      set: { isRole: true },
      before: { isRole: false },
      humanFields: ['isRole'],
    },
    {
      name: 'no role any more',
      row: { isRole: true, gender: null, humanFields: ['isRole'] },
      set: { isRole: false },
      before: { isRole: true },
      humanFields: ['isRole'],
    },
    {
      name: 'no role any more, with the gender of the one person in the same change',
      row: { isRole: true, gender: null, humanFields: ['isRole'] },
      set: { isRole: false, gender: 'female' },
      before: { isRole: true, gender: null },
      humanFields: ['isRole', 'gender'],
    },
    {
      name: 'one person by the word of a human, when nobody had said it',
      set: { isRole: false },
      before: { isRole: false },
      humanFields: ['gender', 'isRole'],
    },
  ])('$name', async ({ row, set, before, humanFields }) => {
    const { cardId, changeOf } = await cardWith(row);
    const told = [{ factId: cardId, language: null, before: { ...before }, after: { ...set } }];
    await expectChanged(db, changeOf(set), told, ({ characters: [card] }) => {
      return card === undefined ? {} : { characters: [{ ...card, ...set, humanFields }] };
    });
  });

  test('is so in every language, whichever the change names', async () => {
    const { projectId, changeOf } = await cardWith();
    const outcome = await changeFact(db, changeOf({ isRole: true, gender: null }, OTHER_LANGUAGE));
    expect(outcome).toMatchObject({ kind: 'changed', version: 2 });
    for (const language of [LANGUAGE, OTHER_LANGUAGE]) {
      const { characters: cards } = await readFacts(db, projectId, language);
      expect(cards).toMatchObject([{ isRole: true, gender: null }]);
      expect(cards[0]?.humanFields).toEqual(expect.arrayContaining(['gender', 'isRole']));
    }
  });

  test("changes nothing when it is one already by a human's word", async () => {
    const { changeOf } = await cardWith({
      isRole: true,
      gender: null,
      humanFields: ['gender', 'isRole'],
    });
    await expectNoChange(db, changeOf({ isRole: true, gender: null }), { kind: 'unchanged' });
  });

  test('takes a change of another field, and stays a role', async () => {
    const { projectId, changeOf } = await cardWith({ isRole: true, gender: null });
    expect(await changeFact(db, changeOf({ name: '군중' }))).toMatchObject({ kind: 'changed' });
    const { characters: cards } = await readFacts(db, projectId, LANGUAGE);
    expect(cards).toMatchObject([{ isRole: true, gender: null, name: '군중' }]);
  });
});

describe('a role left with a gender is refused, and no row is changed', () => {
  test.each<{ name: string; row?: CardRow; set: CardSet }>([
    { name: 'the gender the card holds', set: { isRole: true } },
    { name: 'a gender of the same change', set: { isRole: true, gender: 'female' } },
    {
      name: 'a gender given to a card that is a role',
      row: { isRole: true, gender: null },
      set: { gender: 'not_shown' },
    },
    { name: 'the gender it holds, beside a name', set: { isRole: true, name: '군중' } },
  ])('$name', async ({ row, set }) => {
    const { changeOf } = await cardWith(row);
    await expectNoChange(db, changeOf(set), REFUSED);
  });
});
