import { randomUUIDv7 } from 'node:crypto';
import { gender, termKind } from '@mythori/shared/schemas/project/facts.ts';
import type { FactKind } from '@mythori/shared/types/project/facts.ts';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { TestDatabase } from '../../../../test-database/index.ts';
import {
  openTestDatabase,
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../../test-database/index.ts';
import {
  addresses,
  addressTranslations,
  characters,
  characterTranslations,
  facts,
  terms,
  termTranslations,
} from '../../../store/schema/project/facts.ts';
import { projectLanguages, projects } from '../../../store/schema/project/projects.ts';
import type { Database } from '../../../types/database.ts';
import {
  CHECK_VIOLATION,
  FOREIGN_KEY_VIOLATION,
  sqlState,
  UNIQUE_VIOLATION,
} from '../../sql-state.ts';
import { filledProject, LANGUAGE, newFact } from './filled-project.ts';

// Typed as never: the column's own type would refuse it before the database could.
const NOT_A_WORD = 'not-a-word' as never;
const NOT_A_LIST = { name: 'gender' } as never;
// A language no project of this file has.
const MISSING_LANGUAGE = 'fr';
// A second language, of a project a test gives it to.
const SECOND_LANGUAGE = 'de';
const ONE_OF_EACH = {
  heads: 3,
  characters: 1,
  terms: 1,
  addresses: 1,
  characterTranslations: 1,
  termTranslations: 1,
  addressTranslations: 1,
};
const NO_ROWS = {
  heads: 0,
  characters: 0,
  terms: 0,
  addresses: 0,
  characterTranslations: 0,
  termTranslations: 0,
  addressTranslations: 0,
};

type CharacterValues = Partial<typeof characters.$inferInsert>;
type AddressValues = Partial<typeof addresses.$inferInsert>;

/** A project with one fact of each kind; the form of address is the character's. */
interface FactProject {
  projectId: string;
  characterId: string;
  termId: string;
  addressId: string;
}

let testDatabase: TestDatabase;
let db: Database;
// Two projects for the rows that are refused: all a test adds to them is a head row left alone.
let own: FactProject;
let other: FactProject;

beforeAll(async () => {
  testDatabase = await openTestDatabase();
  db = testDatabase.db;
}, TEST_DATABASE_TIMEOUT_MS);

beforeAll(async () => {
  own = await newFactProject();
  other = await newFactProject();
}, TEST_ROWS_TIMEOUT_MS);

afterAll(async () => {
  await testDatabase?.close();
}, TEST_DATABASE_TIMEOUT_MS);

async function newProject(): Promise<string> {
  return (await filledProject(db, testDatabase)).projectId;
}

async function newFactProject(): Promise<FactProject> {
  const projectId = await newProject();
  const characterId = await newCharacter(projectId);
  const termId = await newTerm(projectId);
  const addressId = await newAddress(projectId, { speakerId: characterId });
  return { projectId, characterId, termId, addressId };
}

// Each insert below gives only the fields its table requires, and takes others to change.
function insertCharacter(projectId: string, id: string, values: CharacterValues = {}) {
  return db.insert(characters).values({ id, projectId, sourceName: 'name', ...values });
}

function insertTerm(
  projectId: string,
  id: string,
  values: Partial<typeof terms.$inferInsert> = {},
) {
  return db.insert(terms).values({ id, projectId, source: 'term', ...values });
}

/** A form of address of no voice: the voice is for the caller to give. */
function insertAddress(projectId: string, id: string, values: AddressValues = {}) {
  return db.insert(addresses).values({ id, projectId, ...values });
}

function insertCharacterTranslation(
  { projectId, characterId }: FactProject,
  values: Partial<typeof characterTranslations.$inferInsert> = {},
) {
  const required = { characterId, language: LANGUAGE };
  return db.insert(characterTranslations).values({ projectId, ...required, ...values });
}

function insertTermTranslation(
  { projectId, termId }: FactProject,
  values: Partial<typeof termTranslations.$inferInsert> = {},
) {
  const required = { termId, language: LANGUAGE };
  return db.insert(termTranslations).values({ projectId, ...required, ...values });
}

function insertAddressTranslation(
  { projectId, addressId }: FactProject,
  values: Partial<typeof addressTranslations.$inferInsert> = {},
) {
  const required = { addressId, language: LANGUAGE, form: 'form' };
  return db.insert(addressTranslations).values({ projectId, ...required, ...values });
}

// Each of these makes the whole fact: its head row and the row of its kind.
async function newCharacter(projectId: string, values: CharacterValues = {}): Promise<string> {
  const id = await newFact(db, projectId, 'character');
  await insertCharacter(projectId, id, values);
  return id;
}

async function newTerm(projectId: string): Promise<string> {
  const id = await newFact(db, projectId, 'term');
  await insertTerm(projectId, id);
  return id;
}

async function newAddress(projectId: string, values: AddressValues): Promise<string> {
  const id = await newFact(db, projectId, 'address');
  await insertAddress(projectId, id, values);
  return id;
}

/** Tries the voice on a new form of address of the project: what the database says of it. */
async function voiceState(projectId: string, voice: AddressValues): Promise<string> {
  const id = await newFact(db, projectId, 'address');
  return await sqlState(insertAddress(projectId, id, voice));
}

async function translateAll(project: FactProject): Promise<void> {
  await insertCharacterTranslation(project);
  await insertTermTranslation(project);
  await insertAddressTranslation(project);
}

/** The project's rows of the language in the three tables of translations. */
async function translationsIn(projectId: string, language: string) {
  const [ofCharacters, ofTerms, ofAddresses] = [
    characterTranslations,
    termTranslations,
    addressTranslations,
  ] as const;
  return [
    ...(await db
      .select()
      .from(ofCharacters)
      .where(and(eq(ofCharacters.projectId, projectId), eq(ofCharacters.language, language)))),
    ...(await db
      .select()
      .from(ofTerms)
      .where(and(eq(ofTerms.projectId, projectId), eq(ofTerms.language, language)))),
    ...(await db
      .select()
      .from(ofAddresses)
      .where(and(eq(ofAddresses.projectId, projectId), eq(ofAddresses.language, language)))),
  ];
}

function deleteFact(id: string) {
  return db.delete(facts).where(eq(facts.id, id));
}

/** How many rows each table of this file holds of the project. */
async function rowCounts(projectId: string): Promise<Record<string, number>> {
  const ofCharacters = eq(characterTranslations.projectId, projectId);
  const ofTerms = eq(termTranslations.projectId, projectId);
  const ofAddresses = eq(addressTranslations.projectId, projectId);
  return {
    heads: await db.$count(facts, eq(facts.projectId, projectId)),
    characters: await db.$count(characters, eq(characters.projectId, projectId)),
    terms: await db.$count(terms, eq(terms.projectId, projectId)),
    addresses: await db.$count(addresses, eq(addresses.projectId, projectId)),
    characterTranslations: await db.$count(characterTranslations, ofCharacters),
    termTranslations: await db.$count(termTranslations, ofTerms),
    addressTranslations: await db.$count(addressTranslations, ofAddresses),
  };
}

describe('the smallest row of each table, and the defaults it gives back', () => {
  let project: FactProject;

  beforeAll(async () => {
    project = await newFactProject();
  }, TEST_ROWS_TIMEOUT_MS);

  test('facts', async () => {
    const { projectId } = project;
    const id = randomUUIDv7();
    const [row] = await db.insert(facts).values({ id, projectId, kind: 'term' }).returning();
    expect(row).toEqual({ id, projectId, kind: 'term' });
  });

  test('characters', async () => {
    const projectId = await newProject();
    const id = await newFact(db, projectId, 'character');
    const [row] = await insertCharacter(projectId, id).returning();
    expect(row).toEqual({
      id,
      projectId,
      kind: 'character',
      sourceName: 'name',
      aliases: [],
      gender: null,
      isRole: false,
      description: null,
      humanFields: [],
    });
  });

  test('terms', async () => {
    const { projectId } = project;
    const id = await newFact(db, projectId, 'term');
    const [row] = await insertTerm(projectId, id).returning();
    expect(row).toEqual({
      id,
      projectId,
      kind: 'term',
      source: 'term',
      termKind: null,
      humanFields: [],
    });
  });

  test('addresses', async () => {
    const { projectId } = project;
    const id = await newFact(db, projectId, 'address');
    const [row] = await insertAddress(projectId, id, { lineKind: 'narration' }).returning();
    expect(row).toEqual({
      id,
      projectId,
      kind: 'address',
      speakerId: null,
      lineKind: 'narration',
    });
  });

  test('character_translations', async () => {
    const [row] = await insertCharacterTranslation(project).returning();
    expect(row).toEqual({
      projectId: project.projectId,
      characterId: project.characterId,
      language: LANGUAGE,
      name: null,
      manner: null,
      note: null,
      humanFields: [],
    });
  });

  test('term_translations, of a term with no translation agreed', async () => {
    const [row] = await insertTermTranslation(project).returning();
    expect(row).toEqual({
      projectId: project.projectId,
      termId: project.termId,
      language: LANGUAGE,
      target: null,
      forms: {},
      forbidden: [],
      note: null,
      humanFields: [],
    });
  });

  test('address_translations', async () => {
    const [row] = await insertAddressTranslation(project).returning();
    expect(row).toEqual({
      projectId: project.projectId,
      addressId: project.addressId,
      language: LANGUAGE,
      form: 'form',
      quote: null,
      humanFields: [],
    });
  });

  test('address_translations, of a voice a human left with no fixed form', async () => {
    const voiced = await newFactProject();
    const unfixed = { form: null, humanFields: ['form'] };
    const [row] = await insertAddressTranslation(voiced, unfixed).returning();
    expect(row).toMatchObject({ addressId: voiced.addressId, ...unfixed });
  });
});

describe('a fact has a row in the table of its own kind and in no other', () => {
  test('a head row of a kind outside the list is refused', async () => {
    const { projectId } = own;
    const head = db.insert(facts).values({ id: randomUUIDv7(), projectId, kind: NOT_A_WORD });
    expect(await sqlState(head)).toBe(CHECK_VIOLATION);
  });

  test.each<[string, FactKind, (id: string, values?: { kind: never }) => PromiseLike<unknown>]>([
    [
      'characters',
      'term',
      (id, values) => insertCharacter(own.projectId, id, { sourceName: 'new', ...values }),
    ],
    ['terms', 'address', (id, values) => insertTerm(own.projectId, id, values)],
    [
      'addresses',
      'character',
      (id, values) => insertAddress(own.projectId, id, { lineKind: 'system', ...values }),
    ],
  ])('%s: a row whose head row is of the kind %s is refused', async (_name, kind, insertWith) => {
    const id = await newFact(db, own.projectId, kind);
    expect(await sqlState(insertWith(id))).toBe(FOREIGN_KEY_VIOLATION);
    // Nor does it take the kind of its head row for its own.
    expect(await sqlState(insertWith(id, { kind: kind as never }))).toBe(CHECK_VIOLATION);
  });

  test.each<[string, () => PromiseLike<unknown>]>([
    [
      'characters',
      () => insertCharacter(own.projectId, randomUUIDv7(), { sourceName: 'headless' }),
    ],
    ['terms', () => insertTerm(own.projectId, randomUUIDv7())],
    ['addresses', () => insertAddress(own.projectId, randomUUIDv7(), { lineKind: 'system' })],
  ])('%s: a row with no head row is refused', async (_name, statement) => {
    expect(await sqlState(statement())).toBe(FOREIGN_KEY_VIOLATION);
  });
});

describe('a column of words takes the words of its list, or none', () => {
  test('characters.gender', async () => {
    const projectId = await newProject();
    for (const word of [...gender.options, null]) {
      const id = await newFact(db, projectId, 'character');
      const card = insertCharacter(projectId, id, { sourceName: `${word}`, gender: word });
      expect(await sqlState(card)).toBe('ok');
    }
    const id = await newFact(db, projectId, 'character');
    const card = insertCharacter(projectId, id, { gender: NOT_A_WORD });
    expect(await sqlState(card)).toBe(CHECK_VIOLATION);
  });

  test('terms.term_kind', async () => {
    const projectId = await newProject();
    for (const word of [...termKind.options, null]) {
      const id = await newFact(db, projectId, 'term');
      expect(await sqlState(insertTerm(projectId, id, { termKind: word }))).toBe('ok');
    }
    const id = await newFact(db, projectId, 'term');
    const term = insertTerm(projectId, id, { termKind: NOT_A_WORD });
    expect(await sqlState(term)).toBe(CHECK_VIOLATION);
  });
});

describe('a column of a list refuses what is no list', () => {
  test.each<[string, (project: FactProject) => Promise<PromiseLike<unknown>[]>]>([
    [
      'characters.aliases and human_fields',
      async ({ projectId }) => {
        const id = await newFact(db, projectId, 'character');
        const sourceName = 'listless';
        return [
          insertCharacter(projectId, id, { sourceName, aliases: NOT_A_LIST }),
          insertCharacter(projectId, id, { sourceName, humanFields: NOT_A_LIST }),
        ];
      },
    ],
    [
      'terms.human_fields',
      async ({ projectId }) => {
        const id = await newFact(db, projectId, 'term');
        return [insertTerm(projectId, id, { humanFields: NOT_A_LIST })];
      },
    ],
    [
      'character_translations.human_fields',
      async (project) => [insertCharacterTranslation(project, { humanFields: NOT_A_LIST })],
    ],
    [
      'term_translations.forbidden and human_fields',
      async (project) => [
        insertTermTranslation(project, { forbidden: NOT_A_LIST }),
        insertTermTranslation(project, { humanFields: NOT_A_LIST }),
      ],
    ],
    [
      'address_translations.human_fields',
      async (project) => [insertAddressTranslation(project, { humanFields: NOT_A_LIST })],
    ],
  ])('%s', async (_name, statementsOf) => {
    for (const statement of await statementsOf(own)) {
      expect(await sqlState(statement)).toBe(CHECK_VIOLATION);
    }
  });
});

describe('a name of a character and a source of a term', () => {
  test('two cards of a project have not one name, and those of two projects may', async () => {
    const projectId = await newProject();
    await newCharacter(projectId);
    const second = await newFact(db, projectId, 'character');
    expect(await sqlState(insertCharacter(projectId, second))).toBe(UNIQUE_VIOLATION);
    const otherProjectId = await newProject();
    const ofOther = await newFact(db, otherProjectId, 'character');
    expect(await sqlState(insertCharacter(otherProjectId, ofOther))).toBe('ok');
  });

  test('two terms of a project may have one source', async () => {
    const projectId = await newProject();
    await newTerm(projectId);
    const second = await newFact(db, projectId, 'term');
    expect(await sqlState(insertTerm(projectId, second))).toBe('ok');
  });
});

describe('a form of address is of one voice', () => {
  test('a speaker and a kind of lines together, or neither, is refused', async () => {
    const { projectId, characterId } = own;
    const both = { speakerId: characterId, lineKind: 'system' } as const;
    expect(await voiceState(projectId, both)).toBe(CHECK_VIOLATION);
    expect(await voiceState(projectId, {})).toBe(CHECK_VIOLATION);
  });

  test('a kind that no line has is refused', async () => {
    expect(await voiceState(own.projectId, { lineKind: NOT_A_WORD })).toBe(CHECK_VIOLATION);
  });

  test('a voice has one in its project, and the same kind of lines has one in another', async () => {
    const projectId = await newProject();
    const speakerId = await newCharacter(projectId);
    const otherProjectId = await newProject();
    const otherSpeakerId = await newCharacter(otherProjectId);
    for (const voice of [
      { speakerId },
      { lineKind: 'narration' },
      { lineKind: 'system' },
    ] as const) {
      expect(await voiceState(projectId, voice)).toBe('ok');
      expect(await voiceState(projectId, voice)).toBe(UNIQUE_VIOLATION);
    }
    expect(await voiceState(otherProjectId, { speakerId: otherSpeakerId })).toBe('ok');
    expect(await voiceState(otherProjectId, { lineKind: 'narration' })).toBe('ok');
  });

  test("a speaker who is another project's card, or no card, is refused", async () => {
    const { projectId, termId } = own;
    const ofOther = { speakerId: other.characterId };
    expect(await voiceState(projectId, ofOther)).toBe(FOREIGN_KEY_VIOLATION);
    expect(await voiceState(projectId, { speakerId: termId })).toBe(FOREIGN_KEY_VIOLATION);
  });
});

describe('a row of a language', () => {
  const tables: [
    string,
    (project: FactProject, language: string) => PromiseLike<unknown>,
    (of: FactProject) => FactProject,
  ][] = [
    [
      'character_translations',
      (project, language) => insertCharacterTranslation(project, { language }),
      ({ characterId }) => ({ ...own, characterId }),
    ],
    [
      'term_translations',
      (project, language) => insertTermTranslation(project, { language }),
      ({ termId }) => ({ ...own, termId }),
    ],
    [
      'address_translations',
      (project, language) => insertAddressTranslation(project, { language }),
      ({ addressId }) => ({ ...own, addressId }),
    ],
  ];

  test.each(tables)('%s: one for each fact', async (_name, insertInto) => {
    const project = await newFactProject();
    expect(await sqlState(insertInto(project, LANGUAGE))).toBe('ok');
    expect(await sqlState(insertInto(project, LANGUAGE))).toBe(UNIQUE_VIOLATION);
  });

  test.each(tables)(
    '%s: a second language has its own beside the first',
    async (_name, insertInto) => {
      const project = await newFactProject();
      const { projectId } = project;
      const second = { projectId, language: SECOND_LANGUAGE, addedBy: testDatabase.userId };
      await db.insert(projectLanguages).values(second);
      expect(await sqlState(insertInto(project, LANGUAGE))).toBe('ok');
      const first = await translationsIn(projectId, LANGUAGE);
      expect(first).toHaveLength(1);
      expect(await sqlState(insertInto(project, SECOND_LANGUAGE))).toBe('ok');
      expect(await translationsIn(projectId, LANGUAGE)).toEqual(first);
      expect(await translationsIn(projectId, SECOND_LANGUAGE)).toHaveLength(1);
    },
  );

  test.each(tables)('%s: a language the project lacks is refused', async (_name, insertInto) => {
    expect(await sqlState(insertInto(own, MISSING_LANGUAGE))).toBe(FOREIGN_KEY_VIOLATION);
  });

  test.each(tables)("%s: another project's fact is refused", async (_name, insertInto, ownWith) => {
    expect(await sqlState(insertInto(ownWith(other), LANGUAGE))).toBe(FOREIGN_KEY_VIOLATION);
  });
});

describe('deletes', () => {
  test('a head row takes its fact with it, in every language', async () => {
    const project = await newFactProject();
    await translateAll(project);
    expect(await rowCounts(project.projectId)).toEqual(ONE_OF_EACH);
    // The form of address first: the character's card is held by it.
    for (const id of [project.addressId, project.characterId]) {
      expect(await sqlState(deleteFact(id))).toBe('ok');
    }
    const left = { heads: 1, terms: 1, termTranslations: 1 };
    expect(await rowCounts(project.projectId)).toEqual({ ...NO_ROWS, ...left });
    expect(await sqlState(deleteFact(project.termId))).toBe('ok');
    expect(await rowCounts(project.projectId)).toEqual(NO_ROWS);
  });

  test('a card a form of address names is not deleted', async () => {
    const { projectId, characterId } = own;
    const before = await rowCounts(projectId);
    expect(await sqlState(deleteFact(characterId))).toBe(FOREIGN_KEY_VIOLATION);
    const card = db.delete(characters).where(eq(characters.id, characterId));
    expect(await sqlState(card)).toBe(FOREIGN_KEY_VIOLATION);
    expect(await rowCounts(projectId)).toEqual(before);
  });

  test('a project takes its facts with it, and leaves those of another', async () => {
    const deleted = await newFactProject();
    const kept = await newFactProject();
    for (const project of [deleted, kept]) {
      await translateAll(project);
    }
    const deletion = db.delete(projects).where(eq(projects.id, deleted.projectId));
    expect(await sqlState(deletion)).toBe('ok');
    expect(await rowCounts(deleted.projectId)).toEqual(NO_ROWS);
    expect(await rowCounts(kept.projectId)).toEqual(ONE_OF_EACH);
  });
});
