import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createRereader, REREAD_GAP_MS } from '../../tools/events/reread.ts';

// Moves the clock and lets every promise reaction run, those of the last timer too.
async function pass(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

function settle(): Promise<void> {
  return pass(0);
}

// Reads that stay out until the test ends them; `starts` holds the clock at each one's start.
function heldReads() {
  const began = Date.now();
  const starts: number[] = [];
  const reads: PromiseWithResolvers<void>[] = [];
  return {
    starts,
    read: (): Promise<void> => {
      starts.push(Date.now() - began);
      const held = Promise.withResolvers<void>();
      reads.push(held);
      return held.promise;
    },
    /** Ends one read, the first being 0. */
    end: async (index: number): Promise<void> => {
      const held = reads[index];
      if (held === undefined) {
        throw new Error(`${reads.length} reads started, and read ${index} is not among them`);
      }
      held.resolve();
      await settle();
    },
  };
}

// Reads that end at once.
function quickReads() {
  const began = Date.now();
  const starts: number[] = [];
  const read = async (): Promise<void> => {
    starts.push(Date.now() - began);
  };
  return { starts, read };
}

// Whether each promise has resolved, in the order given.
function watched(...promises: Promise<void>[]) {
  const ended = promises.map(() => false);
  promises.forEach((promise, index) => {
    promise.then(() => {
      ended[index] = true;
    });
  });
  return { ended };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('one ask', () => {
  test('a first ask reads at once', () => {
    const { starts, read } = heldReads();

    createRereader(read).ask();

    expect(starts).toEqual([0]);
  });

  test('its promise is pending while its read runs and resolves when the read ends', async () => {
    const { read, end } = heldReads();
    const ask = watched(createRereader(read).ask());

    await pass(REREAD_GAP_MS * 2);
    expect(ask.ended).toEqual([false]);

    await end(0);
    expect(ask.ended).toEqual([true]);
  });

  test('with no ask after it, no read starts and no timer is left once the gap has passed', async () => {
    const { starts, read } = quickReads();
    createRereader(read).ask();
    await settle();
    expect(vi.getTimerCount()).toBe(1);

    await pass(REREAD_GAP_MS);

    expect(vi.getTimerCount()).toBe(0);
    await pass(60_000);
    expect(starts).toEqual([0]);
  });
});

describe('asks during a read', () => {
  test('one brings one more read, as the gap ends, when the first ended before that', async () => {
    const { starts, read, end } = heldReads();
    const rereader = createRereader(read);
    rereader.ask();
    await pass(100);
    rereader.ask();
    await end(0);

    await pass(149);
    expect(starts).toEqual([0]);
    await pass(1);
    expect(starts).toEqual([0, 250]);

    await end(1);
    await pass(60_000);
    expect(starts).toEqual([0, 250]);
  });

  test('one brings one more read at the end of a first that took longer than the gap', async () => {
    const { starts, read, end } = heldReads();
    const rereader = createRereader(read);
    rereader.ask();
    await pass(100);
    rereader.ask();
    await pass(300);
    expect(starts).toEqual([0]);
    expect(vi.getTimerCount()).toBe(0);

    await end(0);

    expect(starts).toEqual([0, 400]);
  });

  test('ten bring one more read, and all ten resolve at its end', async () => {
    const { starts, read, end } = heldReads();
    const rereader = createRereader(read);
    rereader.ask();
    const asks = watched(...Array.from({ length: 10 }, () => rereader.ask()));
    await end(0);
    await pass(REREAD_GAP_MS);
    expect(starts).toEqual([0, 250]);
    expect(asks.ended).toEqual(Array(10).fill(false));

    await end(1);

    expect(asks.ended).toEqual(Array(10).fill(true));
    await pass(60_000);
    expect(starts).toEqual([0, 250]);
  });

  test('one is still pending when the read it was made in has ended', async () => {
    const { read, end } = heldReads();
    const rereader = createRereader(read);
    const first = watched(rereader.ask());
    const second = watched(rereader.ask());

    await end(0);

    expect(first.ended).toEqual([true]);
    expect(second.ended).toEqual([false]);
  });
});

describe('many asks, with reads that end at once', () => {
  test('ten asks 100 ms apart bring five reads, a gap apart', async () => {
    const { starts, read } = quickReads();
    const rereader = createRereader(read);

    for (let asked = 0; asked < 10; asked += 1) {
      rereader.ask();
      await pass(100);
    }
    await pass(60_000);

    expect(starts).toEqual([0, 250, 500, 750, 1_000]);
  });

  test('an ask every 2 ms for two seconds brings nine reads', async () => {
    const { starts, read } = quickReads();
    const rereader = createRereader(read);

    for (let asked = 0; asked < 1_000; asked += 1) {
      rereader.ask();
      await pass(2);
    }

    expect(starts).toHaveLength(9);
  });
});

describe('stop()', () => {
  test('in the wait of the gap it clears the timer and resolves the ask that waits', async () => {
    const { starts, read, end } = heldReads();
    const rereader = createRereader(read);
    rereader.ask();
    await end(0);
    const ask = watched(rereader.ask());
    await settle();
    expect(ask.ended).toEqual([false]);

    rereader.stop();
    await settle();

    expect(vi.getTimerCount()).toBe(0);
    expect(ask.ended).toEqual([true]);
    await pass(60_000);
    expect(starts).toEqual([0]);
  });

  test('during a read that never ends it resolves the ask the read serves and the one made in it', async () => {
    const { starts, read } = heldReads();
    const rereader = createRereader(read);
    const asks = watched(rereader.ask(), rereader.ask());
    await settle();
    expect(asks.ended).toEqual([false, false]);

    rereader.stop();
    await settle();

    expect(asks.ended).toEqual([true, true]);
    await pass(60_000);
    expect(starts).toEqual([0]);
  });

  test('a read that ends after it brings no other', async () => {
    const { starts, read, end } = heldReads();
    const rereader = createRereader(read);
    rereader.ask();
    rereader.ask();
    rereader.stop();

    await end(0);
    await pass(60_000);

    expect(starts).toEqual([0]);
  });

  test('an ask after it resolves and reads nothing', async () => {
    const { starts, read } = heldReads();
    const rereader = createRereader(read);
    rereader.stop();

    const ask = watched(rereader.ask());
    await settle();

    expect(ask.ended).toEqual([true]);
    expect(starts).toEqual([]);
  });
});
