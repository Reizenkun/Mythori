import { describe, expect, test } from 'vitest';
import {
  ADDRESS_PATH,
  addressEdit,
  CHARACTER_PATH,
  changeAnswer,
  changeLinesAnswer,
  changeParams,
  changesAnswer,
  characterEdit,
  FACT_CHANGE_LINES_PATH,
  FACT_CHANGE_PATH,
  FACT_CHANGES_PATH,
  FACTS_PATH,
  factEditAnswer,
  factParams,
  factsAnswer,
  factsQuery,
  NARRATOR_PATH,
  narratorAnswer,
  narratorEdit,
  TERM_PATH,
  termEdit,
} from '../../src/contract/facts-api.ts';
import { FACT_LIST_LIMIT, FACT_TEXT_MAX_CHARACTERS } from '../../src/schemas/project/facts.ts';
import { KEY_MAX_CHARACTERS } from '../../src/schemas/project/projects.ts';
import type {
  AddressView,
  ChangeLine,
  ChangeView,
  CharacterView,
  FactsAnswer,
  NarratorAnswer,
  TermView,
} from '../../src/types/project/facts-api.ts';

const CARD_ID = '019a4d6e-2f00-7000-8000-000000000011';
const SCENE_ID = '019a4d6e-2f00-7000-8000-000000000071';

const character: CharacterView = {
  id: CARD_ID,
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
  expect([FACTS_PATH, CHARACTER_PATH, TERM_PATH, ADDRESS_PATH, NARRATOR_PATH]).toEqual([
    '/api/projects/:projectId/facts',
    '/api/projects/:projectId/facts/characters/:factId',
    '/api/projects/:projectId/facts/terms/:factId',
    '/api/projects/:projectId/facts/addresses/:factId',
    '/api/projects/:projectId/facts/narrators/:sceneId',
  ]);
});

test('the paths of the changes and of the lines they touch', () => {
  expect([FACT_CHANGES_PATH, FACT_CHANGE_PATH, FACT_CHANGE_LINES_PATH]).toEqual([
    '/api/projects/:projectId/facts/changes',
    '/api/projects/:projectId/facts/changes/:version',
    '/api/projects/:projectId/facts/changes/:version/lines',
  ]);
});

test('the version in the path of a change is a number of its own', () => {
  const projectId = answer.project.id;
  expect(changeParams.parse({ projectId, version: '12' })).toEqual({ projectId, version: 12 });
  for (const version of ['0', '-1', '1.5', 'new', '2147483648']) {
    expect(changeParams.safeParse({ projectId, version }).success, version).toBe(false);
  }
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
    const inScene = { firstSceneId: SCENE_ID, lastSceneId: SCENE_ID };
    const forms = { male: 'capitão', female: 'capitã', other: 'capitane' };
    for (const set of [
      {
        termKind: 'person',
        bearers: [{ characterId: CARD_ID }, { characterId: CARD_ID, ...inScene }],
        target: 'chave',
        forms,
        note: 'As it sounds.',
      },
      { termKind: null, bearers: [], target: null, forms: { female: null }, note: null },
    ]) {
      expect(termEdit.parse({ language, set }).set).toEqual(set);
    }
    expect(addressEdit.parse({ language, set: { form: null } }).set).toEqual({ form: null });
  });

  test('of who narrates a scene names no language', () => {
    for (const set of [
      { person: 'first', characterId: CARD_ID },
      { person: null, characterId: null },
      { person: 'third' },
    ]) {
      expect(narratorEdit.parse({ set })).toEqual({ set });
    }
    for (const edit of [{}, { set: {} }, { language, set: { person: 'third' } }]) {
      expect(narratorEdit.safeParse(edit).success).toBe(false);
    }
    expect(narratorEdit.safeParse({ set: { person: 'fourth' } }).success).toBe(false);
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
    {
      name: 'too many bearers',
      schema: termEdit,
      set: { bearers: Array(FACT_LIST_LIMIT + 1).fill({ characterId: CARD_ID }) },
      path: 'bearers',
    },
    {
      name: 'a form for no gender of a bearer',
      schema: termEdit,
      set: { forms: { not_shown: 'capitão' } },
      path: 'forms',
    },
    { name: 'an unknown gender', schema: characterEdit, set: { gender: '' }, path: 'gender' },
    { name: 'an empty role', schema: characterEdit, set: { isRole: null }, path: 'isRole' },
    { name: 'a null character', schema: addressEdit, set: { form: 'a\u0000' }, path: 'form' },
  ])('with $name is refused at its field', ({ schema, set, path }) => {
    const issues = schema.safeParse({ language, set }).error?.issues ?? [];
    expect(issues.map((issue) => issue.path)).toEqual([['set', path]]);
  });

  test('answers with the version it gave the facts and its lines, or none when nothing was changed', () => {
    for (const answered of [
      { version: 4, lines: 12 },
      { version: null, lines: 0 },
    ]) {
      expect(factEditAnswer.parse(answered)).toEqual(answered);
    }
    expect(factEditAnswer.safeParse({ version: 4 }).success).toBe(false);
    expect(factEditAnswer.safeParse({ lines: 12 }).success).toBe(false);
  });
});

describe('the answer about who narrates a scene', () => {
  const narrator = {
    person: 'first' as const,
    character: { id: CARD_ID, sourceName: character.sourceName },
    humanFields: ['person', 'characterId'],
  };

  test('tells the person and the character, each empty too, or that nobody has said it', () => {
    const answers: NarratorAnswer[] = [
      { narrator },
      { narrator: { ...narrator, character: null } },
      { narrator: { ...narrator, person: null, character: null } },
      { narrator: null },
    ];
    for (const answered of answers) {
      expect(narratorAnswer.parse(answered)).toEqual(answered);
    }
  });

  test.each([
    { name: 'an unknown person', changed: { person: 'fourth' } },
    { name: 'a character with no name', changed: { character: { id: CARD_ID } } },
    { name: 'no marks of a human', changed: { humanFields: undefined } },
  ])('is refused with $name', ({ changed }) => {
    const answered = { narrator: { ...narrator, ...changed } };
    expect(narratorAnswer.safeParse(answered).success).toBe(false);
  });
});

describe('the answer with the changes', () => {
  const { project, language } = answer;
  const change: ChangeView = {
    version: 4,
    at: 1_764_000_000_000,
    changedBy: 'human',
    rows: [
      {
        changeId: '019a4d6e-2f00-7000-8000-000000000041',
        factId: character.id,
        fact: 'character',
        label: character.sourceName,
        sceneId: null,
        language: null,
        before: { gender: null },
        after: { gender: 'female' },
      },
      {
        changeId: '019a4d6e-2f00-7000-8000-000000000042',
        factId: unspoken.id,
        fact: 'address',
        label: { lineKind: 'narration' },
        sceneId: null,
        language,
        before: null,
        after: { form: 'você' },
      },
    ],
    lines: 3,
    waiting: 2,
    waitingKept: 1,
  };
  const line: ChangeLine = {
    lineId: '019a4d6e-2f00-7000-8000-000000000051',
    sceneId: '019a4d6e-2f00-7000-8000-000000000061',
    sceneKey: 'scene_1',
    sceneTitle: 'The beginning',
    position: 0,
    speaker: 'アキ',
    source: '鍵だ。',
    text: 'É a chave.',
    lastChangedBy: 'model',
    isWaiting: true,
  };

  test('holds each with what it changed and its lines counted', () => {
    const changes = { project, language, changes: [change] };
    expect(changesAnswer.parse(changes)).toEqual(changes);
    const alone = { project, language, change: { ...change, severalBearers: 1 } };
    expect(changeAnswer.parse(alone)).toEqual(alone);
  });

  test('holds the lines of one, one without a scene and a translation among them', () => {
    const scene = { sceneId: null, sceneKey: null, sceneTitle: null };
    const bare = { ...line, ...scene, speaker: null, text: null, lastChangedBy: null };
    const lines = { language, lines: [line, { ...bare, isWaiting: false }] };
    expect(changeLinesAnswer.parse(lines)).toEqual(lines);
  });
});
