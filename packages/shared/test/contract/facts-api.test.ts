import { describe, expect, test } from 'vitest';
import {
  ADDRESS_PATH,
  addressEdit,
  CHARACTER_PATH,
  characterEdit,
  FACTS_PATH,
  factEditAnswer,
  factParams,
  factsAnswer,
  factsQuery,
  TERM_PATH,
  termEdit,
} from '../../src/contract/facts-api.ts';
import { FACT_TEXT_MAX_CHARACTERS } from '../../src/schemas/project/facts.ts';
import { KEY_MAX_CHARACTERS } from '../../src/schemas/project/projects.ts';
import type {
  AddressView,
  CharacterView,
  FactsAnswer,
  TermView,
} from '../../src/types/project/facts-api.ts';

const character: CharacterView = {
  id: '019a4d6e-2f00-7000-8000-000000000011',
  sourceName: 'アキ',
  aliases: ['アキちゃん'],
  isSpeaker: true,
  isRole: false,
  gender: 'female',
  description: 'The older sister.',
  name: 'Aki',
  manner: 'Short sentences.',
  note: 'Never shortened.',
  humanFields: ['gender', 'name'],
};

const term: TermView = {
  id: '019a4d6e-2f00-7000-8000-000000000021',
  source: '青い鍵',
  termKind: 'item',
  bearers: [],
  target: 'chave azul',
  forms: {},
  note: null,
  humanFields: [],
};

const title: TermView = {
  id: '019a4d6e-2f00-7000-8000-000000000022',
  source: '隊長',
  termKind: 'person',
  bearers: [
    {
      characterId: character.id,
      sourceName: character.sourceName,
      firstSceneId: null,
      lastSceneId: null,
    },
    {
      characterId: '019a4d6e-2f00-7000-8000-000000000012',
      sourceName: 'ハル',
      firstSceneId: '019a4d6e-2f00-7000-8000-000000000041',
      lastSceneId: '019a4d6e-2f00-7000-8000-000000000042',
    },
  ],
  target: 'capitão',
  forms: { female: 'capitã' },
  note: null,
  humanFields: ['bearers', 'forms.female'],
};

const spoken: AddressView = {
  id: '019a4d6e-2f00-7000-8000-000000000031',
  voice: { speakerId: character.id, sourceName: character.sourceName },
  form: 'você',
  humanFields: ['form'],
};

const unspoken: AddressView = {
  id: '019a4d6e-2f00-7000-8000-000000000032',
  voice: { lineKind: 'narration' },
  form: null,
  humanFields: [],
};

const answer: FactsAnswer = {
  project: {
    id: '019a4d6e-2f00-7000-8000-000000000001',
    name: 'A game',
    sourceLanguage: 'ja',
    targetLanguages: ['pt-BR', 'ko'],
  },
  language: 'pt-BR',
  version: 3,
  characters: [character],
  terms: [term, title],
  addresses: [spoken, unspoken],
};

test('the paths of the routes', () => {
  expect([FACTS_PATH, CHARACTER_PATH, TERM_PATH, ADDRESS_PATH]).toEqual([
    '/api/projects/:projectId/facts',
    '/api/projects/:projectId/facts/characters/:factId',
    '/api/projects/:projectId/facts/terms/:factId',
    '/api/projects/:projectId/facts/addresses/:factId',
  ]);
});

test('the parts of the path of a fact are ids, and one that is none is refused', () => {
  const params = { projectId: answer.project.id, factId: term.id };
  expect(factParams.parse(params)).toEqual(params);
  expect(factParams.safeParse({ ...params, factId: 'term-1' }).success).toBe(false);
});

test('a language is optional and comes in its canonical form', () => {
  expect(factsQuery.parse({})).toEqual({});
  expect(factsQuery.parse({ language: 'pt-br' })).toEqual({ language: 'pt-BR' });
  expect(factsQuery.safeParse({ language: 'no language' }).success).toBe(false);
});

describe('the answer', () => {
  test('holds every fact with the fields a human set', () => {
    expect(factsAnswer.parse(answer)).toEqual(answer);
  });

  test('of a project that has never had a fact is of version 0', () => {
    const none = { ...answer, version: 0, characters: [], terms: [], addresses: [] };
    expect(factsAnswer.parse(none)).toEqual(none);
  });

  test('takes facts nobody has said more of', () => {
    const bare = {
      ...answer,
      characters: [
        {
          ...character,
          aliases: [],
          gender: null,
          description: null,
          name: null,
          manner: null,
          note: null,
        },
      ],
      terms: [{ ...term, termKind: null, target: null }],
    };
    expect(factsAnswer.parse(bare)).toEqual(bare);
  });

  test.each([
    { name: 'a gender', changed: { characters: [{ ...character, gender: 'unknown' }] } },
    { name: 'a kind of term', changed: { terms: [{ ...term, termKind: 'song' }] } },
    { name: 'a form', changed: { terms: [{ ...title, forms: { not_shown: 'capitã' } }] } },
    {
      name: 'a kind of lines',
      changed: { addresses: [{ ...unspoken, voice: { lineKind: 'song' } }] },
    },
    { name: 'a voice', changed: { addresses: [{ ...unspoken, voice: {} }] } },
  ])('is refused with $name it does not know', ({ changed }) => {
    expect(factsAnswer.safeParse({ ...answer, ...changed }).success).toBe(false);
  });
});

describe('an edit', () => {
  const language = 'pt-BR';
  const NAMES = [
    { of: 'a character', schema: characterEdit, set: { name: 'Aki' } },
    { of: 'a term', schema: termEdit, set: { target: 'chave' } },
    { of: 'a form of address', schema: addressEdit, set: { form: 'você' } },
  ];

  test.each(NAMES)('of $of holds only the field that was changed', ({ schema, set }) => {
    const edit = { language: 'pt-br', set };
    expect(schema.parse(edit)).toEqual({ language, set });
  });

  test('takes every field, and an empty one for a value taken away', () => {
    const character = {
      isRole: false,
      gender: 'not_shown',
      description: 'The older sister.',
      name: 'Aki',
      manner: 'Short sentences.',
      note: 'Never shortened.',
    };
    const none = {
      isRole: true,
      gender: null,
      description: null,
      name: null,
      manner: null,
      note: null,
    };
    for (const set of [character, none]) {
      expect(characterEdit.parse({ language, set }).set).toEqual(set);
    }
    for (const set of [
      { target: 'chave', note: 'As it sounds.' },
      { target: null, note: null },
    ]) {
      expect(termEdit.parse({ language, set }).set).toEqual(set);
    }
    expect(addressEdit.parse({ language, set: { form: null } }).set).toEqual({ form: null });
  });

  test.each(NAMES)('of $of that changes nothing, or names another field, is refused', (row) => {
    expect(row.schema.safeParse({ language, set: {} }).success).toBe(false);
    expect(row.schema.safeParse({ set: row.set }).success).toBe(false);
    const other = { ...row.set, source: 'another original' };
    expect(row.schema.safeParse({ language, set: other }).success).toBe(false);
  });

  test.each([
    { name: 'a blank text', schema: termEdit, set: { target: ' \n' }, path: 'target' },
    {
      name: 'a text that is too long',
      schema: characterEdit,
      set: { manner: 'a'.repeat(FACT_TEXT_MAX_CHARACTERS + 1) },
      path: 'manner',
    },
    {
      name: 'a name that is too long',
      schema: characterEdit,
      set: { name: 'a'.repeat(KEY_MAX_CHARACTERS + 1) },
      path: 'name',
    },
    { name: 'an unknown gender', schema: characterEdit, set: { gender: '' }, path: 'gender' },
    { name: 'an empty role', schema: characterEdit, set: { isRole: null }, path: 'isRole' },
    { name: 'a null character', schema: addressEdit, set: { form: 'a\u0000' }, path: 'form' },
  ])('with $name is refused at its field', ({ schema, set, path }) => {
    const issues = schema.safeParse({ language, set }).error?.issues ?? [];
    expect(issues.map((issue) => issue.path)).toEqual([['set', path]]);
  });

  test('answers with the version it gave the facts, or none when nothing was changed', () => {
    expect(factEditAnswer.parse({ version: 4 })).toEqual({ version: 4 });
    expect(factEditAnswer.parse({ version: null })).toEqual({ version: null });
    expect(factEditAnswer.safeParse({}).success).toBe(false);
  });
});
