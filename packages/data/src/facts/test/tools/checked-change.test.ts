import { randomUUIDv7 } from 'node:crypto';
import {
  FACT_LIST_LIMIT,
  FACT_TEXT_MAX_CHARACTERS,
} from '@mythori/shared/schemas/project/facts.ts';
import { KEY_MAX_CHARACTERS } from '@mythori/shared/schemas/project/projects.ts';
import type { Bearer, TermForms } from '@mythori/shared/types/project/facts.ts';
import { describe, expect, test } from 'vitest';
import { checkedChange } from '../../tools/checked-change.ts';
import type { FactChange, FactWrite } from '../../types/facts.ts';
import { humanChange } from '../human-changes.ts';

const ID = randomUUIDv7();

const TERM: FactWrite = { fact: 'term', id: ID, set: { target: '항구' } };

/** Every text a human may change: its greatest length, and the write with it. */
const TEXTS: [string, number, (text: string) => FactWrite][] = [
  [
    "a card's description",
    FACT_TEXT_MAX_CHARACTERS,
    (description) => ({ fact: 'character', id: ID, set: { description } }),
  ],
  ["a card's name", KEY_MAX_CHARACTERS, (name) => ({ fact: 'character', id: ID, set: { name } })],
  [
    "a card's manner",
    FACT_TEXT_MAX_CHARACTERS,
    (manner) => ({ fact: 'character', id: ID, set: { manner } }),
  ],
  [
    "a card's note",
    FACT_TEXT_MAX_CHARACTERS,
    (note) => ({ fact: 'character', id: ID, set: { note } }),
  ],
  [
    "a term's translation",
    FACT_TEXT_MAX_CHARACTERS,
    (target) => ({ fact: 'term', id: ID, set: { target } }),
  ],
  [
    "a term's form for a woman",
    FACT_TEXT_MAX_CHARACTERS,
    (female) => ({ fact: 'term', id: ID, set: { forms: { female } } }),
  ],
  ["a term's note", FACT_TEXT_MAX_CHARACTERS, (note) => ({ fact: 'term', id: ID, set: { note } })],
  [
    'a form of address',
    FACT_TEXT_MAX_CHARACTERS,
    (form) => ({ fact: 'address', id: ID, set: { form } }),
  ],
];

describe('checkedChange', () => {
  test('gives a copy of a change it takes, the objects in it copied too', () => {
    const change = humanChange({ fact: 'character', id: ID, set: { gender: 'male', name: null } });
    const asked = structuredClone(change);
    const checked = checkedChange(change);
    Object.assign(change.source, { changedBy: 'on_human_word' });
    Object.assign(change.write.set, { name: 'changed' });
    expect(checked).toEqual(asked);
  });

  test('gives the ids of a scene and its narrator as the database does', () => {
    const set = { person: 'first', characterId: ID } as const;
    const write: FactWrite = { fact: 'narrator', sceneId: ID, set };
    const capitals = { sceneId: ID.toUpperCase(), set: { ...set, characterId: ID.toUpperCase() } };
    expect(checkedChange(humanChange({ ...write, ...capitals }))?.write).toEqual(write);
  });

  test("copies a term's bearers and forms, which the caller may change meanwhile", () => {
    const [characterId, sceneId] = [randomUUIDv7(), randomUUIDv7()];
    const bearers = [{ characterId, firstSceneId: sceneId, lastSceneId: sceneId }];
    const forms: TermForms = { female: '여왕' };
    const change = humanChange({ fact: 'term', id: ID, set: { bearers, forms } });
    const asked = structuredClone(change);
    const checked = checkedChange(change);
    Object.assign(bearers[0] ?? {}, { characterId: ID });
    bearers.push({ characterId: ID, firstSceneId: sceneId, lastSceneId: sceneId });
    Object.assign(forms, { female: 'changed', male: 'changed' });
    expect(checked).toEqual(asked);
  });

  test('takes as many bearers as a list of a fact holds, each once', () => {
    const cards = Array.from({ length: FACT_LIST_LIMIT + 1 }, () => ({
      characterId: randomUUIDv7(),
    }));
    const isTaken = (bearers: Bearer[]) =>
      checkedChange(humanChange({ fact: 'term', id: ID, set: { bearers } })) !== null;
    expect(isTaken(cards.slice(1))).toBe(true);
    expect(isTaken(cards)).toBe(false);
  });

  test.each(TEXTS)(
    '%s: takes up to %d characters, and none the database cannot keep',
    (_name, longest, writeWith) => {
      const isTaken = (text: string) => checkedChange(humanChange(writeWith(text))) !== null;
      expect(isTaken('字'.repeat(longest))).toBe(true);
      for (const text of ['字'.repeat(longest + 1), 'a\u0000b', 'a\uD83Db', '', ' \n']) {
        expect(isTaken(text)).toBe(false);
      }
    },
  );

  test('takes a reason as long as a text of a fact, and none longer or blank', () => {
    const isTaken = (reason: string) => checkedChange(humanChange(TERM, { reason })) !== null;
    expect(isTaken('字'.repeat(FACT_TEXT_MAX_CHARACTERS))).toBe(true);
    for (const reason of ['字'.repeat(FACT_TEXT_MAX_CHARACTERS + 1), '', ' \n']) {
      expect(isTaken(reason)).toBe(false);
    }
  });

  test.each<FactWrite>([
    {
      fact: 'character',
      id: ID,
      set: { isRole: true, gender: null, description: null, name: null, manner: null, note: null },
    },
    {
      fact: 'term',
      id: ID,
      set: {
        termKind: null,
        bearers: [],
        target: null,
        forms: { male: null, female: null, other: null },
        note: null,
      },
    },
    { fact: 'address', id: ID, set: { form: null } },
    { fact: 'narrator', sceneId: ID, set: { person: null, characterId: null } },
  ])('takes every field emptied: $fact', (write) => {
    expect(checkedChange(humanChange(write))?.write).toEqual(write);
  });

  test('gives the language in its canonical form, and the id of the fact as the database does', () => {
    const write = { ...TERM, id: ID.toUpperCase() };
    expect(checkedChange(humanChange(write, { language: 'KO-kr' }))).toMatchObject({
      language: 'ko-KR',
      write: { id: ID },
    });
  });

  // Typed as never: the type would refuse most of them before the check could.
  test.each<[string, FactChange]>([
    ['a field only another fact has', humanChange({ ...TERM, set: { name: '항구' } as never })],
    ['a field no human changes', humanChange({ ...TERM, set: { forbidden: [] } as never })],
    [
      'a gender outside its list',
      humanChange({ fact: 'character', id: ID, set: { gender: 'unknown' as never } }),
    ],
    [
      'a role that is neither so nor not',
      humanChange({ fact: 'character', id: ID, set: { isRole: null as never } }),
    ],
    ['a kind of term outside its list', humanChange({ ...TERM, set: { termKind: 'x' as never } })],
    [
      'a form for a gender that has none',
      humanChange({ ...TERM, set: { forms: { not_shown: '항구' } as never } }),
    ],
    [
      'a form that is no text',
      humanChange({ ...TERM, set: { forms: { female: ['항구'] } as never } }),
    ],
    ['bearers that are no list', humanChange({ ...TERM, set: { bearers: null as never } })],
    [
      'a bearer whose id is none',
      humanChange({ ...TERM, set: { bearers: [{ characterId: 'x' }] } }),
    ],
    [
      'a stretch with no end',
      humanChange({ ...TERM, set: { bearers: [{ characterId: ID, firstSceneId: ID }] } }),
    ],
    [
      'a bearer twice, once in capitals',
      humanChange({
        ...TERM,
        set: { bearers: [{ characterId: ID }, { characterId: ID.toUpperCase() }] },
      }),
    ],
    [
      'a narrator in a person outside its list',
      humanChange({ fact: 'narrator', sceneId: ID, set: { person: 'fourth' as never } }),
    ],
    ['a scene whose id is none', humanChange({ fact: 'narrator', sceneId: 'scene', set: {} })],
    ['a fact of no kind', humanChange({ ...TERM, fact: 'scene' as never })],
    ['an id that is none', humanChange({ ...TERM, id: 'harbour' })],
    ['a project whose id is none', humanChange(TERM, { projectId: 'project' })],
    ['a language that is no tag', humanChange(TERM, { language: 'no tag' })],
    ['a reason the database cannot keep', humanChange(TERM, { reason: 'a\u0000b' })],
    [
      'a change a model makes',
      humanChange(TERM, { source: { changedBy: 'model' as never, authorId: randomUUIDv7() } }),
    ],
    [
      'an author whose id is none',
      humanChange(TERM, { source: { changedBy: 'human', authorId: 'someone' } }),
    ],
  ])('refuses %s', (_name, change) => {
    expect(checkedChange(change)).toBeNull();
  });
});
