import { randomUUIDv7 } from 'node:crypto';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import {
  addresses,
  addressTranslations,
  characters,
  characterTranslations,
  factChanges,
  facts,
  projects,
  terms,
  termTranslations,
} from '../../../database/index.ts';
import type { TestDatabase } from '../../../test-database/index.ts';
import {
  HELD_TEST_TIMEOUT_MS,
  heldLock,
  openTestDatabase,
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
  untilWaiting,
} from '../../../test-database/index.ts';
import { createFactsIn } from '../../store/create.ts';
import type { FactsCreated, NewFacts } from '../../types/facts.ts';
import {
  fullFacts,
  LANGUAGE,
  newAddress,
  newCharacter,
  newFacts,
  newProject,
  newTerm,
  OTHER_LANGUAGE,
  TEXTS,
} from '../new-facts.ts';

// More than one statement could carry: 65,535 values, seven for each card.
const MANY_CARDS = 10_000;

let database: TestDatabase;
let db: Database;

beforeAll(async () => {
  database = await openTestDatabase();
  db = database.db;
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

/** Makes the facts in a transaction of their own. */
function create(given: NewFacts): Promise<FactsCreated> {
  return db.transaction((transaction) => createFactsIn(transaction, given));
}

/** The rows in the order of their ids: ids made in one millisecond are in no order of their own. */
function byId<T extends { id?: string }>(rows: readonly T[]): T[] {
  return rows.toSorted((one, other) => ((one.id ?? '') < (other.id ?? '') ? -1 : 1));
}

/** Every row that is of the project's facts, by their ids, and the version the project holds. */
async function rowsOf(projectId: string) {
  const cardRows = characterTranslations;
  const formRows = addressTranslations;
  return {
    projects: await db
      .select({ version: projects.factsVersion })
      .from(projects)
      .where(eq(projects.id, projectId)),
    heads: await db
      .select()
      .from(facts)
      .where(eq(facts.projectId, projectId))
      .orderBy(asc(facts.id)),
    characters: await db
      .select()
      .from(characters)
      .where(eq(characters.projectId, projectId))
      .orderBy(asc(characters.id)),
    terms: await db
      .select()
      .from(terms)
      .where(eq(terms.projectId, projectId))
      .orderBy(asc(terms.id)),
    addresses: await db
      .select()
      .from(addresses)
      .where(eq(addresses.projectId, projectId))
      .orderBy(asc(addresses.id)),
    characterTranslations: await db
      .select()
      .from(cardRows)
      .where(eq(cardRows.projectId, projectId))
      .orderBy(asc(cardRows.characterId)),
    termTranslations: await db
      .select()
      .from(termTranslations)
      .where(eq(termTranslations.projectId, projectId))
      .orderBy(asc(termTranslations.termId)),
    addressTranslations: await db
      .select()
      .from(formRows)
      .where(eq(formRows.projectId, projectId))
      .orderBy(asc(formRows.addressId)),
    changes: await db.select().from(factChanges).where(eq(factChanges.projectId, projectId)),
  };
}

describe('facts made', () => {
  test('are kept with every field given, and no change of them is told', async () => {
    const projectId = await newProject(database);
    const given = fullFacts(projectId);
    expect(await create(given)).toEqual({ kind: 'created', version: 1 });
    const [card, term, [ofSpeaker, ofKind]] = [
      given.characters[0],
      given.terms[0],
      given.addresses,
    ];
    const ofLanguage = { projectId, language: LANGUAGE };
    expect(await rowsOf(projectId)).toEqual({
      projects: [{ version: 1 }],
      heads: byId([
        { id: card?.id, projectId, kind: 'character' },
        { id: term?.id, projectId, kind: 'term' },
        { id: ofSpeaker?.id, projectId, kind: 'address' },
        { id: ofKind?.id, projectId, kind: 'address' },
      ]),
      characters: [
        {
          id: card?.id,
          projectId,
          kind: 'character',
          sourceName: '灯台守',
          aliases: ['おじさん', '𠮷'],
          gender: 'male',
          description: 'Keeps the lighthouse alone.',
          humanFields: ['gender'],
        },
      ],
      terms: [
        {
          id: term?.id,
          projectId,
          kind: 'term',
          source: '港',
          termKind: 'place',
          humanFields: ['termKind'],
        },
      ],
      addresses: byId([
        { id: ofSpeaker?.id, projectId, kind: 'address', speakerId: card?.id, lineKind: null },
        { id: ofKind?.id, projectId, kind: 'address', speakerId: null, lineKind: 'narration' },
      ]),
      characterTranslations: [
        {
          ...ofLanguage,
          characterId: card?.id,
          name: '등대지기',
          manner: 'Говорит коротко.',
          note: 'never smiles',
          humanFields: ['name'],
        },
      ],
      termTranslations: [
        {
          ...ofLanguage,
          termId: term?.id,
          target: '항구',
          forbidden: ['항만', '부두'],
          note: 'the old one',
          humanFields: ['target', 'note'],
        },
      ],
      addressTranslations: byId([
        {
          id: ofSpeaker?.id,
          form: '자네',
          quote: 'お前さん',
          humanFields: ['form'],
        },
        { id: ofKind?.id, form: '당신', quote: 'あなた', humanFields: [] },
      ]).map(({ id: addressId, ...form }) => ({ ...ofLanguage, addressId, ...form })),
      changes: [],
    });
  });

  test('keep the mark of a human on an empty field, each in the row of its field', async () => {
    const projectId = await newProject(database);
    const card = newCharacter({ humanFields: ['note', 'description', 'gender'] });
    const term = newTerm({ humanFields: ['target', 'termKind'] });
    await create(newFacts(projectId, { characters: [card], terms: [term] }));
    expect(await rowsOf(projectId)).toMatchObject({
      characters: [{ gender: null, description: null, humanFields: ['gender', 'description'] }],
      characterTranslations: [{ characterId: card.id, note: null, humanFields: ['note'] }],
      terms: [{ termKind: null, humanFields: ['termKind'] }],
      termTranslations: [{ termId: term.id, target: null, humanFields: ['target'] }],
    });
  });

  test('have a row of the language only when it says something of them, or a human marked it', async () => {
    const projectId = await newProject(database);
    const unsaid = [
      newCharacter({ sourceName: 'unsaid', gender: 'other', humanFields: ['gender'] }),
      newTerm({ source: 'unsaid', termKind: 'other', humanFields: ['termKind'] }),
    ] as const;
    const named = [
      newCharacter({ sourceName: 'name', name: '이름' }),
      newCharacter({ sourceName: 'manner', manner: 'curt' }),
      newCharacter({ sourceName: 'note', note: 'curt' }),
    ];
    const words = [
      newTerm({ target: '항구' }),
      newTerm({ forbidden: ['부두'] }),
      newTerm({ note: "a human's", humanFields: ['note'] }),
    ];
    const lists = { characters: [unsaid[0], ...named], terms: [unsaid[1], ...words] };
    await create(newFacts(projectId, lists));
    const rows = await rowsOf(projectId);
    expect(rows.characters).toHaveLength(4);
    expect(rows.terms).toHaveLength(4);
    const withRow = {
      cards: rows.characterTranslations.map((row) => row.characterId),
      terms: rows.termTranslations.map((row) => row.termId),
    };
    const idsOf = (given: readonly { id: string }[]) => byId(given).map(({ id }) => id);
    expect(withRow).toEqual({ cards: idsOf(named), terms: idsOf(words) });
  });

  test('raise the version by one with each call, and leave the earlier ones as they were', async () => {
    const projectId = await newProject(database);
    const first = fullFacts(projectId);
    expect(await create(first)).toEqual({ kind: 'created', version: 1 });
    const before = await rowsOf(projectId);
    // Its term has the source of an earlier one.
    const card = newCharacter({ sourceName: '船長' });
    const second = newFacts(projectId, {
      characters: [card],
      terms: [newTerm()],
      addresses: [newAddress({ voice: { speakerId: card.id } })],
    });
    expect(await create(second)).toEqual({ kind: 'created', version: 2 });
    const third = newFacts(projectId, { characters: [newCharacter({ sourceName: '猫' })] });
    expect(await create(third)).toEqual({ kind: 'created', version: 3 });
    const after = await rowsOf(projectId);
    expect(after.characters).toEqual(expect.arrayContaining(before.characters));
    expect(after.termTranslations).toEqual(before.termTranslations);
    expect(after.addressTranslations).toEqual(expect.arrayContaining(before.addressTranslations));
    expect(after.heads).toHaveLength(before.heads.length + 4);
  });

  test('take a voice whose speaker has a card from an earlier call', async () => {
    const projectId = await newProject(database);
    const card = newCharacter();
    await create(newFacts(projectId, { characters: [card] }));
    const voiced = newAddress({ voice: { speakerId: card.id } });
    expect(await create(newFacts(projectId, { addresses: [voiced] }))).toEqual({
      kind: 'created',
      version: 2,
    });
  });

  test('are of their project alone: another takes the same names and voices', async () => {
    const [one, two] = [await newProject(database), await newProject(database)];
    await create(fullFacts(one));
    const before = await rowsOf(one);
    expect(await create(fullFacts(two))).toEqual({ kind: 'created', version: 1 });
    expect(await rowsOf(one)).toEqual(before);
  });

  // It leans on nothing but the writing of its rows, which took half of vitest's 5 s on a loaded machine.
  test('are written when they are more than one statement takes', {
    timeout: TEST_ROWS_TIMEOUT_MS,
  }, async () => {
    const projectId = await newProject(database);
    const cards = Array.from({ length: MANY_CARDS }, (_, n) =>
      newCharacter({ sourceName: `猫${n}`, name: `고양이 ${n}` }),
    );
    const given = newFacts(projectId, { characters: cards });
    expect(await create(given)).toEqual({ kind: 'created', version: 1 });
    const ofProject = eq(characterTranslations.projectId, projectId);
    expect(await db.$count(characters, eq(characters.projectId, projectId))).toBe(MANY_CARDS);
    expect(await db.$count(characterTranslations, ofProject)).toBe(MANY_CARDS);
  });

  test('are those of the call, whatever the caller changes before its end', async () => {
    const [projectId, otherProjectId] = [await newProject(database), await newProject(database)];
    const given = fullFacts(projectId);
    const asked = structuredClone(given);
    const outcome = await db.transaction((transaction) => {
      const creating = createFactsIn(transaction, given);
      spoil(given, otherProjectId);
      return creating;
    });
    expect(given).not.toEqual(asked);
    expect(outcome).toEqual({ kind: 'created', version: 1 });
    const rows = await rowsOf(projectId);
    expect(rows.characters).toMatchObject([{ sourceName: '灯台守', aliases: ['おじさん', '𠮷'] }]);
    expect(rows.characterTranslations).toMatchObject([{ language: LANGUAGE, name: '등대지기' }]);
    expect(rows.termTranslations).toMatchObject([{ target: '항구', forbidden: ['항만', '부두'] }]);
    expect(rows.addresses).toHaveLength(2);
    expect((await rowsOf(otherProjectId)).heads).toEqual([]);
  });
});

/** Changes the facts in place, their lists and the objects in them too. */
function spoil(given: NewFacts, projectId: string): void {
  const [card, term] = [given.characters[0], given.terms[0]];
  card?.aliases.push('changed');
  card?.humanFields.push('manner');
  Object.assign(card ?? {}, { sourceName: 'changed', name: 'changed' });
  term?.forbidden.splice(0);
  Object.assign(term ?? {}, { target: 'changed' });
  given.addresses.length = 0;
  Object.assign(given, { projectId, language: OTHER_LANGUAGE });
}

describe('facts refused leave nothing of themselves', () => {
  /** A project that has a fact of each kind. */
  async function projectWithFacts(): Promise<NewFacts> {
    const given = fullFacts(await newProject(database));
    expect(await create(given)).toEqual({ kind: 'created', version: 1 });
    return given;
  }

  /** Tries to make the facts, and checks that no row is new: why they were refused, and where. */
  async function refusedWith(given: NewFacts) {
    const before = await rowsOf(given.projectId);
    const outcome = await create(given);
    expect(await rowsOf(given.projectId)).toEqual(before);
    if (outcome.kind !== 'refused') {
      throw new Error('the facts were not refused');
    }
    const paths = new Set(outcome.issues.map(({ path }) => path));
    return { reason: outcome.reason, paths: [...paths] };
  }

  test('for a project that is not there', async () => {
    const refusal = await refusedWith(fullFacts(randomUUIDv7()));
    expect(refusal).toEqual({ reason: 'project_not_found', paths: [] });
  });

  test('for a language the project lacks', async () => {
    const given = fullFacts(await newProject(database));
    const refusal = await refusedWith({ ...given, language: 'de' });
    expect(refusal).toEqual({ reason: 'language_not_in_project', paths: [] });
  });

  test.each(TEXTS)('for a text: %s', async (path, longest, listsWith) => {
    const projectId = await newProject(database);
    for (const text of ['a\u0000b', '字'.repeat(longest + 1)]) {
      const refusal = await refusedWith(newFacts(projectId, listsWith(text)));
      expect(refusal).toEqual({ reason: 'value_refused', paths: [path] });
    }
  });

  test('for a mark of a human on a field only another fact has', async () => {
    const projectId = await newProject(database);
    // Typed as never: the type would refuse them before the check could.
    const card = newCharacter({ humanFields: ['forbidden' as never] });
    const term = newTerm({ humanFields: ['gender' as never] });
    const address = newAddress({ humanFields: ['quote' as never] });
    const lists = { characters: [card], terms: [term], addresses: [address] };
    expect(await refusedWith(newFacts(projectId, lists))).toEqual({
      reason: 'value_refused',
      paths: ['characters.0.humanFields.0', 'terms.0.humanFields.0', 'addresses.0.humanFields.0'],
    });
  });

  test('for an id given twice, and for one a fact of this or of another project has', async () => {
    const { projectId, terms: stored } = await projectWithFacts();
    const { characters: ofOther } = await projectWithFacts();
    const id = randomUUIDv7();
    const card = newCharacter({ id, sourceName: 'new' });
    const twice = { characters: [card], terms: [newTerm({ id })] };
    expect(await refusedWith(newFacts(projectId, twice))).toEqual({
      reason: 'exists',
      paths: ['terms.0.id'],
    });
    for (const present of [stored[0]?.id, ofOther[0]?.id]) {
      const lists = { characters: [card], terms: [newTerm({ id: present ?? '' })] };
      expect(await refusedWith(newFacts(projectId, lists))).toEqual({
        reason: 'exists',
        paths: ['terms.0.id'],
      });
    }
  });

  test('for a card whose name another card has, given with it or stored', async () => {
    const { projectId, characters: stored } = await projectWithFacts();
    const twice = [newCharacter({ sourceName: 'new' }), newCharacter({ sourceName: 'new' })];
    expect(await refusedWith(newFacts(projectId, { characters: twice }))).toEqual({
      reason: 'exists',
      paths: ['characters.1.sourceName'],
    });
    const present = newCharacter({ sourceName: stored[0]?.sourceName ?? '' });
    expect(await refusedWith(newFacts(projectId, { characters: [present] }))).toEqual({
      reason: 'exists',
      paths: ['characters.0.sourceName'],
    });
  });

  test('for a voice that has a form of address, given with it or stored', async () => {
    const { projectId, characters: stored } = await projectWithFacts();
    const card = newCharacter({ sourceName: 'new' });
    const given = [{ speakerId: card.id }, { lineKind: 'system' }] as const;
    const present = [{ speakerId: stored[0]?.id ?? '' }, { lineKind: 'narration' }] as const;
    const voices = [...given, ...given, ...present];
    const lists = { characters: [card], addresses: voices.map((voice) => newAddress({ voice })) };
    expect(await refusedWith(newFacts(projectId, lists))).toEqual({
      reason: 'exists',
      paths: ['addresses.2.voice', 'addresses.3.voice', 'addresses.4.voice', 'addresses.5.voice'],
    });
  });

  test('for a voice whose speaker is no card of the project', async () => {
    const { projectId, terms: stored } = await projectWithFacts();
    const { characters: ofOther } = await projectWithFacts();
    const speakers = [randomUUIDv7(), stored[0]?.id ?? '', ofOther[0]?.id ?? ''];
    const voiced = speakers.map((speakerId) => newAddress({ voice: { speakerId } }));
    const lists = { characters: [newCharacter({ sourceName: 'new' })], addresses: voiced };
    expect(await refusedWith(newFacts(projectId, lists))).toEqual({
      reason: 'value_refused',
      paths: [0, 1, 2].map((n) => `addresses.${n}.voice.speakerId`),
    });
  });
});

describe('the wait for the project', () => {
  test('has its limit in effect for the rest of the transaction', async () => {
    const projectId = await newProject(database);
    const shown = await db.transaction(async (transaction) => {
      await createFactsIn(transaction, newFacts(projectId));
      const result = await transaction.execute<{ value: string }>(
        sql`select current_setting('lock_timeout') as value`,
      );
      return result.rows[0]?.value;
    });
    expect(shown).toBe('5s');
  });

  test('ends with what the other write made: its facts are seen, and its version is passed', {
    timeout: HELD_TEST_TIMEOUT_MS,
  }, async () => {
    const projectId = await newProject(database);
    const first = fullFacts(projectId);
    const again = newFacts(projectId, { characters: [newCharacter()] });
    const beside = newFacts(projectId, { characters: [newCharacter({ sourceName: '船長' })] });
    const held = heldLock(db, (transaction) => createFactsIn(transaction, first));
    let waiting: Promise<FactsCreated> | undefined;
    try {
      expect(await held.locked).toEqual({ kind: 'created', version: 1 });
      waiting = create(again);
      await untilWaiting(held, waiting);
      held.release();
      await held.done;
      expect(await waiting).toMatchObject({ kind: 'refused', reason: 'exists' });
      expect(await create(beside)).toEqual({ kind: 'created', version: 2 });
    } finally {
      held.release();
      await Promise.allSettled([held.done, waiting]);
    }
  });
});
