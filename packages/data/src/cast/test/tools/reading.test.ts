import { setImmediate } from 'node:timers/promises';
import type { CastOutput } from '@mythori/shared/types/project/cast.ts';
import { describe, expect, test } from 'vitest';
import { readCast } from '../../tools/reading.ts';
import type {
  CastAnswer,
  CastEvidence,
  CastReading,
  CastRounds,
  CastVerdict,
} from '../../types/cast.ts';

interface GenderWords {
  m: RegExp;
  f: RegExp;
}

const GERMAN: GenderWords = { m: /\ber\b/i, f: /\bsie\b/i };
const JAPANESE: GenderWords = { m: /彼(?!女)/, f: /彼女/ };

/** A character whose portions each hold one line that may tell, and one that tells nothing. */
function aReading(id: string, texts: string[]): CastReading {
  const portions = texts.map((text) => [
    { id: `id of ${text}`, text },
    { id: `id of rain after ${text}`, text: '……' },
  ]);
  return { id, names: [id], portions };
}

/** A reader that takes the first line of each character with a word for a gender. */
function readBy(words: GenderWords, question: CastEvidence[]): CastAnswer {
  const characters = question.map(({ id, lines }): CastOutput['characters'][number] => {
    const shown = lines.find(({ text }) => words.m.test(text) || words.f.test(text));
    if (shown === undefined) {
      return { id, gender: 'unknown', line: 0 };
    }
    return { id, gender: words.f.test(shown.text) ? 'f' : 'm', line: shown.n };
  });
  return { kind: 'answered', output: { characters } };
}

/**
 * Rounds that answer by `reply`, which gets the question and its number from 1, and keep what they
 * were asked and told, in its order.
 */
function watchedRounds(reply: (question: CastEvidence[], number: number) => CastAnswer) {
  const events: ({ asked: string[] } | { settled: string[]; unread: string[] })[] = [];
  const questions: string[][] = [];
  const verdicts = new Map<string, CastVerdict>();
  const rounds: CastRounds = {
    ask: async (question) => {
      const asked = question.map(({ id }) => id);
      questions.push(asked);
      events.push({ asked });
      return reply(question, questions.length);
    },
    settled: async (settled, unread) => {
      // A question asked before this one's record is whole would come before it in the events.
      await setImmediate();
      for (const [id, verdict] of settled) {
        verdicts.set(id, verdict);
      }
      events.push({ settled: [...settled.keys()], unread: [...unread] });
    },
  };
  return { rounds, events, questions, verdicts };
}

/** Characters of two portions each, both of which tell of a woman. */
const women = (count: number) =>
  Array.from({ length: count }, (_, i) => aReading(`女${i + 1}`, [`彼女${i}。`, `また彼女${i}。`]));

const namesOf = (readings: CastReading[]) => readings.map(({ id }) => id);

describe('the rounds of questions', () => {
  // A woman, a man, one the lines speak of both ways, and one they tell of too late.
  const readings = [
    aReading('Jorid', ['Jorid lachte, und sie ging.', 'Dann kam sie zurück.', 'Ja.', 'Nein.']),
    aReading('Emmo', ['Emmo kam.', 'Er setzte sich.']),
    aReading('Bote', [
      'Er lief.',
      'Sie lief.',
      'Er sprang.',
      'Sie sprang.',
      'Er fiel.',
      'Sie fiel.',
      'Der Bote stand auf.',
    ]),
    aReading('Wirt', ['Wirt eins.', 'Wirt zwei.', 'Wirt drei.', 'Wirt vier.', 'Und sie tanzte.']),
  ];

  test('each character is read until their lines settle, and no further', async () => {
    const { rounds, events, questions, verdicts } = watchedRounds((question) =>
      readBy(GERMAN, question),
    );
    expect(await readCast(readings, rounds)).toEqual({ stopped: false });
    expect(verdicts.get('Jorid')).toEqual({
      state: 'fact',
      gender: 'f',
      m: [],
      f: ['id of Jorid lachte, und sie ging.', 'id of Dann kam sie zurück.'],
    });
    expect(verdicts.get('Emmo')).toEqual({
      state: 'fact',
      gender: 'm',
      m: ['id of Er setzte sich.'],
      f: [],
    });
    expect(verdicts.get('Bote')).toEqual({
      state: 'contradiction',
      m: ['id of Er lief.', 'id of Er sprang.', 'id of Er fiel.'],
      f: ['id of Sie lief.', 'id of Sie sprang.', 'id of Sie fiel.'],
    });
    expect(verdicts.get('Wirt')).toEqual({ state: 'none' });
    // She settles in two rounds of her four, the innkeeper stops at three silent ones of his five.
    expect(questions).toEqual([
      ['Jorid', 'Emmo', 'Bote', 'Wirt'],
      ['Jorid', 'Emmo', 'Bote', 'Wirt'],
      ['Bote', 'Wirt'],
      ['Bote'],
      ['Bote'],
      ['Bote'],
    ]);
    // Each question is told of before the next one is asked, also when it settled nobody.
    expect(events.filter((event) => 'settled' in event)).toEqual([
      { settled: [], unread: [] },
      { settled: ['Jorid', 'Emmo'], unread: [] },
      { settled: ['Wirt'], unread: [] },
      { settled: [], unread: [] },
      { settled: [], unread: [] },
      { settled: ['Bote'], unread: [] },
    ]);
    expect(events.map((event) => ('asked' in event ? 'asked' : 'settled'))).toEqual(
      questions.flatMap(() => ['asked', 'settled']),
    );
  });

  test('a question without an answer leaves its characters unread, and nobody asks about them again', async () => {
    const { rounds, events, verdicts } = watchedRounds(() => ({ kind: 'unread', why: 'refused' }));
    expect(await readCast(readings, rounds)).toEqual({ stopped: false });
    expect(verdicts.size).toBe(0);
    expect(events).toEqual([
      { asked: ['Jorid', 'Emmo', 'Bote', 'Wirt'] },
      { settled: [], unread: ['Jorid', 'Emmo', 'Bote', 'Wirt'] },
    ]);
  });

  test.each(['refused', 'cutOff', 'unreadable'] as const)(
    'a question takes fifteen characters, and one left %s takes only its own out of the reading',
    async (why) => {
      const cast = women(17);
      const names = namesOf(cast);
      const { rounds, events, verdicts } = watchedRounds((question, number) =>
        number === 1 ? { kind: 'unread', why } : readBy(JAPANESE, question),
      );
      expect(await readCast(cast, rounds)).toEqual({ stopped: false });
      expect(events).toEqual([
        { asked: names.slice(0, 15) },
        { settled: [], unread: names.slice(0, 15) },
        { asked: names.slice(15) },
        { settled: [], unread: [] },
        { asked: names.slice(15) },
        { settled: names.slice(15), unread: [] },
      ]);
      expect([...verdicts.values()].map(({ state }) => state)).toEqual(['fact', 'fact']);
    },
  );

  test('a stop ends the reading: no further question, and what was told before it stays', async () => {
    const short = [aReading('彦', ['彼は笑った。'])];
    const cast = [...short, ...women(32)];
    const names = namesOf(cast);
    const { rounds, events } = watchedRounds((question, number) =>
      number === 2 ? { kind: 'stop' } : readBy(JAPANESE, question),
    );
    expect(await readCast(cast, rounds)).toEqual({ stopped: true });
    expect(events).toEqual([
      { asked: names.slice(0, 15) },
      { settled: ['彦'], unread: [] },
      { asked: names.slice(15, 30) },
    ]);
  });

  test('a line the model takes from another character counts as a portion that showed nothing', async () => {
    const cast = [aReading('彦', ['彼は笑った。']), aReading('澄', ['……雨。'])];
    const { rounds, verdicts } = watchedRounds(() => ({
      kind: 'answered',
      output: {
        characters: [
          { id: '彦', gender: 'm', line: 1 },
          { id: '澄', gender: 'm', line: 1 },
        ],
      },
    }));
    await readCast(cast, rounds);
    expect(verdicts.get('彦')).toMatchObject({ state: 'fact', gender: 'm' });
    expect(verdicts.get('澄')).toEqual({ state: 'none' });
  });

  test('nobody to read asks nothing', async () => {
    const { rounds, events } = watchedRounds(() => ({ kind: 'stop' }));
    expect(await readCast([], rounds)).toEqual({ stopped: false });
    expect(events).toEqual([]);
  });

  test("a change of the caller's list during a question changes nothing of the reading", async () => {
    const cast = women(16);
    const names = namesOf(cast);
    const { rounds, questions, verdicts } = watchedRounds((question, number) => {
      if (number === 1) {
        for (const reading of cast) {
          reading.id = 'someone else';
          reading.portions.length = 0;
        }
        cast.length = 0;
      }
      return readBy(JAPANESE, question);
    });
    await readCast(cast, rounds);
    const [first, second] = [names.slice(0, 15), names.slice(15)];
    expect(questions).toEqual([first, second, first, second]);
    expect([...verdicts.keys()]).toEqual(names);
  });
});
