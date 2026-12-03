import { EventEmitter } from 'node:events';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { watchProcessFaults } from '../../src/tools/process-faults.ts';
import type { JournalStream } from '../../src/types/process-faults.ts';

const NOW = new Date('2026-12-03T10:00:00.000Z');
const EXCEPTION_HEADER = 'backend: ended by an uncaught exception at 2026-12-03T10:00:00.000Z\n';
const REJECTION_HEADER = 'backend: ended by an unhandled rejection at 2026-12-03T10:00:00.000Z\n';
const NO_STACK_LINE = '  (no stack shown)\n';
const UNREADABLE_LINE = "  (the error's text could not be read)\n";

// Stands for a value a fault's record must leave out: a query's parameter may be a service key's
// cipher.
const SECRET = 'cipher-0f9e8d7c6b5a';

const QUERY = 'select key from services where id = $1';

type WriteDone = (error?: Error | null) => void;

/**
 * Watches a stand-in for the process, never the real one: a journal that keeps each record and
 * the callback of its write, and an exit that keeps its codes.
 */
function watched(write?: JournalStream['write']) {
  const source = new EventEmitter();
  const streamEvents = new EventEmitter();
  const records: string[] = [];
  const pending: WriteDone[] = [];
  const journal: JournalStream = {
    write:
      write ??
      ((text, done) => {
        records.push(text);
        pending.push(done);
        return true;
      }),
    on: (event, listener) => streamEvents.on(event, listener),
  };
  const exit = vi.fn<(code: number) => void>();
  watchProcessFaults({ source, journal, exit });
  /** The journal has taken the first record, or failed to with the error. */
  const finishWrite = (error?: Error): void => {
    const done = pending[0];
    if (done === undefined) {
      throw new Error('nothing was written to the journal');
    }
    done(error);
  };
  return { source, streamEvents, records, exit, finishWrite };
}

describe('watchProcessFaults', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test('an uncaught exception is journaled once, and the process ends with 70 only after the write', () => {
    const watch = watched();
    watch.source.emit('uncaughtException', new Error('boom'));
    expect(watch.records).toHaveLength(1);
    expect(watch.records[0]?.startsWith(`${EXCEPTION_HEADER}  Error: boom\n`)).toBe(true);
    expect(watch.exit).not.toHaveBeenCalled();
    watch.finishWrite();
    expect(watch.exit.mock.calls).toEqual([[70]]);
  });

  test('an unhandled rejection is journaled under its own header, then the process ends with 70', () => {
    const watch = watched();
    watch.source.emit('unhandledRejection', new Error('boom'));
    expect(watch.records).toHaveLength(1);
    expect(watch.records[0]?.startsWith(`${REJECTION_HEADER}  Error: boom\n`)).toBe(true);
    watch.finishWrite();
    expect(watch.exit.mock.calls).toEqual([[70]]);
  });

  test.each([
    ['null', null, '  a thrown null\n'],
    ['a string', 'socket closed', '  a thrown string: socket closed\n'],
    ['an object', { key: SECRET }, '  a thrown object\n'],
  ])('%s is journaled as what it is, then the process ends with 70', (_name, error, line) => {
    const watch = watched();
    watch.source.emit('uncaughtException', error);
    expect(watch.records).toEqual([`${EXCEPTION_HEADER}${line}${NO_STACK_LINE}`]);
    expect(watch.records[0]).not.toContain(SECRET);
    watch.finishWrite();
    expect(watch.exit.mock.calls).toEqual([[70]]);
  });

  test('a failed query is journaled with its SQL and without its parameters', () => {
    const watch = watched();
    watch.source.emit('unhandledRejection', new DrizzleQueryError(QUERY, [SECRET]));
    expect(watch.records).toHaveLength(1);
    expect(watch.records[0]).toContain(`failed database query: ${QUERY} (parameters left out)`);
    expect(watch.records[0]).not.toContain(SECRET);
  });

  test('a write that fails ends the process with 74', () => {
    const watch = watched();
    watch.source.emit('uncaughtException', new Error('boom'));
    watch.finishWrite(new Error('write EPIPE'));
    expect(watch.exit.mock.calls).toEqual([[74]]);
  });

  test('a write that never finishes ends the process with 74 after 2,000 ms, not before', () => {
    const watch = watched();
    watch.source.emit('uncaughtException', new Error('boom'));
    vi.advanceTimersByTime(1_999);
    expect(watch.exit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(watch.exit.mock.calls).toEqual([[74]]);
  });

  test('a write that throws ends the process with 74', () => {
    const watch = watched(() => {
      throw new Error('write after end');
    });
    watch.source.emit('uncaughtException', new Error('boom'));
    expect(watch.exit.mock.calls).toEqual([[74]]);
  });

  test('a second fault while the first is being journaled writes nothing and ends nothing', () => {
    const watch = watched();
    watch.source.emit('uncaughtException', new Error('first'));
    watch.source.emit('unhandledRejection', new Error('second'));
    expect(watch.records).toHaveLength(1);
    expect(watch.records[0]).toContain('first');
    watch.finishWrite();
    vi.advanceTimersByTime(2_000);
    expect(watch.exit.mock.calls).toEqual([[70]]);
  });

  test('a journal that fails while nothing is wrong ends the process with 74 and writes nothing', () => {
    const watch = watched();
    watch.streamEvents.emit('error', new Error('write EPIPE'));
    expect(watch.exit.mock.calls).toEqual([[74]]);
    expect(watch.records).toEqual([]);
  });

  test('a journal that fails while a fault is being journaled ends the process once', () => {
    const watch = watched();
    watch.source.emit('uncaughtException', new Error('boom'));
    watch.streamEvents.emit('error', new Error('write EPIPE'));
    watch.finishWrite(new Error('write EPIPE'));
    vi.advanceTimersByTime(2_000);
    expect(watch.exit.mock.calls).toEqual([[74]]);
  });

  test('an error whose message cannot be read gets the fixed record, then the process ends with 70', () => {
    const watch = watched();
    const error = new Error();
    Object.defineProperty(error, 'message', {
      get: () => {
        throw new Error('unreadable');
      },
    });
    watch.source.emit('uncaughtException', error);
    expect(watch.records).toEqual([`${EXCEPTION_HEADER}${UNREADABLE_LINE}`]);
    watch.finishWrite();
    expect(watch.exit.mock.calls).toEqual([[70]]);
  });
});
