import { describe, expect, test } from 'vitest';
import { factRows, isDifferent } from '../../src/tools/numbers.ts';

type InFile = Parameters<typeof factRows>[0];

const NONE = { all: 0, byHuman: 0 };

/** A file whose every fact can be carried. */
const WHOLE: InFile = {
  counts: { characters: 4, terms: 9, addressForms: 12, addressFormsByHuman: 7 },
  mapped: {
    termsWithoutSource: 0,
    termsWithOtherName: 0,
    cardsWithoutName: NONE,
    cardsWithLockedEmptyGender: 0,
    addresses: { towardOne: NONE, withoutCard: NONE, ofUnknownKind: NONE },
  },
};

const HUMAN = { humanCharacters: 1, humanTerms: 2 };

describe('the numbers of the facts', () => {
  test('are those of the file when nothing was left out', () => {
    const counts = { ...HUMAN, characters: 4, terms: 9, addresses: 12, humanAddresses: 7 };
    const rows = factRows(WHOLE, counts);
    const plain = { part: 'facts', told: [] };
    expect(rows).toEqual([
      { ...plain, what: 'Characters', inFile: 4, inDatabase: 4 },
      { ...plain, what: 'Terms', inFile: 9, inDatabase: 9 },
      { ...plain, what: 'Forms of address', inFile: 12, inDatabase: 12 },
      { ...plain, what: 'Forms of address set by a human', inFile: 7, inDatabase: 7 },
    ]);
    expect(rows.some(isDifferent)).toBe(false);
  });

  test('tell what was left out by its reason, and what of it a human set', () => {
    const mapped = {
      ...WHOLE.mapped,
      cardsWithoutName: { all: 1, byHuman: 1 },
      termsWithoutSource: 2,
      termsWithOtherName: 3,
      addresses: {
        towardOne: { all: 3, byHuman: 2 },
        withoutCard: { all: 2, byHuman: 1 },
        ofUnknownKind: { all: 1, byHuman: 0 },
      },
    };
    const counts = { ...HUMAN, characters: 3, terms: 4, addresses: 6, humanAddresses: 4 };
    const rows = factRows({ ...WHOLE, mapped }, counts);
    expect(rows.map(({ told }) => told.map(({ by }) => by))).toEqual([
      [-1],
      [-2, -3],
      [-3, -2, -1],
      [-2, -1],
    ]);
    expect(rows.some(isDifferent)).toBe(false);
  });

  test('differ when one is missing that nothing tells of', () => {
    const counts = { ...HUMAN, characters: 4, terms: 9, addresses: 12, humanAddresses: 6 };
    const different = factRows(WHOLE, counts).filter(isDifferent);
    expect(different.map(({ what }) => what)).toEqual(['Forms of address set by a human']);
  });
});
