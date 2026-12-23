import { factsBundle } from '@mythori/shared/contract/facts-bundle.ts';
import { describe, expect, test } from 'vitest';
import { factsBundleOf } from '../../tools/facts-bundle.ts';
import type {
  EarlierAddress,
  EarlierCharacter,
  EarlierRows,
  EarlierTerm,
} from '../../types/earlier.ts';
import { addressRow, characterRow, projectRows, refusalFrom, termRow } from '../project-rows.ts';

const PROJECT = { mark: 'p1:1000', language: 'ru' };
const NONE = { all: 0, byHuman: 0 };

/** The facts as the bundle's schema takes them, so no test holds one the writer would refuse. */
function mappedFrom(change: Partial<EarlierRows>) {
  const { facts, mapped } = factsBundleOf(projectRows(change), PROJECT);
  return { facts: factsBundle.parse(facts), mapped };
}

function characterFrom(change: Partial<EarlierCharacter>) {
  return mappedFrom({ characters: [characterRow(change)] }).facts.characters[0];
}

function termFrom(change: Partial<EarlierTerm>) {
  return mappedFrom({ glossary: [termRow(change)] }).facts.terms[0];
}

/** The forms of a project whose one character has a card. */
function addressesFrom(...addresses: Partial<EarlierAddress>[]) {
  const characters = [characterRow()];
  const { facts, mapped } = mappedFrom({ characters, addresses: addresses.map(addressRow) });
  return { kept: facts.addresses, leftOut: mapped.addresses };
}

test('a project with no fact gives an empty bundle under its mark and in its language', () => {
  expect(mappedFrom({})).toEqual({
    facts: { format: 1, ...PROJECT, characters: [], terms: [], addresses: [] },
    mapped: {
      cardsWithoutName: NONE,
      termsWithoutSource: 0,
      cardsWithLockedEmptyGender: 0,
      addresses: { towardOne: NONE, withoutCard: NONE, ofUnknownKind: NONE },
    },
  });
});

describe('a character', () => {
  test('of whom nothing more is known is a name alone, and nothing of it is a human word', () => {
    expect(characterFrom({})).toEqual({
      key: '灯台守',
      sourceName: '灯台守',
      aliases: [],
      gender: null,
      description: null,
      name: null,
      manner: null,
      note: null,
      byHuman: [],
    });
  });

  test('has its other names that hold a letter, each once', () => {
    const aliases = JSON.stringify(['？？？', '灯台守', 'おじさん', '', 'おじさん', '№7', '𠮷']);
    expect(characterFrom({ aliases })?.aliases).toEqual(['おじさん', '𠮷']);
  });

  test.each([
    { gender: 'm', kept: 'male' },
    { gender: 'f', kept: 'female' },
    { gender: 'other', kept: 'other' },
    { gender: 'unknown', kept: null },
    { gender: null, kept: null },
  ])('of the gender $gender is $kept', ({ gender, kept }) => {
    expect(characterFrom({ gender })?.gender).toBe(kept);
  });

  test("has an empty gender a person locked as that person's, and it is counted", () => {
    const { facts, mapped } = mappedFrom({
      characters: [
        characterRow({ id: 'Анна', lockedFields: '["gender","nameTarget"]' }),
        characterRow({ id: '이순신', gender: 'm', lockedFields: '["gender"]' }),
        characterRow({ id: '灯台守', lockedFields: '["nameTarget"]' }),
      ],
    });
    const genders = facts.characters.map(({ gender, byHuman }) => ({ gender, byHuman }));
    expect(genders).toEqual([
      { gender: null, byHuman: ['gender', 'name'] },
      { gender: 'male', byHuman: ['gender'] },
      { gender: null, byHuman: ['name'] },
    ]);
    expect(mapped.cardsWithLockedEmptyGender).toBe(1);
  });

  test.each([
    { nameTarget: 'Смотритель', name: 'Смотритель' },
    { nameTarget: '', name: null },
    { nameTarget: ' ', name: null },
    { nameTarget: null, name: null },
  ])('whose agreed name is $nameTarget is named $name', ({ nameTarget, name }) => {
    expect(characterFrom({ nameTarget })?.name).toBe(name);
  });

  // Each text under its name in the file, and under its name in the bundle.
  const TEXTS = [
    { field: 'speechStyle', kept: 'manner' },
    { field: 'translationNotes', kept: 'note' },
    { field: 'personality', kept: 'description' },
  ] as const;

  describe.each(TEXTS)('with $field in the file has as its $kept', ({ field, kept }) => {
    const textFrom = (profile: object, locked: string[]) => {
      const lockedFields = JSON.stringify(locked);
      const character = characterFrom({ profile: JSON.stringify(profile), lockedFields });
      return { text: character?.[kept], byHuman: character?.byHuman };
    };
    const described = { [field]: 'Beschrieben.' };

    test("a person's text when it is locked, though a model described it too", () => {
      const own = { [field]: 'Своё.', described };
      expect(textFrom(own, [field])).toEqual({ text: 'Своё.', byHuman: [kept] });
    });

    test("a model's text when it is not locked, though a person's stands beside it", () => {
      const own = { [field]: 'Своё.', described };
      expect(textFrom(own, [])).toEqual({ text: 'Beschrieben.', byHuman: [] });
    });

    test("a model's text as a person's word when it is locked with none of his", () => {
      expect(textFrom({ described }, [field])).toEqual({ text: 'Beschrieben.', byHuman: [kept] });
    });

    test("nothing, by a person's word, when he left it empty and locked it", () => {
      const emptied = { [field]: '', described };
      expect(textFrom(emptied, [field])).toEqual({ text: null, byHuman: [kept] });
    });

    test('nothing when neither wrote it', () => {
      expect(textFrom({ described: { [field]: ' ' } }, [])).toEqual({ text: null, byHuman: [] });
      expect(textFrom({}, [])).toEqual({ text: null, byHuman: [] });
    });
  });

  test("tells each field a person locked, and not the character's group", () => {
    const lockedFields = JSON.stringify([
      'tier',
      'translationNotes',
      'speechStyle',
      'personality',
      'gender',
      'nameTarget',
    ]);
    const byHuman = ['gender', 'description', 'name', 'manner', 'note'];
    expect(characterFrom({ lockedFields })?.byHuman).toEqual(byHuman);
  });

  test.each([
    { column: 'aliases', change: { aliases: '["тайна"' } },
    { column: 'locked_fields', change: { lockedFields: '{"тайна":1}' } },
    { column: 'profile', change: { profile: '["тайна"]' } },
    { column: 'profile', change: { profile: '{"personality":["тайна"]}' } },
    { column: 'profile', change: { profile: '{"described":"тайна"}' } },
    { column: 'profile', change: { profile: '{"described":{"personality":["тайна"]}}' } },
  ])('is refused by the number of its row for: $change', ({ column, change }) => {
    const characters = [characterRow({ rowNumber: 17, id: 'тайна', ...change })];
    const { reason, message } = refusalFrom(() =>
      factsBundleOf(projectRows({ characters }), PROJECT),
    );
    expect(reason).toBe('not_this_format');
    expect(message).toContain(`the column ${column} of the table app_characters`);
    expect(message).toMatch(/in the row 17$/);
    expect(message).not.toContain('тайна');
  });
});

describe('a card with no name', () => {
  const nameless = [
    characterRow({ rowNumber: 1, id: '', aliases: '[""]' }),
    characterRow({ rowNumber: 2, id: ' \u3000', lockedFields: '["gender"]' }),
  ];
  const named = [
    characterRow({ rowNumber: 3, id: 'Анна', lockedFields: '["gender"]' }),
    characterRow({ rowNumber: 4, nameTarget: 'Смотритель' }),
  ];

  test('is left out and counted, with whether a human locked a field of it', () => {
    const { facts, mapped } = mappedFrom({ characters: [...nameless, ...named] });
    const alone = mappedFrom({ characters: named });
    expect(facts).toEqual(alone.facts);
    expect(facts.characters.map(({ key }) => key)).toEqual(['Анна', '灯台守']);
    // The gender locked empty on such a card is nobody's: the one counted is of a card with a name.
    expect(alone.mapped).toMatchObject({ cardsWithoutName: NONE, cardsWithLockedEmptyGender: 1 });
    expect(mapped).toEqual({ ...alone.mapped, cardsWithoutName: { all: 2, byHuman: 1 } });
  });

  test('is no card for a form of address', () => {
    const { facts, mapped } = mappedFrom({
      characters: [...nameless, ...named],
      addresses: [
        addressRow({ speaker: '' }),
        addressRow({ speaker: ' \u3000', origin: 'user' }),
        addressRow(),
      ],
    });
    expect(facts.addresses.map(({ key }) => key)).toEqual(['灯台守']);
    expect(mapped.addresses).toMatchObject({ withoutCard: { all: 2, byHuman: 1 } });
  });

  test('is refused by the number of its row when its locked fields are no list of texts', () => {
    const characters = [characterRow({ rowNumber: 17, id: '', lockedFields: '{"тайна":1}' })];
    const { reason, message } = refusalFrom(() =>
      factsBundleOf(projectRows({ characters }), PROJECT),
    );
    expect(reason).toBe('not_this_format');
    expect(message).toMatch(
      /the column locked_fields of the table app_characters.* in the row 17$/,
    );
    expect(message).not.toContain('тайна');
  });
});

describe('a term', () => {
  test('is kept with its translations, its note and whose word it is', () => {
    const stored = { id: 23, forbidden: '["гавань"," ","причал"]', note: 'место у моря' };
    const term = {
      key: '23',
      source: '港',
      termKind: null,
      target: 'порт',
      forbidden: ['гавань', 'причал'],
      note: 'место у моря',
    };
    expect(termFrom({ ...stored, locked: 1 })).toEqual({ ...term, isByHuman: true });
    expect(termFrom({ ...stored, locked: 0 })).toEqual({ ...term, isByHuman: false });
  });

  test('is kept with no translation and no note where the file has a blank one', () => {
    expect(termFrom({ target: ' ', note: '', locked: 1 })).toMatchObject({
      source: '港',
      target: null,
      note: null,
      isByHuman: true,
    });
  });

  test.each([
    { kind: 'person', kept: 'person' },
    { kind: 'place', kept: 'place' },
    { kind: 'item', kept: 'item' },
    { kind: 'ability', kept: 'ability' },
    { kind: 'organization', kept: 'organization' },
    { kind: 'other', kept: 'other' },
    { kind: 'animal', kept: null },
    { kind: null, kept: null },
  ])('of the kind $kind is of the kind $kept', ({ kind, kept }) => {
    expect(termFrom({ kind })?.termKind).toBe(kept);
  });

  test('without a source is left out and counted', () => {
    const glossary = [termRow({ source: '' }), termRow({ id: 2 }), termRow({ source: ' ' })];
    const { facts, mapped } = mappedFrom({ glossary });
    expect(facts.terms.map(({ key }) => key)).toEqual(['2']);
    expect(mapped.termsWithoutSource).toBe(2);
  });

  test("is as the file holds it, though it writes a character's name otherwise than the card", () => {
    const { facts, mapped } = mappedFrom({
      characters: [characterRow({ id: 'Ann', nameTarget: 'Anna' })],
      glossary: [
        termRow({ id: 1, source: 'Ann', target: 'Anja', forbidden: '["Änne"]', locked: 1 }),
        termRow({ id: 2, source: 'pier of Ann', target: 'Anjas Steg', locked: 1 }),
        termRow({ id: 3, source: 'boat of Ann', target: 'Boot der Änni' }),
        termRow({ id: 4, source: ' ', target: 'nichts' }),
      ],
    });
    // Every term that has a source is there, and none under a word its author did not write.
    expect(
      facts.terms.map(({ key, target, forbidden, isByHuman }) => {
        return { key, target, forbidden, isByHuman };
      }),
    ).toEqual([
      { key: '1', target: 'Anja', forbidden: ['Änne'], isByHuman: true },
      { key: '2', target: 'Anjas Steg', forbidden: [], isByHuman: true },
      { key: '3', target: 'Boot der Änni', forbidden: [], isByHuman: false },
    ]);
    expect(mapped.termsWithoutSource).toBe(1);
  });

  test('is refused by its number when its forbidden forms are no list of texts', () => {
    const glossary = [termRow({ id: 23, source: 'тайна', forbidden: '{"тайна":1}' })];
    const { reason, message } = refusalFrom(() =>
      factsBundleOf(projectRows({ glossary }), PROJECT),
    );
    expect(reason).toBe('not_this_format');
    expect(message).toContain('the column forbidden of the table app_glossary');
    expect(message).toMatch(/in the row 23$/);
    expect(message).not.toContain('тайна');
  });
});

describe('a form of address', () => {
  test("is of a character's voice, or of the lines of a kind that nobody says", () => {
    const quote = '船が着いたよ！';
    const { kept, leftOut } = addressesFrom({ quote }, { speaker: 'kind:narration', quote: ' ' });
    expect(kept).toEqual([
      {
        key: '灯台守',
        voice: { characterKey: '灯台守' },
        form: 'вы',
        quote,
        isByHuman: false,
      },
      {
        key: 'kind:narration',
        voice: { lineKind: 'narration' },
        form: 'вы',
        quote: null,
        isByHuman: false,
      },
    ]);
    expect(leftOut).toEqual({ towardOne: NONE, withoutCard: NONE, ofUnknownKind: NONE });
  });

  test.each([
    { origin: 'user', isByHuman: true },
    { origin: 'model', isByHuman: false },
    { origin: 'translation', isByHuman: false },
  ])('of the origin $origin is a human word: $isByHuman', ({ origin, isByHuman }) => {
    expect(addressesFrom({ origin }).kept).toMatchObject([{ isByHuman }]);
  });

  test.each([
    { why: 'towardOne', address: { toward: 'Анна' } },
    { why: 'withoutCard', address: { speaker: 'Анна' } },
    { why: 'ofUnknownKind', address: { speaker: 'kind:song' } },
  ])('is left out and counted as $why, with whether a human set it', ({ why, address }) => {
    const { kept, leftOut } = addressesFrom(address, { ...address, origin: 'user' });
    expect(kept).toEqual([]);
    const none = { towardOne: NONE, withoutCard: NONE, ofUnknownKind: NONE };
    expect(leftOut).toEqual({ ...none, [why]: { all: 2, byHuman: 1 } });
  });

  test('that fits two reasons is counted by the first', () => {
    const { leftOut } = addressesFrom(
      { speaker: 'Анна', toward: '灯台守', origin: 'user' },
      { speaker: 'kind:song', toward: '灯台守' },
    );
    const others = { withoutCard: NONE, ofUnknownKind: NONE };
    expect(leftOut).toEqual({ towardOne: { all: 2, byHuman: 1 }, ...others });
  });
});
