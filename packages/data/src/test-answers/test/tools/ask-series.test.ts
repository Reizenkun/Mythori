import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  ASK_EVERY_MS,
  askSeries,
  MOST_ASKS_OUT,
  WARM_UP_ASKS,
  warmUp,
} from '../../tools/ask-series.ts';
import type { SeriesAsk } from '../../types/answers.ts';

const DEADLINE_MS = 10_000;

/** One ask that was sent: when, with what signal, and the two ways to end it. */
interface Sent {
  at: number;
  signal: AbortSignal;
  answer: (value: string) => void;
  fail: (error: unknown) => void;
}

/** An ask that stays out until the test ends it, and those sent so far. */
function heldAsk(): { ask: SeriesAsk<string>['ask']; sent: Sent[] } {
  const sent: Sent[] = [];
  const ask = (signal: AbortSignal): Promise<string> => {
    const { promise, resolve, reject } = Promise.withResolvers<string>();
    sent.push({ at: performance.now(), signal, answer: resolve, fail: reject });
    return promise;
  };
  return { ask, sent };
}

/** Keeps how the promise ended; nothing while it is under way. */
function watched<T>(promise: Promise<T>): { value?: T; error?: unknown } {
  const end: { value?: T; error?: unknown } = {};
  promise.then(
    (value) => {
      end.value = value;
    },
    (error: unknown) => {
      end.error = error;
    },
  );
  return end;
}

function late(out: number): string {
  return `${out} were late`;
}

/** The ask that was sent at that place of the series. */
function nth(sent: readonly Sent[], place: number): Sent {
  const found = sent[place];
  if (found === undefined) {
    throw new Error(`${sent.length} asks were sent, none at place ${place}`);
  }
  return found;
}

let ending = new AbortController();
// The clock stands still but for the test, so a series' start is the moment it is called.
let start = 0;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  ending = new AbortController();
  start = performance.now();
});

afterEach(() => {
  const timersLeft = vi.getTimerCount();
  vi.useRealTimers();
  expect(timersLeft, 'timers left behind').toBe(0);
});

/** A series of so many held asks, with the test's signal and a deadline 10 s away. */
function heldSeries(count: number) {
  const { ask, sent } = heldAsk();
  const more: SeriesAsk<string> = {
    ask,
    deadline: start + DEADLINE_MS,
    signal: ending.signal,
    isOver: (asked) => asked >= count,
    late,
  };
  return { more, sent };
}

describe('a series of asks', () => {
  test('sends an ask at each due moment, though no ask before it has answered', async () => {
    const { more, sent } = heldSeries(4);
    const end = watched(askSeries(more));
    await vi.advanceTimersByTimeAsync(4 * ASK_EVERY_MS);
    const due = [0, 1, 2, 3].map((place) => start + place * ASK_EVERY_MS);
    expect(sent.map(({ at }) => at)).toEqual(due);

    for (const each of sent) {
      each.answer('');
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(end.value?.map((each) => each.due)).toEqual(due);
  });

  test('counts the due moments from its start, also after an ask that held the program', async () => {
    const heldMs = 2.5 * ASK_EVERY_MS;
    const sentAt: number[] = [];
    const end = watched(
      askSeries({
        ...heldSeries(5).more,
        ask: async () => {
          sentAt.push(performance.now() - start);
          if (sentAt.length === 2) {
            vi.advanceTimersByTime(heldMs);
          }
          return '';
        },
      }),
    );
    await vi.advanceTimersByTimeAsync(5 * ASK_EVERY_MS);
    // The second ask held the program from 50 to 175 ms: the two due meanwhile are sent at once.
    expect(sentAt).toEqual([0, 50, 175, 175, 200]);
    const due = end.value?.map((each) => each.due - start);
    expect(due).toEqual([0, 50, 100, 150, 200]);
    expect(end.value?.map(({ ms }) => ms)).toEqual([0, 125, 75, 25, 0]);
    expect(end.value?.map(({ sentMs }) => sentMs)).toEqual([0, 125, 0, 0, 0]);
  });

  test('gives each answer what its ask gave, in the order they came', async () => {
    const { more, sent } = heldSeries(2);
    const end = watched(askSeries(more));
    await vi.advanceTimersByTimeAsync(ASK_EVERY_MS);
    nth(sent, 1).answer('second');
    await vi.advanceTimersByTimeAsync(20);
    nth(sent, 0).answer('first');
    await vi.advanceTimersByTimeAsync(0);
    expect(end.value).toEqual([
      { due: start + ASK_EVERY_MS, ms: 0, sentMs: 0, value: 'second' },
      { due: start, ms: ASK_EVERY_MS + 20, sentMs: ASK_EVERY_MS + 20, value: 'first' },
    ]);
    expect(sent.map(({ signal }) => signal)).toEqual([ending.signal, ending.signal]);
  });

  test('sends nothing more once it is over, and waits for the asks still out', async () => {
    const { more, sent } = heldSeries(3);
    const end = watched(askSeries(more));
    await vi.advanceTimersByTimeAsync(DEADLINE_MS / 2);
    expect(sent).toHaveLength(3);
    nth(sent, 0).answer('');
    nth(sent, 2).answer('');
    await vi.advanceTimersByTimeAsync(ASK_EVERY_MS);
    expect(end).toEqual({});

    nth(sent, 1).answer('');
    await vi.advanceTimersByTimeAsync(0);
    expect(end.value).toHaveLength(3);
    expect(sent).toHaveLength(3);
  });

  test('ends with the error of an ask that failed, and sends nothing more', async () => {
    const { more, sent } = heldSeries(10);
    const end = watched(askSeries(more));
    await vi.advanceTimersByTimeAsync(ASK_EVERY_MS);
    const refused = new Error('refused');
    nth(sent, 1).fail(refused);
    await vi.advanceTimersByTimeAsync(0);
    expect(end.error).toBe(refused);
    await vi.advanceTimersByTimeAsync(DEADLINE_MS);
    expect(sent).toHaveLength(2);
  });

  test('ends with the error of the last ask out', async () => {
    const { more, sent } = heldSeries(1);
    const end = watched(askSeries(more));
    await vi.advanceTimersByTimeAsync(0);
    const refused = new Error('refused');
    nth(sent, 0).fail(refused);
    await vi.advanceTimersByTimeAsync(0);
    expect(end.error).toBe(refused);
  });

  test.each([
    { when: 'between two asks', count: 10 },
    { when: 'while it waits for the asks still out', count: 1 },
  ])("ends at once with the reason of its signal's abort $when", async ({ count }) => {
    const { more, sent } = heldSeries(count);
    const end = watched(askSeries(more));
    await vi.advanceTimersByTimeAsync(ASK_EVERY_MS / 2);
    const reason = new Error('the test has ended');
    ending.abort(reason);
    await vi.advanceTimersByTimeAsync(0);
    expect(end.error).toBe(reason);
    await vi.advanceTimersByTimeAsync(DEADLINE_MS);
    expect(sent).toHaveLength(1);
  });

  test('sends nothing when its signal has aborted before', async () => {
    const { more, sent } = heldSeries(1);
    const reason = new Error('the test has ended');
    ending.abort(reason);
    await expect(askSeries(more)).rejects.toBe(reason);
    expect(sent).toEqual([]);
  });

  test('ends at its deadline and says how many asks were out', async () => {
    const { more, sent } = heldSeries(3);
    const end = watched(askSeries(more));
    await vi.advanceTimersByTimeAsync(3 * ASK_EVERY_MS);
    nth(sent, 0).answer('');
    await vi.advanceTimersByTimeAsync(DEADLINE_MS - 3 * ASK_EVERY_MS - 1);
    expect(end).toEqual({});
    await vi.advanceTimersByTimeAsync(1);
    expect(end.error).toEqual(new Error('2 were late'));
  });

  test('ends at its deadline while it still sends, with no ask out', async () => {
    let asks = 0;
    let looks = 0;
    const end = watched(
      askSeries({
        ask: async () => {
          asks += 1;
          return '';
        },
        deadline: start + 2 * ASK_EVERY_MS + 20,
        signal: ending.signal,
        isOver: () => {
          looks += 1;
          // About ten looks are right: a series deaf to its deadline would look without an end.
          if (looks > 100) {
            throw new Error(`the series looked ${looks} times`);
          }
          return false;
        },
        late,
      }),
    );
    await vi.advanceTimersByTimeAsync(2 * ASK_EVERY_MS + 19);
    expect(end).toEqual({});
    expect(asks).toBe(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(end.error).toEqual(new Error('0 were late'));
    expect(asks).toBe(3);
  });

  test('fails for an answer that came at the deadline, before its own timer ran', async () => {
    const { more } = heldSeries(1);
    // The answer's timer is made before the series', so it runs first at the same moment.
    const ask = (): Promise<string> =>
      new Promise((resolve) => {
        setTimeout(() => resolve(''), DEADLINE_MS);
      });
    const end = watched(askSeries({ ...more, ask }));
    await vi.advanceTimersByTimeAsync(DEADLINE_MS);
    expect(end.error).toEqual(new Error('1 were late'));
  });

  test('gives answers that all came in time, though the program was held past the deadline', async () => {
    const { more } = heldSeries(1);
    // The one ask has answered by the next due moment. The clock moves there, inside the look.
    const isOver = (): boolean => {
      if (performance.now() < start + ASK_EVERY_MS) {
        return false;
      }
      vi.advanceTimersByTime(2 * DEADLINE_MS);
      return true;
    };
    const end = watched(askSeries({ ...more, ask: async () => 'in time', isOver }));
    await vi.advanceTimersByTimeAsync(ASK_EVERY_MS);
    expect(end.value?.map(({ value }) => value)).toEqual(['in time']);
  });

  test('fails when more asks would be out at once than it allows', async () => {
    const { more, sent } = heldSeries(MOST_ASKS_OUT + 1);
    const end = watched(askSeries(more));
    await vi.advanceTimersByTimeAsync(MOST_ASKS_OUT * ASK_EVERY_MS);
    expect(end.error).toEqual(
      new Error(`more than ${MOST_ASKS_OUT} answers would have been out at once`),
    );
    expect(sent).toHaveLength(MOST_ASKS_OUT);
  });

  test('goes by what it was given at its start, whatever its caller changes later', async () => {
    const { more, sent } = heldSeries(2);
    const end = watched(askSeries(more));
    more.ask = () => Promise.reject(new Error('another ask'));
    more.isOver = () => true;
    await vi.advanceTimersByTimeAsync(ASK_EVERY_MS);
    expect(sent).toHaveLength(2);
    for (const each of sent) {
      each.answer('');
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(end.value).toHaveLength(2);
  });
});

describe('the warm-up', () => {
  test('sends its asks one after another, each with the signal', async () => {
    const { ask, sent } = heldAsk();
    const end = watched(warmUp(ask, start + DEADLINE_MS, ending.signal, late));
    for (let count = 1; count <= WARM_UP_ASKS; count += 1) {
      expect(sent).toHaveLength(count);
      expect(end).toEqual({});
      nth(sent, count - 1).answer('');
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(end).toHaveProperty('value');
    expect(sent.map(({ signal }) => signal === ending.signal)).toEqual(
      Array.from({ length: WARM_UP_ASKS }, () => true),
    );
  });

  test('ends at its deadline with the reason it was given', async () => {
    const end = watched(warmUp(heldAsk().ask, start + DEADLINE_MS, ending.signal, late));
    await vi.advanceTimersByTimeAsync(DEADLINE_MS - 1);
    expect(end).toEqual({});
    await vi.advanceTimersByTimeAsync(1);
    expect(end.error).toEqual(new Error('1 were late'));
  });

  test('ends at its deadline between two asks, and sends no ask after it', async () => {
    let asks = 0;
    const ask = async (): Promise<void> => {
      asks += 1;
      if (asks === 2) {
        // The clock stands at the deadline when this ask answers. It still wins its race: it is
        // the first there, and both have ended.
        vi.advanceTimersByTime(DEADLINE_MS);
      } else if (asks > 2) {
        await new Promise<never>(() => {});
      }
    };
    const end = watched(warmUp(ask, start + DEADLINE_MS, ending.signal, late));
    await vi.advanceTimersByTimeAsync(0);
    expect(end.error).toEqual(new Error('0 were late'));
    expect(asks).toBe(2);
  });

  test('sends nothing when its signal has aborted before', async () => {
    const { ask, sent } = heldAsk();
    const reason = new Error('the test has ended');
    ending.abort(reason);
    const end = watched(warmUp(ask, start + DEADLINE_MS, ending.signal, late));
    await vi.advanceTimersByTimeAsync(0);
    expect(end.error).toBe(reason);
    expect(sent).toEqual([]);
  });

  test("ends at once with the reason of its signal's abort", async () => {
    const end = watched(warmUp(heldAsk().ask, start + DEADLINE_MS, ending.signal, late));
    const reason = new Error('the test has ended');
    ending.abort(reason);
    await vi.advanceTimersByTimeAsync(0);
    expect(end.error).toBe(reason);
  });
});
