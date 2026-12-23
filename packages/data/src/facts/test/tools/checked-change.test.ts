import { randomUUIDv7 } from 'node:crypto';
import { FACT_TEXT_MAX_CHARACTERS } from '@mythori/shared/schemas/project/facts.ts';
import { KEY_MAX_CHARACTERS } from '@mythori/shared/schemas/project/projects.ts';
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
    { fact: 'term', id: ID, set: { target: null, note: null } },
    { fact: 'address', id: ID, set: { form: null } },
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
