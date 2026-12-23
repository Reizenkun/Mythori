import { randomUUIDv7 } from 'node:crypto';
import { FACT_LIST_LIMIT } from '@mythori/shared/schemas/project/facts.ts';
import { describe, expect, test } from 'vitest';
import { checkedFacts, refusalBeside } from '../../tools/checked-facts.ts';
import type { NewFacts } from '../../types/facts.ts';
import {
  fullFacts,
  LONG_LIST,
  newAddress,
  newCharacter,
  newFacts,
  newTerm,
  TEXTS,
} from '../new-facts.ts';

const PROJECT = randomUUIDv7();
const NOTHING_STORED = { ids: [], characters: [], voices: [] };

/** The places the facts are refused at for a value of theirs; null when they are taken. */
function refusedPaths(facts: NewFacts): string[] | null {
  const checked = checkedFacts(facts);
  if (checked.kind === 'taken') {
    return null;
  }
  expect(checked.reason).toBe('value_refused');
  return checked.issues.map(({ path }) => path);
}

describe('checkedFacts', () => {
  test('gives a copy of facts it takes, their lists copied too', () => {
    const facts = fullFacts(PROJECT);
    const checked = checkedFacts(facts);
    expect(checked).toEqual({ kind: 'taken', facts });
    facts.characters[0]?.aliases.push('another');
    facts.terms.length = 0;
    expect(checked).not.toEqual({ kind: 'taken', facts });
  });

  test('takes no facts at all', () => {
    expect(refusedPaths(newFacts(PROJECT))).toBeNull();
  });

  test.each(TEXTS)(
    '%s: takes up to %d characters, and none the database cannot keep',
    (path, longest, listsWith) => {
      const pathsWith = (text: string) => refusedPaths(newFacts(PROJECT, listsWith(text)));
      expect(pathsWith('字'.repeat(longest))).toBeNull();
      for (const text of ['字'.repeat(longest + 1), 'a\u0000b', 'a\uD83Db', '', ' \n']) {
        expect(new Set(pathsWith(text))).toEqual(new Set([path]));
      }
    },
  );

  test('takes a list of the greatest length and none longer', () => {
    const list = LONG_LIST.slice(0, FACT_LIST_LIMIT);
    const withLists = (words: string[]) =>
      newFacts(PROJECT, {
        characters: [newCharacter({ aliases: words })],
        terms: [newTerm({ forbidden: words })],
      });
    expect(refusedPaths(withLists(list))).toBeNull();
    const paths = ['characters.0.aliases', 'terms.0.forbidden'];
    expect(refusedPaths(withLists(LONG_LIST))).toEqual(paths);
  });

  // Typed as never: the type would refuse them before the check could.
  test.each<[string, NewFacts, string]>([
    [
      "a card's field a human set that only a term has",
      newFacts(PROJECT, {
        characters: [newCharacter({ humanFields: ['name', 'target' as never] })],
      }),
      'characters.0.humanFields.1',
    ],
    [
      "a term's that only a card has",
      newFacts(PROJECT, { terms: [newTerm({ humanFields: ['name' as never] })] }),
      'terms.0.humanFields.0',
    ],
    [
      "a form of address's that only a term has",
      newFacts(PROJECT, { addresses: [newAddress({ humanFields: ['note' as never] })] }),
      'addresses.0.humanFields.0',
    ],
    [
      'a gender outside its list',
      newFacts(PROJECT, { characters: [newCharacter({ gender: 'unknown' as never })] }),
      'characters.0.gender',
    ],
    [
      'a kind of term outside its list',
      newFacts(PROJECT, { terms: [newTerm({ termKind: 'deity' as never })] }),
      'terms.0.termKind',
    ],
    [
      'a kind that no line has',
      newFacts(PROJECT, { addresses: [newAddress({ voice: { lineKind: 'song' as never } })] }),
      'addresses.0.voice',
    ],
    [
      'a voice that is a speaker and a kind of lines',
      newFacts(PROJECT, {
        addresses: [newAddress({ voice: { speakerId: PROJECT, lineKind: 'system' } })],
      }),
      'addresses.0.voice',
    ],
    [
      'a field it does not know',
      newFacts(PROJECT, { terms: [{ ...newTerm(), forms: {} } as never] }),
      'terms.0',
    ],
    [
      'an id that is none',
      newFacts(PROJECT, { terms: [newTerm({ id: 'harbour' })] }),
      'terms.0.id',
    ],
  ])('refuses %s', (_name, facts, path) => {
    expect(new Set(refusedPaths(facts))).toEqual(new Set([path]));
  });
});

describe('refusalBeside', () => {
  test('is none for facts that repeat nothing, a term of the source of another among them', () => {
    const facts = fullFacts(PROJECT);
    facts.terms.push(newTerm({ source: facts.terms[0]?.source ?? '' }));
    expect(refusalBeside(facts, NOTHING_STORED)).toBeNull();
  });

  test('names every place where an id, a name of a card or a voice stands again', () => {
    const [card, term] = [newCharacter(), newTerm()];
    const facts = newFacts(PROJECT, {
      characters: [card, newCharacter(), newCharacter({ sourceName: 'stored' })],
      terms: [term, newTerm({ id: card.id })],
      addresses: [
        newAddress({ id: term.id }),
        newAddress(),
        newAddress({ voice: { speakerId: card.id } }),
        newAddress({ voice: { lineKind: 'system' } }),
      ],
    });
    const stored = {
      ids: [card.id],
      characters: [{ id: randomUUIDv7(), sourceName: 'stored' }],
      voices: ['system'],
    };
    const refusal = refusalBeside(facts, stored);
    expect(refusal).toMatchObject({ kind: 'refused', reason: 'exists' });
    expect(refusal?.issues.map(({ path }) => path)).toEqual([
      'characters.0.id',
      'terms.1.id',
      'addresses.0.id',
      'characters.1.sourceName',
      'characters.2.sourceName',
      'addresses.1.voice',
      'addresses.3.voice',
    ]);
  });

  test('takes a voice whose speaker is a card given or stored, and names one that is neither', () => {
    const [given, storedId, term] = [newCharacter(), randomUUIDv7(), newTerm()];
    const voices = [given.id, storedId, term.id, randomUUIDv7()];
    const facts = newFacts(PROJECT, {
      characters: [given],
      terms: [term],
      addresses: voices.map((speakerId) => newAddress({ voice: { speakerId } })),
    });
    const stored = { ...NOTHING_STORED, characters: [{ id: storedId, sourceName: 'stored' }] };
    expect(refusalBeside(facts, stored)).toEqual({
      kind: 'refused',
      reason: 'value_refused',
      issues: [
        { path: 'addresses.2.voice.speakerId', message: expect.any(String) },
        { path: 'addresses.3.voice.speakerId', message: expect.any(String) },
      ],
    });
  });
});

// The database gives every id back in small letters.
describe('an id in capital letters', () => {
  const ID = randomUUIDv7();
  const IN_CAPITALS = ID.toUpperCase();

  function refusalOf(facts: NewFacts, stored: Parameters<typeof refusalBeside>[1]) {
    const checked = checkedFacts(facts);
    return checked.kind === 'taken' ? refusalBeside(checked.facts, stored) : checked;
  }

  test('names the stored card it is the id of', () => {
    const voiced = newAddress({ voice: { speakerId: IN_CAPITALS } });
    const stored = { ...NOTHING_STORED, characters: [{ id: ID, sourceName: 'stored' }] };
    expect(refusalOf(newFacts(PROJECT, { addresses: [voiced] }), stored)).toBeNull();
  });

  test('is the second one beside the same id in small letters', () => {
    const lists = {
      characters: [newCharacter({ id: ID })],
      terms: [newTerm({ id: IN_CAPITALS })],
    };
    expect(refusalOf(newFacts(PROJECT, lists), NOTHING_STORED)).toEqual({
      kind: 'refused',
      reason: 'exists',
      issues: [{ path: 'terms.0.id', message: expect.any(String) }],
    });
  });
});
