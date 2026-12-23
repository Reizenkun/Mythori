import { describe, expect, test } from 'vitest';
import { castVerdict, noVotes, withVote } from '../../tools/verdict.ts';
import type { CastVotes } from '../../types/cast.ts';

/** The votes after portions that showed these, in this order; the line of each is named by its place. */
function after(...shown: ('m' | 'f' | null)[]): CastVotes {
  let votes = noVotes();
  for (const [i, gender] of shown.entries()) {
    const fact = gender === null ? undefined : { gender, lineId: `line ${i + 1}` };
    votes = withVote(votes, fact);
  }
  return votes;
}

const silent = (count: number) => after(...Array.from({ length: count }, () => null));

// A character of twenty portions with more to read, and one whose last portion was just read.
const more = { read: 1, total: 20 };
const last = { read: 20, total: 20 };

describe('when the reading of a character ends', () => {
  test('two portions that agree settle a gender; one waits for the next', () => {
    expect(castVerdict(after('f'), more)).toBeNull();
    expect(castVerdict(after('f', null, 'f'), more)).toEqual({
      state: 'fact',
      gender: 'f',
      m: [],
      f: ['line 1', 'line 3'],
    });
  });

  test('one line with nothing more to read is what the game said', () => {
    expect(castVerdict(after('m'), last)).toEqual({
      state: 'fact',
      gender: 'm',
      m: ['line 1'],
      f: [],
    });
  });

  test('three portions in a row that show nothing end it', () => {
    expect(castVerdict(silent(2), more)).toBeNull();
    expect(castVerdict(silent(3), more)).toEqual({ state: 'none' });
    expect(castVerdict(after('f', null, null, null), more)).toMatchObject({
      state: 'fact',
      gender: 'f',
    });
  });

  test('a portion that shows a line starts the count of silent ones anew', () => {
    expect(castVerdict(after(null, null, 'f', null, null), more)).toBeNull();
  });

  test('a character with much to read is given a tenth of their portions, at most eight', () => {
    expect(castVerdict(silent(4), { read: 4, total: 50 })).toBeNull();
    expect(castVerdict(silent(5), { read: 5, total: 50 })).toEqual({ state: 'none' });
    expect(castVerdict(silent(6), { read: 6, total: 61 })).toBeNull();
    expect(castVerdict(silent(7), { read: 7, total: 61 })).toEqual({ state: 'none' });
    expect(castVerdict(silent(7), { read: 7, total: 150 })).toBeNull();
    expect(castVerdict(silent(8), { read: 8, total: 150 })).toEqual({ state: 'none' });
  });

  test('lines for both genders are read on, then decided by their count, and both sides are kept', () => {
    expect(castVerdict(after('m', 'f', 'm', 'm', 'm'), more)).toBeNull();
    expect(castVerdict(after('m', 'f', 'm', 'm', 'm', 'm'), more)).toEqual({
      state: 'fact',
      gender: 'm',
      m: ['line 1', 'line 3', 'line 4', 'line 5', 'line 6'],
      f: ['line 2'],
    });
    expect(castVerdict(after('m', 'f', 'm', 'f', 'm', 'm'), more)).toEqual({
      state: 'contradiction',
      m: ['line 1', 'line 3', 'line 5', 'line 6'],
      f: ['line 2', 'line 4'],
    });
  });

  test('with nothing more to read a gender needs three lines, and three times the other’s', () => {
    expect(castVerdict(after('m', 'f', 'm'), last)).toMatchObject({ state: 'contradiction' });
    expect(castVerdict(after('f', 'm', 'f', 'f'), last)).toMatchObject({
      state: 'fact',
      gender: 'f',
    });
  });

  test('nothing shown in all the portions of a short reading is nothing', () => {
    expect(castVerdict(silent(1), { read: 1, total: 1 })).toEqual({ state: 'none' });
  });
});
