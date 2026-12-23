import { randomUUIDv7 } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Database, Transaction } from '../../../../database/index.ts';
import { addressTranslations, characters } from '../../../../database/index.ts';
import { FOREIGN_KEY_VIOLATION, sqlState } from '../../../../database/test/sql-state.ts';
import type { TestDatabase } from '../../../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../../../test-database/index.ts';
import { changeFact, changeFactIn } from '../../../store/change.ts';
import type { FactChange, FactWrite } from '../../../types/facts.ts';
import { factRows } from '../../fact-rows.ts';
import { humanChange, idOf, projectWithFacts } from '../../human-changes.ts';
import { LANGUAGE, newProject, OTHER_LANGUAGE } from '../../new-facts.ts';

type Facts = Awaited<ReturnType<typeof projectWithFacts>>;
type Rows = Awaited<ReturnType<typeof factRows>>;
type FactTable =
  | 'characters'
  | 'characterTranslations'
  | 'termTranslations'
  | 'addressTranslations';

/** What a change does to one row of a fact. */
interface RowChanged {
  table: FactTable;
  before: Record<string, unknown> | null;
  after: Record<string, unknown>;
  humanFields: string[];
}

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

/** The user's change of a fact of the project. */
function changeOf(
  { projectId }: Pick<Facts, 'projectId'>,
  write: FactWrite,
  values: Partial<FactChange> = {},
): FactChange {
  const source = { changedBy: 'human', authorId: userId } as const;
  return humanChange(write, { projectId, source, ...values });
}

/** Whether a row of the table is the one the change is of. */
const isRowOf = (change: FactChange, table: FactTable) => (row: object) => {
  const values = Object.values(row);
  return (
    values.includes(idOf(change.write)) &&
    (table === 'characters' || values.includes(change.language))
  );
};

/** What the outcome tells of each row, given how all stood before, and the row kept for it. */
function changesOf(change: FactChange, held: Rows, rows: readonly RowChanged[]) {
  const { projectId, reason, source, write } = change;
  const version = (held.projects[0]?.version ?? 0) + 1;
  const told = rows.map(({ table, before, after }) => ({
    changeId: expect.any(String),
    factId: idOf(change.write),
    fact: write.fact,
    language: table === 'characters' ? null : change.language,
    before,
    after,
    humanBefore: held[table].find(isRowOf(change, table))?.humanFields ?? [],
  }));
  const kept = told.map(({ changeId: id, fact: _, humanBefore: _marks, ...row }) => {
    return { id, projectId, version, ...row, reason, ...source, createdAt: expect.any(Date) };
  });
  return { version, told, kept };
}

/**
 * Makes the change, and checks that the rows named, which were there, hold its values and marks,
 * that it is told and kept with them, and that every other row of the project's facts is as before.
 */
async function changed(change: FactChange, rows: readonly RowChanged[]): Promise<void> {
  const before = await factRows(db, change.projectId);
  const { version, told, kept } = changesOf(change, before, rows);
  const outcome = await changeFact(db, change);
  expect(outcome).toEqual({ kind: 'changed', version, changes: told, lines: 0, settled: 0 });
  const expected: Rows = {
    ...before,
    projects: [{ version }],
    changes: [...before.changes, ...kept],
  };
  for (const { table, after, humanFields } of rows) {
    const isChanged = isRowOf(change, table);
    expect(before[table].filter(isChanged)).toHaveLength(1);
    const present = before[table].map((row) =>
      isChanged(row) ? { ...row, ...after, humanFields } : row,
    );
    Object.assign(expected, { [table]: present });
  }
  expect(await factRows(db, change.projectId)).toEqual(expected);
}

const card = (set: Extract<FactWrite, { fact: 'character' }>['set']) => {
  return ({ cardId }: Facts): FactWrite => ({ fact: 'character', id: cardId, set });
};
const term = (set: Extract<FactWrite, { fact: 'term' }>['set']) => {
  return ({ termId }: Facts): FactWrite => ({ fact: 'term', id: termId, set });
};
const address = (set: Extract<FactWrite, { fact: 'address' }>['set']) => {
  return ({ addressId }: Facts): FactWrite => ({ fact: 'address', id: addressId, set });
};

describe('a change of one field', () => {
  test.each<[string, (facts: Facts) => FactWrite, RowChanged]>([
    [
      "a card's gender",
      card({ gender: 'not_shown' }),
      {
        table: 'characters',
        before: { gender: 'male' },
        after: { gender: 'not_shown' },
        humanFields: ['gender'],
      },
    ],
    [
      "a card's description",
      card({ description: 'Sleeps by day.' }),
      {
        table: 'characters',
        before: { description: 'Keeps the lighthouse alone.' },
        after: { description: 'Sleeps by day.' },
        humanFields: ['gender', 'description'],
      },
    ],
    [
      "a card's name",
      card({ name: '등대원' }),
      {
        table: 'characterTranslations',
        before: { name: '등대지기' },
        after: { name: '등대원' },
        humanFields: ['name'],
      },
    ],
    [
      "a card's manner",
      card({ manner: 'Говорит много.' }),
      {
        table: 'characterTranslations',
        before: { manner: 'Говорит коротко.' },
        after: { manner: 'Говорит много.' },
        humanFields: ['name', 'manner'],
      },
    ],
    [
      "a card's note",
      card({ note: 'smiles once' }),
      {
        table: 'characterTranslations',
        before: { note: 'never smiles' },
        after: { note: 'smiles once' },
        humanFields: ['name', 'note'],
      },
    ],
    [
      "a term's translation",
      term({ target: '포구' }),
      {
        table: 'termTranslations',
        before: { target: '항구' },
        after: { target: '포구' },
        humanFields: ['forbidden', 'target'],
      },
    ],
    [
      "a term's note",
      term({ note: 'the new one' }),
      {
        table: 'termTranslations',
        before: { note: 'the old one' },
        after: { note: 'the new one' },
        humanFields: ['forbidden', 'note'],
      },
    ],
    [
      'a form of address',
      address({ form: '여러분' }),
      {
        table: 'addressTranslations',
        before: { form: '당신' },
        after: { form: '여러분' },
        humanFields: ['form'],
      },
    ],
    [
      "a card's name cleared",
      card({ name: null }),
      {
        table: 'characterTranslations',
        before: { name: '등대지기' },
        after: { name: null },
        humanFields: ['name'],
      },
    ],
    [
      "a card's gender cleared",
      card({ gender: null }),
      {
        table: 'characters',
        before: { gender: 'male' },
        after: { gender: null },
        humanFields: ['gender'],
      },
    ],
    [
      "a term's translation cleared",
      term({ target: null }),
      {
        table: 'termTranslations',
        before: { target: '항구' },
        after: { target: null },
        humanFields: ['forbidden', 'target'],
      },
    ],
    [
      'a form of address cleared, for a voice that keeps no fixed one',
      address({ form: null }),
      {
        table: 'addressTranslations',
        before: { form: '당신' },
        after: { form: null },
        humanFields: ['form'],
      },
    ],
    [
      "a term's translation, confirmed as a model set it",
      term({ target: '항구' }),
      {
        table: 'termTranslations',
        before: { target: '항구' },
        after: { target: '항구' },
        humanFields: ['forbidden', 'target'],
      },
    ],
    [
      'a form of address, confirmed as a model set it',
      address({ form: '당신' }),
      {
        table: 'addressTranslations',
        before: { form: '당신' },
        after: { form: '당신' },
        humanFields: ['form'],
      },
    ],
  ])(
    "%s: the field is a human's from then on, and every other is as it was",
    async (_, writeOf, row) => {
      const facts = await projectWithFacts(database);
      await changed(changeOf(facts, writeOf(facts)), [row]);
    },
  );
});

describe('a change', () => {
  test("of a card's gender and name is kept as two, of one version", async () => {
    const facts = await projectWithFacts(database);
    await changed(changeOf(facts, card({ gender: null, name: '등대원' })(facts)), [
      {
        table: 'characters',
        before: { gender: 'male' },
        after: { gender: null },
        humanFields: ['gender'],
      },
      {
        table: 'characterTranslations',
        before: { name: '등대지기' },
        after: { name: '등대원' },
        humanFields: ['name'],
      },
    ]);
  });

  test("made on a human's word, after another, names him and its reason", async () => {
    const facts = await projectWithFacts(database);
    const first = await changeFact(db, changeOf(facts, address({ form: '여러분' })(facts)));
    expect(first).toMatchObject({ kind: 'changed', version: 2 });
    const source = { changedBy: 'on_human_word', authorId: userId } as const;
    const reason = 'replace: 항구 → 포구';
    await changed(changeOf(facts, term({ target: '포구' })(facts), { source, reason }), [
      {
        table: 'termTranslations',
        before: { target: '항구' },
        after: { target: '포구' },
        humanFields: ['forbidden', 'target'],
      },
    ]);
  });

  test("to the value a model set makes it the human's; made again, it is none", async () => {
    const facts = await projectWithFacts(database);
    const isTheCard = eq(characters.id, facts.cardId);
    await db.update(characters).set({ humanFields: [] }).where(isTheCard);
    const change = changeOf(facts, card({ gender: 'male' })(facts));
    await changed(change, [
      {
        table: 'characters',
        before: { gender: 'male' },
        after: { gender: 'male' },
        humanFields: ['gender'],
      },
    ]);
    const before = await factRows(db, facts.projectId);
    expect(await changeFact(db, change)).toEqual({ kind: 'unchanged' });
    expect(await factRows(db, facts.projectId)).toEqual(before);
  });

  test("is none when every field sent holds its value and is a human's, or none is sent", async () => {
    const facts = await projectWithFacts(database);
    const before = await factRows(db, facts.projectId);
    const held = [
      card({ gender: 'male', name: '등대지기' }),
      card({}),
      term({ target: undefined }),
      address({}),
    ];
    for (const writeOf of held) {
      expect(await changeFact(db, changeOf(facts, writeOf(facts)))).toEqual({ kind: 'unchanged' });
    }
    expect(await factRows(db, facts.projectId)).toEqual(before);
  });

  test("takes in a field that holds its value already when it was no human's", async () => {
    const facts = await projectWithFacts(database);
    const set = { manner: 'Говорит много.', note: 'never smiles' };
    await changed(changeOf(facts, card(set)(facts)), [
      {
        table: 'characterTranslations',
        before: { manner: 'Говорит коротко.', note: 'never smiles' },
        after: set,
        humanFields: ['name', 'manner', 'note'],
      },
    ]);
  });

  test("leaves out a field that holds its value already and is a human's", async () => {
    const facts = await projectWithFacts(database);
    const set = { gender: 'male', name: '등대지기', manner: 'Говорит много.' } as const;
    await changed(changeOf(facts, card(set)(facts)), [
      {
        table: 'characterTranslations',
        before: { manner: 'Говорит коротко.' },
        after: { manner: 'Говорит много.' },
        humanFields: ['name', 'manner'],
      },
    ]);
  });

  test('is told by the id the fact has, though it was asked for in capitals', async () => {
    const facts = await projectWithFacts(database);
    const id = facts.termId.toUpperCase();
    const outcome = await changeFact(
      db,
      changeOf(facts, term({ note: null })({ ...facts, termId: id })),
    );
    expect(outcome).toMatchObject({ kind: 'changed', changes: [{ factId: facts.termId }] });
  });
});

describe('a change in a language that said nothing of the fact', () => {
  const language = OTHER_LANGUAGE;

  test.each<[string, (facts: Facts) => FactWrite, FactTable, object, object]>([
    [
      "a card's name",
      card({ name: 'Le gardien', note: null }),
      'characterTranslations',
      { name: 'Le gardien', note: null },
      { manner: null, humanFields: ['name', 'note'] },
    ],
    [
      "a term's note",
      term({ note: 'le vieux' }),
      'termTranslations',
      { note: 'le vieux' },
      { target: null, forbidden: [], humanFields: ['note'] },
    ],
    [
      'a form of address',
      address({ form: 'vous' }),
      'addressTranslations',
      { form: 'vous' },
      { quote: null, humanFields: ['form'] },
    ],
    [
      'an empty form of address, for a voice that keeps no fixed one',
      address({ form: null }),
      'addressTranslations',
      { form: null },
      { quote: null, humanFields: ['form'] },
    ],
  ])('makes its row: %s', async (_, writeOf, table, after, rest) => {
    const facts = await projectWithFacts(database);
    const before = await factRows(db, facts.projectId);
    const change = changeOf(facts, writeOf(facts), { language });
    const { told, kept } = changesOf(change, before, [
      { table, before: null, after: { ...after }, humanFields: [] },
    ]);
    expect(await changeFact(db, change)).toEqual({
      kind: 'changed',
      version: 2,
      changes: told,
      lines: 0,
      settled: 0,
    });
    const { [table]: rows, ...others } = await factRows(db, facts.projectId);
    const isNew = (row: object) => Object.values(row).includes(language);
    expect(rows.filter(isNew)).toEqual([expect.objectContaining({ ...after, ...rest })]);
    // The first language's rows, of this fact too, are as they were.
    expect(rows.filter((row) => !isNew(row))).toEqual(before[table]);
    const { [table]: _rows, ...othersBefore } = before;
    expect(others).toEqual({ ...othersBefore, projects: [{ version: 2 }], changes: kept });
  });

  test('makes no row when no field is sent', async () => {
    const facts = await projectWithFacts(database);
    const before = await factRows(db, facts.projectId);
    for (const writeOf of [card({ gender: 'male' }), term({}), address({ form: undefined })]) {
      const outcome = await changeFact(db, changeOf(facts, writeOf(facts), { language }));
      expect(outcome).toEqual({ kind: 'unchanged' });
    }
    expect(await factRows(db, facts.projectId)).toEqual(before);
  });

  test("marks an empty form of address that was no human's, and is none when sent again", async () => {
    const facts = await projectWithFacts(database);
    const { projectId, addressId } = facts;
    await db.insert(addressTranslations).values({ projectId, addressId, language, form: null });
    const change = changeOf(facts, address({ form: null })(facts), { language });
    await changed(change, [
      {
        table: 'addressTranslations',
        before: { form: null },
        after: { form: null },
        humanFields: ['form'],
      },
    ]);
    expect(await changeFact(db, change)).toEqual({ kind: 'unchanged' });
  });

  test('is changed again in the row it made, which keeps what it held', async () => {
    const facts = await projectWithFacts(database);
    const first = changeOf(facts, card({ name: 'Le gardien' })(facts), { language });
    expect(await changeFact(db, first)).toMatchObject({ kind: 'changed', version: 2 });
    await changed(changeOf(facts, card({ manner: 'bref' })(facts), { language }), [
      {
        table: 'characterTranslations',
        before: { manner: null },
        after: { manner: 'bref' },
        humanFields: ['name', 'manner'],
      },
    ]);
  });
});

describe('a refused change leaves every row as it was', () => {
  /** Tries the change, and checks that it was refused and that no row of the projects changed. */
  async function refused(change: FactChange, reason: string, projectIds: string[]): Promise<void> {
    const rowsOf = () => Promise.all(projectIds.map((projectId) => factRows(db, projectId)));
    const before = await rowsOf();
    expect(await changeFact(db, change)).toEqual({ kind: 'refused', reason });
    expect(await rowsOf()).toEqual(before);
  }

  test('for a project that is not there', async () => {
    const facts = await projectWithFacts(database);
    const change = changeOf({ projectId: randomUUIDv7() }, term({ target: '포구' })(facts));
    await refused(change, 'project_not_found', [facts.projectId]);
  });

  test('for a fact that is not there, one of another kind, and one of another project', async () => {
    const [facts, others] = [await projectWithFacts(database), await projectWithFacts(database)];
    const empty = { projectId: await newProject(database) };
    const { cardId, termId, addressId } = facts;
    const writes: [Pick<Facts, 'projectId'>, FactWrite][] = [
      [facts, card({ name: '등대원' })({ ...facts, cardId: randomUUIDv7() })],
      [facts, card({ name: '등대원' })({ ...facts, cardId: termId })],
      [facts, term({ note: 'new' })({ ...facts, termId: addressId })],
      [facts, address({ form: '여러분' })({ ...facts, addressId: cardId })],
      [facts, address({})({ ...facts, addressId: cardId })],
      [facts, card({ gender: 'other' })(others)],
      [facts, term({ target: '포구' })(others)],
      [facts, address({ form: '여러분' })(others)],
      [empty, term({ target: '포구' })(facts)],
    ];
    const projectIds = [facts.projectId, others.projectId, empty.projectId];
    for (const [project, write] of writes) {
      await refused(changeOf(project, write), 'not_found', projectIds);
    }
  });

  test('for a language the project lacks, though the field is of the original', async () => {
    const facts = await projectWithFacts(database);
    for (const writeOf of [card({ name: 'Wärter' }), card({ gender: 'other' })]) {
      const change = changeOf(facts, writeOf(facts), { language: 'de' });
      await refused(change, 'language_not_in_project', [facts.projectId]);
    }
  });

  test('for a value the program does not keep, whatever stands beside it', async () => {
    const facts = await projectWithFacts(database);
    const set = { gender: 'other', name: 'a\u0000b' } as const;
    await refused(changeOf(facts, card(set)(facts)), 'value_refused', [facts.projectId]);
  });

  test('for a value, before the database is asked', async () => {
    const untouchable = new Proxy(
      {},
      {
        get: () => {
          throw new Error('the database was asked');
        },
      },
    );
    const change = humanChange({ fact: 'term', id: randomUUIDv7(), set: { target: ' ' } });
    const refusal = { kind: 'refused', reason: 'value_refused' };
    expect(await changeFact(untouchable as Database, change)).toEqual(refusal);
    expect(await changeFactIn(untouchable as Transaction, change)).toEqual(refusal);
  });

  test('when the database refuses its last row: the error passes as it came', async () => {
    const facts = await projectWithFacts(database);
    const before = await factRows(db, facts.projectId);
    const source = { changedBy: 'human', authorId: randomUUIDv7() } as const;
    const change = changeOf(facts, card({ gender: null, name: null })(facts), { source });
    expect(await sqlState(changeFact(db, change))).toBe(FOREIGN_KEY_VIOLATION);
    expect(await factRows(db, facts.projectId)).toEqual(before);
  });
});

describe("the caller's change and the caller's transaction", () => {
  /** Each begins the change and changes what it was given while the change is on its way. */
  test.each<[string, (change: FactChange, spoil: () => void) => Promise<unknown>]>([
    [
      'in a transaction of its own',
      (change, spoil) => {
        const changing = changeFact(db, change);
        spoil();
        return changing;
      },
    ],
    [
      "in the caller's transaction",
      (change, spoil) =>
        db.transaction((transaction) => {
          const changing = changeFactIn(transaction, change);
          spoil();
          return changing;
        }),
    ],
  ])('%s, what was given is made, though the caller changes it meanwhile', async (_, start) => {
    const [facts, others] = [await projectWithFacts(database), await projectWithFacts(database)];
    const change = changeOf(facts, card({ name: '등대원' })(facts));
    const outcome = await start(change, () => {
      Object.assign(change.write.set, { name: 'changed', gender: null });
      Object.assign(change.write, { id: others.cardId });
      Object.assign(change.source, { changedBy: 'on_human_word' });
      Object.assign(change, { projectId: others.projectId, language: OTHER_LANGUAGE });
      Object.assign(change, { reason: 'changed' });
    });
    expect(outcome).toMatchObject({ kind: 'changed', version: 2 });
    const { characterTranslations, changes } = await factRows(db, facts.projectId);
    expect(characterTranslations).toMatchObject([{ language: LANGUAGE, name: '등대원' }]);
    const after = { name: '등대원' };
    expect(changes).toMatchObject([{ after, reason: 'edit', changedBy: 'human' }]);
    expect(await factRows(db, others.projectId)).toMatchObject({
      projects: [{ version: 1 }],
      changes: [],
    });
  });

  test('its limit of a wait for a lock is in effect for the rest of the transaction', async () => {
    const facts = await projectWithFacts(database);
    const shown = await db.transaction(async (transaction) => {
      await changeFactIn(transaction, changeOf(facts, term({ target: '포구' })(facts)));
      const result = await transaction.execute<{ value: string }>(
        sql`select current_setting('lock_timeout') as value`,
      );
      return result.rows[0]?.value;
    });
    expect(shown).toBe('5s');
  });
});
