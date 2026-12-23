import { describe, expect, test } from 'vitest';
import { FACTS_PATH, factsAnswer, factsQuery } from '../../src/contract/facts-api.ts';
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
  target: 'chave azul',
  note: null,
  humanFields: [],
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
  terms: [term],
  addresses: [spoken, unspoken],
};

test('the path of the route', () => {
  expect(FACTS_PATH).toBe('/api/projects/:projectId/facts');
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
    {
      name: 'a kind of lines',
      changed: { addresses: [{ ...unspoken, voice: { lineKind: 'song' } }] },
    },
    { name: 'a voice', changed: { addresses: [{ ...unspoken, voice: {} }] } },
  ])('is refused with $name it does not know', ({ changed }) => {
    expect(factsAnswer.safeParse({ ...answer, ...changed }).success).toBe(false);
  });
});
