import { promptNames } from '@mythori/shared/schemas/project/prompt-names.ts';
import { describe, expect, test } from 'vitest';
import { promptNamesOf } from '../../../tools/names/prompt-names.ts';
import type { EarlierCharacter, EarlierRows, EarlierTerm } from '../../../types/earlier.ts';
import { characterRow, projectRows, refusalFrom, termRow } from '../../project-rows.ts';

const NEVER_SHOWN = 'the game never shows their gender: word every line so that no form shows one';

/** The names as their own schema takes them, so no test holds a name the database would refuse. */
function mappedFrom(change: Partial<EarlierRows>) {
  const { names, mapped } = promptNamesOf(projectRows(change));
  return { names: promptNames.parse(names), mapped };
}

function characterFrom(change: Partial<EarlierCharacter>) {
  return mappedFrom({ characters: [characterRow(change)] }).names[0];
}

function termFrom(change: Partial<EarlierTerm>) {
  return mappedFrom({ glossary: [termRow(change)] }).names[0];
}

test('the characters come first, then the terms, each in the order of the file', () => {
  const { names, mapped } = mappedFrom({
    characters: [characterRow({ id: '이순신' }), characterRow({ id: 'Анна' })],
    glossary: [termRow({ source: '港' }), termRow({ source: '朝' })],
  });
  expect(names.map(({ kind, source }) => [kind, source])).toEqual([
    ['character', '이순신'],
    ['character', 'Анна'],
    ['term', '港'],
    ['term', '朝'],
  ]);
  const leftOut = { termsWithoutSource: 0, termsWithOtherName: 0 };
  expect(mapped).toEqual({ characters: 2, terms: 2, ...leftOut });
});

/** What a person wrote on a character's card. */
const OWN = { speechStyle: 'Говорит коротко.', personality: 'x', translationNotes: 'На «ты».' };

describe('a character', () => {
  test('of whom nothing more is known is a name alone', () => {
    expect(characterFrom({})).toEqual({
      kind: 'character',
      source: '灯台守',
      aliases: [],
      target: null,
      note: null,
      mentionNote: null,
    });
  });

  test('has its other names that hold a letter, each once', () => {
    const aliases = JSON.stringify(['？？？', '灯台守', 'おじさん', '', 'おじさん', '№7', '𠮷']);
    expect(characterFrom({ aliases })?.aliases).toEqual(['おじさん', '𠮷']);
  });

  const TARGETS = [
    { nameTarget: 'Смотритель', target: 'Смотритель' },
    { nameTarget: '', target: null },
    { nameTarget: ' ', target: null },
    { nameTarget: null, target: null },
  ];

  test.each(TARGETS)('whose agreed name is $nameTarget has $target', ({ nameTarget, target }) => {
    expect(characterFrom({ nameTarget })?.target).toBe(target);
  });

  const GENDERS = [
    { gender: 'm', lockedFields: '[]', note: 'male' },
    { gender: 'f', lockedFields: '["gender"]', note: 'female' },
    { gender: 'other', lockedFields: '[]', note: 'non-binary' },
    { gender: null, lockedFields: '["nameTarget"]', note: null },
    { gender: null, lockedFields: '["nameTarget","gender"]', note: NEVER_SHOWN },
  ];

  test.each(GENDERS)(
    'of the gender $gender, with $lockedFields for a person, is told as $note in both notes',
    ({ gender, lockedFields, note }) => {
      expect(characterFrom({ gender, lockedFields })).toMatchObject({ note, mentionNote: note });
    },
  );

  const DESCRIBED = { speechStyle: 'Rasch.', personality: 'x', translationNotes: 'Mit «du».' };
  const BOTH_LOCKED = ['translationNotes', 'speechStyle'];
  const SPEECH_LOCKED = ['speechStyle', 'gender'];

  const NOTES = [
    {
      locked: [],
      profile: { described: DESCRIBED },
      note: 'male; Rasch.; Mit «du».',
      mentionNote: 'male',
    },
    {
      locked: BOTH_LOCKED,
      profile: { described: DESCRIBED },
      note: 'male; Rasch.; Mit «du».',
      mentionNote: 'male; Mit «du».',
    },
    {
      locked: BOTH_LOCKED,
      profile: { ...OWN, described: DESCRIBED },
      note: 'male; Говорит коротко.; На «ты».',
      mentionNote: 'male; На «ты».',
    },
    {
      locked: SPEECH_LOCKED,
      profile: { ...OWN, described: DESCRIBED },
      note: 'male; Говорит коротко.; Mit «du».',
      mentionNote: 'male',
    },
    {
      locked: SPEECH_LOCKED,
      profile: { speechStyle: '', described: DESCRIBED },
      note: 'male; Mit «du».',
      mentionNote: 'male',
    },
    { locked: [], profile: OWN, note: 'male', mentionNote: 'male' },
    {
      locked: [],
      profile: { described: { speechStyle: '' } },
      note: 'male',
      mentionNote: 'male',
    },
  ];

  test.each(NOTES)(
    "is told a person's words for $locked, and else the description: $note",
    ({ locked, profile, note, mentionNote }) => {
      const lockedFields = JSON.stringify(locked);
      const stored = { gender: 'm', lockedFields, profile: JSON.stringify(profile) };
      expect(characterFrom(stored)).toMatchObject({ note, mentionNote });
    },
  );

  const OTHER_FORMS = [
    { column: 'aliases', change: { aliases: '["тайна"' } },
    { column: 'locked_fields', change: { lockedFields: '{"тайна":1}' } },
    { column: 'profile', change: { profile: '["тайна"]' } },
    { column: 'profile', change: { profile: '{"speechStyle":["тайна"]}' } },
    { column: 'profile', change: { profile: '{"described":"тайна"}' } },
    { column: 'profile', change: { profile: '{"described":{"translationNotes":["тайна"]}}' } },
  ];

  test.each(OTHER_FORMS)(
    'is refused by the number of its row for: $change',
    ({ column, change }) => {
      const character = characterRow({ rowNumber: 17, id: 'тайна', ...change });
      const { reason, message } = refusalFrom(() =>
        promptNamesOf(projectRows({ characters: [character] })),
      );
      expect(reason).toBe('not_this_format');
      expect(message).toContain(`the column ${column} of the table app_characters`);
      expect(message).toMatch(/in the row 17$/);
      expect(message).not.toContain('тайна');
    },
  );
});

describe('a term', () => {
  test("has its note only when it is a person's", () => {
    const term = { kind: 'term', source: '港', aliases: [], target: 'порт', mentionNote: null };
    expect(termFrom({ note: 'не «гавань»', locked: 1 })).toEqual({ ...term, note: 'не «гавань»' });
    expect(termFrom({ note: 'место', locked: 0 })).toEqual({ ...term, note: null });
  });

  test('has no note and no translation where the file has a blank one', () => {
    expect(termFrom({ note: ' ', target: '', locked: 1 })).toMatchObject({
      target: null,
      note: null,
    });
  });

  test('without a source is left out and counted', () => {
    const glossary = [termRow({ source: '' }), termRow(), termRow({ source: ' ' })];
    const { names, mapped } = mappedFrom({ glossary });
    expect(names).toHaveLength(1);
    const leftOut = { termsWithoutSource: 2, termsWithOtherName: 0 };
    expect(mapped).toEqual({ characters: 0, terms: 1, ...leftOut });
  });

  // The one term for the bare name forbids «Маша», which is no form of either name.
  const GLOSSARY = [
    termRow({ source: 'Mary', target: 'Мария', forbidden: '["Маша"]' }),
    termRow({ source: 'friends of Mary', target: 'друзья Марии' }),
    termRow({ source: 'letter to Mary', target: 'письмо Маше' }),
    termRow({ source: 'boat', target: 'лодка' }),
  ];

  test("writes a character's name as the card does, and is left out and counted where it cannot", () => {
    const characters = [characterRow({ id: 'Mary', nameTarget: 'Мэри' })];
    const { names, mapped } = mappedFrom({ characters, glossary: GLOSSARY });
    expect(names.map(({ source, target }) => [source, target])).toEqual([
      ['Mary', 'Мэри'],
      ['Mary', 'Мэри'],
      ['boat', 'лодка'],
    ]);
    const leftOut = { termsWithoutSource: 0, termsWithOtherName: 2 };
    expect(mapped).toEqual({ characters: 1, terms: 2, ...leftOut });
  });

  test("stays as stored beside the player's card, which other names of it tell", () => {
    const player = { id: 'Mary', nameTarget: 'Мэри', aliases: '["???","{0}"]' };
    const { names, mapped } = mappedFrom({
      characters: [characterRow(player)],
      glossary: GLOSSARY,
    });
    expect(names.slice(1).map(({ target }) => target)).toEqual(GLOSSARY.map((row) => row.target));
    expect(mapped.termsWithOtherName).toBe(0);
  });

  test('is refused by its number when its forbidden forms are no list of texts', () => {
    const glossary = [termRow({ id: 23, source: 'тайна', forbidden: '{"тайна":1}' })];
    const { reason, message } = refusalFrom(() => promptNamesOf(projectRows({ glossary })));
    expect(reason).toBe('not_this_format');
    expect(message).toContain('the column forbidden of the table app_glossary');
    expect(message).toMatch(/in the row 23$/);
    expect(message).not.toContain('тайна');
  });
});
