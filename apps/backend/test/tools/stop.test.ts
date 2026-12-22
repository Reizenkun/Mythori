import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, type Mock, test, vi } from 'vitest';
import { LOOP_STOP_LIMIT_MS } from '../../src/tools/open-data/open-data.ts';
import {
  DATABASE_CLOSE_LIMIT_MS,
  exitAfterLastLine,
  LAST_LINE_LIMIT_MS,
  LISTENER_CLOSE_LIMIT_MS,
  runStop,
  STOP_NOT_IN_ORDER_EXIT_CODE,
  STOPPED_IN_ORDER_LINE,
  STOPPED_NOT_IN_ORDER_LINE,
  stopSteps,
} from '../../src/tools/stop.ts';
import type { ListeningServer } from '../../src/types/launch.ts';
import type { StopEnd, StopStep } from '../../src/types/stop.ts';
import { fakeData } from '../location/fake-data.ts';

const LIMIT_MS = 1_000;
// The timers are fake, so no test waits; the limit only ends a hung one.
const TEST_LIMIT_MS = 30_000;

const IN_ORDER = { exitCode: 0, lastLine: STOPPED_IN_ORDER_LINE };
const NOT_IN_ORDER = { exitCode: 75, lastLine: STOPPED_NOT_IN_ORDER_LINE };

let journal: string[];

beforeEach(() => {
  vi.useFakeTimers();
  journal = [];
});

afterEach(() => {
  vi.useRealTimers();
});

function write(text: string): void {
  journal.push(text);
}

function step(name: string, run: () => Promise<void>): StopStep {
  return { name, limitMs: LIMIT_MS, run };
}

function closes(): Promise<void> {
  return Promise.resolve();
}

/** Lets every promise that can go on without a timer go on. */
async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

describe('runStop', { timeout: TEST_LIMIT_MS }, () => {
  test('begins a step only when the one before it has ended', async () => {
    const first = Promise.withResolvers<void>();
    const second = vi.fn(closes);
    const stopping = runStop(
      [step('the door', () => first.promise), step('the well', second)],
      write,
    );
    await settle();
    expect(second).not.toHaveBeenCalled();
    expect(journal).toEqual([]);

    first.resolve();
    expect(await stopping).toEqual(IN_ORDER);
    expect(second).toHaveBeenCalledOnce();
    expect(journal).toEqual([
      'backend: stop: the door is closed\n',
      'backend: stop: the well is closed\n',
    ]);
  });

  test.each<[string, () => Promise<void>, string]>([
    [
      'rejects with an error',
      () => Promise.reject(new Error('the hinge broke')),
      'the hinge broke',
    ],
    ['rejects with null', () => Promise.reject(null), 'null'],
    [
      'throws before it gives a promise',
      () => {
        throw new Error('no hinge');
      },
      'no hinge',
    ],
  ])('goes on after a step that %s, and is not in order', async (_name, run, reason) => {
    const second = vi.fn(closes);
    const end = await runStop([step('the door', run), step('the well', second)], write);
    expect(end).toEqual(NOT_IN_ORDER);
    expect(second).toHaveBeenCalledOnce();
    expect(journal).toEqual([
      `backend: stop: the door failed: ${reason}\n`,
      'backend: stop: the well is closed\n',
    ]);
  });

  test('goes on at the limit of a step that has not ended, and is not in order', async () => {
    const second = vi.fn(closes);
    const never = new Promise<void>(() => undefined);
    const stopping = runStop([step('the door', () => never), step('the well', second)], write);
    await vi.advanceTimersByTimeAsync(LIMIT_MS - 1);
    expect(second).not.toHaveBeenCalled();
    expect(journal).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);
    expect(second).toHaveBeenCalledOnce();
    expect(await stopping).toEqual(NOT_IN_ORDER);
    expect(journal).toEqual([
      'backend: stop: the door had not ended in 1000 ms\n',
      'backend: stop: the well is closed\n',
    ]);
  });

  test('says nothing of a step that ends after its limit, and raises no unhandled rejection', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const first = Promise.withResolvers<void>();
      const second = Promise.withResolvers<void>();
      const stopping = runStop(
        [step('the door', () => first.promise), step('the well', () => second.promise)],
        write,
      );
      await vi.advanceTimersByTimeAsync(2 * LIMIT_MS);
      expect(await stopping).toEqual(NOT_IN_ORDER);
      const told = [
        'backend: stop: the door had not ended in 1000 ms\n',
        'backend: stop: the well had not ended in 1000 ms\n',
      ];
      expect(journal).toEqual(told);

      first.resolve();
      second.reject(new Error('too late'));
      // Node tells of an unhandled rejection between two turns of its real loop.
      vi.useRealTimers();
      await new Promise((resolveTurn) => {
        setImmediate(resolveTurn);
      });
      expect(journal).toEqual(told);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  test('leaves no timer of a step that ended before its limit', async () => {
    const timersAtSecond: number[] = [];
    const second = (): Promise<void> => {
      timersAtSecond.push(vi.getTimerCount());
      return Promise.reject(new Error('dry'));
    };
    await runStop([step('the door', closes), step('the well', second)], write);
    expect(timersAtSecond).toEqual([0]);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('runs the steps it was given, whatever becomes of the list meanwhile', async () => {
    const first = Promise.withResolvers<void>();
    const second = vi.fn(closes);
    const later = vi.fn(closes);
    const well = step('the well', second);
    const steps = [step('the door', () => first.promise), well];
    const stopping = runStop(steps, write);
    await settle();
    well.name = 'the roof';
    well.run = later;
    steps.length = 0;
    first.resolve();
    expect(await stopping).toEqual(IN_ORDER);
    expect(second).toHaveBeenCalledOnce();
    expect(later).not.toHaveBeenCalled();
    expect(journal).toEqual([
      'backend: stop: the door is closed\n',
      'backend: stop: the well is closed\n',
    ]);
  });
});

type WriteDone = (error?: Error | null) => void;

/** A journal that keeps each text it was given with its callback, and calls none by itself. */
function heldJournal() {
  const writes: Array<{ text: string; done: WriteDone }> = [];
  return {
    writes,
    write: (text: string, done: WriteDone): boolean => {
      writes.push({ text, done });
      return true;
    },
  };
}

describe('exitAfterLastLine', { timeout: TEST_LIMIT_MS }, () => {
  // An exit that only notes its code goes on where the process would have ended: whatever still
  // ends it after that shows as a second call.
  function expectOneExit(exit: Mock<(code: number) => void>, code: number): void {
    expect(exit.mock.calls).toEqual([[code]]);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(LAST_LINE_LIMIT_MS);
    expect(exit.mock.calls).toEqual([[code]]);
  }

  test.each<[string, StopEnd, Parameters<WriteDone>]>([
    ['in order', IN_ORDER, []],
    ['not in order', NOT_IN_ORDER, [null]],
  ])('ends a stop %s with its own code once the journal took the line', (_name, stopEnd, taken) => {
    const held = heldJournal();
    const exit = vi.fn<(code: number) => void>();
    const end = { ...stopEnd };
    exitAfterLastLine(end, held, exit);
    // What becomes of the caller's object while the line is written changes nothing.
    end.exitCode = 1;
    expect(exit).not.toHaveBeenCalled();
    expect(held.writes.map(({ text }) => text)).toEqual([stopEnd.lastLine]);
    held.writes[0]?.done(...taken);
    expectOneExit(exit, stopEnd.exitCode);
  });

  test.each<[string, StopEnd]>([
    ['in order', IN_ORDER],
    ['not in order', NOT_IN_ORDER],
  ])("ends a stop %s with the lost journal's code when the write fails", (_name, stopEnd) => {
    const held = heldJournal();
    const exit = vi.fn<(code: number) => void>();
    exitAfterLastLine(stopEnd, held, exit);
    held.writes[0]?.done(new Error('the pipe broke'));
    expectOneExit(exit, 74);
  });

  test("ends with the lost journal's code at the limit of a write that does not call back", () => {
    const held = heldJournal();
    const exit = vi.fn<(code: number) => void>();
    exitAfterLastLine(NOT_IN_ORDER, held, exit);
    vi.advanceTimersByTime(1_999);
    expect(exit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(exit.mock.calls).toEqual([[74]]);
    held.writes[0]?.done();
    expectOneExit(exit, 74);
  });

  test("ends with the lost journal's code when the write throws", () => {
    const exit = vi.fn<(code: number) => void>();
    const broken = {
      write: (): boolean => {
        throw new Error('the stream is gone');
      },
    };
    exitAfterLastLine(NOT_IN_ORDER, broken, exit);
    expectOneExit(exit, 74);
  });
});

test('a stop that is not in order has an exit code of its own', () => {
  expect(STOP_NOT_IN_ORDER_EXIT_CODE).toBe(75);
});

test("the stop closes the listener, then the queue's loop, then the database, each under its limit", async () => {
  const closeServer = vi.fn(closes);
  const stopLoop = vi.fn(closes);
  const closeData = vi.fn(closes);
  const server: ListeningServer = { port: 1, address: '127.0.0.1', close: closeServer };
  const ready = fakeData({ state: 'ready', folder: resolve('data') });
  const data = { ...ready, stopLoop, close: closeData };

  const steps = stopSteps(server, data);
  expect(steps.map(({ name, limitMs }) => [name, limitMs])).toEqual([
    ['the listener', 5_000],
    ["the queue's loop", 20_000],
    ['the database', 20_000],
  ]);
  const limits = [LISTENER_CLOSE_LIMIT_MS, LOOP_STOP_LIMIT_MS, DATABASE_CLOSE_LIMIT_MS];
  expect(limits).toEqual([5_000, 20_000, 20_000]);

  const calls = () => [closeServer, stopLoop, closeData].map((step) => step.mock.calls.length);
  await steps[0]?.run();
  expect(calls()).toEqual([1, 0, 0]);
  await steps[1]?.run();
  expect(calls()).toEqual([1, 1, 0]);
  await steps[2]?.run();
  expect(calls()).toEqual([1, 1, 1]);
});
