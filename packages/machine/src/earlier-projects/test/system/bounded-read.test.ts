import { EventEmitter, getEventListeners } from 'node:events';
import type { Worker, WorkerOptions } from 'node:worker_threads';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { boundedRead, settleReader } from '../../system/bounded-read.ts';
import type { ReaderSettled, ReaderThread } from '../../types/reader-thread.ts';
import { FIRST_PROJECT } from '../earlier-file.ts';
import { bytesOfFile, closeOpenedFiles } from '../opened-file.ts';
import { DESCRIBED_WINDOWS } from '../project-rows.ts';

const LIMIT_MS = 5000;
const GRACE_MS = 1000;
const BOUNDS = { limitMs: LIMIT_MS, graceMs: GRACE_MS };

// What the tests with a real thread wait for: its start or its work, then its end, on a busy
// machine too. Last comes the cleanup, and what a test does beside its waits.
const REAL_WAIT_MS = 30_000;
const CLEANUP_WAIT_MS = 10_000;
const OWN_WORK_MS = 10_000;
const REAL_TEST_MS = 2 * REAL_WAIT_MS + CLEANUP_WAIT_MS + OWN_WORK_MS;

const staged = vi.hoisted(() => {
  const threads: Worker[] = [];
  return { threads, mode: null as string | null };
});

/** Every thread is remembered, and a test can have the fixture's started in the reader's place. */
vi.mock('node:worker_threads', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:worker_threads')>();
  const fixture = new URL('./reader-thread-fixture.ts', import.meta.url);
  class StagedWorker extends actual.Worker {
    constructor(file: URL, options: WorkerOptions) {
      const { mode } = staged;
      super(mode === null ? file : fixture, mode === null ? options : { workerData: mode });
      staged.threads.push(this);
    }
  }
  return { ...actual, Worker: StagedWorker };
});

afterEach(async () => {
  staged.mode = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
  await closeOpenedFiles();
});

class FakeThread extends EventEmitter implements ReaderThread {
  terminate: () => Promise<unknown> = vi.fn(async () => undefined);
  readonly unref = vi.fn();
}

function settling(thread: ReaderThread, signal?: AbortSignal): Promise<ReaderSettled> {
  return settleReader(() => thread, { ...BOUNDS, signal });
}

describe('settleReader', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  test('gives the answer, and the thread is ended after it', async () => {
    const thread = new FakeThread();
    const settled = settling(thread);
    thread.emit('message', { kind: 'any' });
    await vi.advanceTimersByTimeAsync(0);
    expect(thread.terminate).toHaveBeenCalledOnce();
    thread.emit('exit', 1);
    await expect(settled).resolves.toEqual({
      kind: 'answered',
      answer: { kind: 'any' },
      threadEnded: true,
    });
    expect(thread.unref).not.toHaveBeenCalled();
  });

  test('tells the start of the thread, which is no answer', async () => {
    const thread = new FakeThread();
    const onStarted = vi.fn();
    const settled = settleReader(() => thread, { ...BOUNDS, onStarted });
    expect(onStarted).not.toHaveBeenCalled();
    thread.emit('message', { started: true });
    expect(onStarted).toHaveBeenCalledOnce();
    thread.emit('message', 'done');
    thread.emit('exit', 0);
    await expect(settled).resolves.toMatchObject({ kind: 'answered', answer: 'done' });
  });

  const FAILURES = [
    { event: 'error', value: new RangeError('no memory'), detail: 'RangeError: no memory' },
    { event: 'exit', value: 3, detail: 'it ended with the code 3 and no answer' },
  ];

  test.each(FAILURES)('tells a thread that failed by its $event', async (row) => {
    const thread = new FakeThread();
    const settled = settling(thread);
    thread.emit(row.event, row.value);
    thread.emit('exit', 1);
    await expect(settled).resolves.toEqual({
      kind: 'failed',
      detail: row.detail,
      threadEnded: true,
    });
  });

  test('tells a thread that did not start', async () => {
    const start = () => {
      throw new Error('no thread today');
    };
    const settled = await settleReader(start, BOUNDS);
    expect(settled).toEqual({
      kind: 'failed',
      detail: 'Error: no thread today',
      threadEnded: true,
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  test('ends the thread at the stop, long before the limit', async () => {
    const thread = new FakeThread();
    const stop = new AbortController();
    const settled = settling(thread, stop.signal);
    stop.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(thread.terminate).toHaveBeenCalledOnce();
    thread.emit('exit', 1);
    await expect(settled).resolves.toEqual({ kind: 'cut', cause: 'stopped', threadEnded: true });
  });

  test('ends the thread at the limit, and not before', async () => {
    const thread = new FakeThread();
    const settled = settling(thread);
    await vi.advanceTimersByTimeAsync(LIMIT_MS - 1);
    expect(thread.terminate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(thread.terminate).toHaveBeenCalledOnce();
    thread.emit('exit', 1);
    await expect(settled).resolves.toEqual({ kind: 'cut', cause: 'limit', threadEnded: true });
  });

  test('starts no thread after a stop or with no time left', async () => {
    const start = vi.fn(() => new FakeThread());
    const stopped = await settleReader(start, { ...BOUNDS, signal: AbortSignal.abort() });
    expect(stopped).toEqual({ kind: 'cut', cause: 'stopped', threadEnded: true });
    const late = await settleReader(start, { ...BOUNDS, limitMs: 0 });
    expect(late).toEqual({ kind: 'cut', cause: 'limit', threadEnded: true });
    expect(start).not.toHaveBeenCalled();
  });

  test('tells an answer as late when the clock passed the limit before the timer fired', async () => {
    const thread = new FakeThread();
    const settled = settling(thread);
    vi.spyOn(performance, 'now').mockReturnValue(performance.now() + LIMIT_MS);
    thread.emit('message', 'late');
    thread.emit('exit', 0);
    await expect(settled).resolves.toMatchObject({ kind: 'cut', cause: 'limit' });
  });

  describe('keeps the first of two', () => {
    const stop = (_thread: FakeThread, controller: AbortController) => controller.abort();
    const limit = () => vi.advanceTimersByTime(LIMIT_MS);
    const answer = (thread: FakeThread) => thread.emit('message', 'done');
    const error = (thread: FakeThread) => thread.emit('error', new Error('broken'));

    const PAIRS = [
      { name: 'an answer, then a stop', events: [answer, stop], kept: { kind: 'answered' } },
      { name: 'an answer, then an error', events: [answer, error], kept: { kind: 'answered' } },
      { name: 'a stop, then an answer', events: [stop, answer], kept: { cause: 'stopped' } },
      { name: 'a stop, then the limit', events: [stop, limit], kept: { cause: 'stopped' } },
      { name: 'the limit, then a stop', events: [limit, stop], kept: { cause: 'limit' } },
    ];

    test.each(PAIRS)('$name', async ({ events, kept }) => {
      const thread = new FakeThread();
      const controller = new AbortController();
      const settled = settling(thread, controller.signal);
      for (const event of events) {
        event(thread, controller);
      }
      thread.emit('exit', 1);
      await expect(settled).resolves.toMatchObject(kept);
    });
  });

  test('leaves no timer and no listener on the signal', async () => {
    const thread = new FakeThread();
    const { signal } = new AbortController();
    const settled = settling(thread, signal);
    expect(getEventListeners(signal, 'abort')).toHaveLength(1);
    thread.emit('message', 'done');
    thread.emit('exit', 0);
    await settled;
    expect(getEventListeners(signal, 'abort')).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  describe('lets go of a thread that does not end in its time', () => {
    const ENDINGS = [
      { after: 'an answer', signal: undefined, message: 'done', kind: 'answered' },
      { after: 'a stop', signal: new AbortController(), message: null, kind: 'cut' },
    ];

    test.each(ENDINGS)('after $after', async ({ signal, message, kind }) => {
      const thread = new FakeThread();
      // Not a mock, which would take the rejection itself: one nobody takes fails the run.
      thread.terminate = () => Promise.reject(new Error('it cannot be ended'));
      const settled = settling(thread, signal?.signal);
      signal?.abort();
      if (message !== null) {
        thread.emit('message', message);
      }
      await vi.advanceTimersByTimeAsync(GRACE_MS - 1);
      expect(thread.unref).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await expect(settled).resolves.toMatchObject({ kind, threadEnded: false });
      expect(thread.unref).toHaveBeenCalledOnce();
      // An error event with no listener is thrown, and would end the program.
      expect(() => thread.emit('error', new Error('later'))).not.toThrow();
    });
  });
});

/** Ends every thread the test started: none outlives it, whatever the code under test did. */
async function endStartedThreads(): Promise<void> {
  // A clock or a `terminate` of the test's own would hold the end back.
  vi.useRealTimers();
  vi.restoreAllMocks();
  const ends = staged.threads.splice(0).map((thread) => thread.terminate());
  await within(Promise.all(ends), 'end of the threads in the cleanup', CLEANUP_WAIT_MS);
}

function within<T>(work: Promise<T>, what: string, limitMs = REAL_WAIT_MS): Promise<T> {
  const { promise, reject } = Promise.withResolvers<never>();
  const timer = setTimeout(() => reject(new Error(`no ${what} in time`)), limitMs);
  return Promise.race([work, promise]).finally(() => clearTimeout(timer));
}

describe('boundedRead', { timeout: REAL_TEST_MS }, () => {
  const REAL_BOUNDS = { limitMs: REAL_WAIT_MS, graceMs: REAL_WAIT_MS };

  test('reads a project in a thread of its own, which is given the memory', async () => {
    try {
      const bytes = await bytesOfFile(DESCRIBED_WINDOWS);
      const read = await boundedRead(bytes, FIRST_PROJECT, REAL_BOUNDS);
      expect(read).toMatchObject({
        kind: 'read',
        bundle: { mark: `${FIRST_PROJECT}:1000`, entrySceneKey: 'start' },
        counts: { lines: 3 },
        mapped: { human: 1 },
        readerEnded: true,
      });
      expect(bytes).toHaveLength(0);
      expect(staged.threads).toHaveLength(1);
    } finally {
      await endStartedThreads();
    }
  });

  test('gives the refusal of the thread as it is', async () => {
    try {
      const bytes = await bytesOfFile(DESCRIBED_WINDOWS);
      const read = await boundedRead(bytes, 'no-such-project', REAL_BOUNDS);
      expect(read).toEqual({
        kind: 'refused',
        reason: 'no_project',
        detail: 'the file holds no project of this id: check the id',
        readerEnded: true,
      });
    } finally {
      await endStartedThreads();
    }
  });

  const FAILURES = [
    { mode: 'throw', cause: 'RangeError: refused on purpose' },
    { mode: 'exit', cause: 'it ended with the code 3 and no answer' },
    { mode: 'odd_message', cause: 'it gave an answer of another form' },
  ];

  test.each(FAILURES)('tells a thread whose work is: $mode', async ({ mode, cause }) => {
    staged.mode = mode;
    try {
      const read = await boundedRead(new Uint8Array(1), FIRST_PROJECT, REAL_BOUNDS);
      expect(read).toEqual({
        kind: 'refused',
        reason: 'reader_failed',
        detail: `the thread that reads the project failed: ${cause}`,
        readerEnded: true,
      });
    } finally {
      await endStartedThreads();
    }
  });

  test('ends a thread stuck in one synchronous call at the stop', async () => {
    staged.mode = 'blocked';
    const events: string[] = [];
    const stop = new AbortController();
    const started = Promise.withResolvers<void>();
    const onStarted = () => started.resolve();
    try {
      const bounds = { ...REAL_BOUNDS, signal: stop.signal, onStarted };
      const read = boundedRead(new Uint8Array(1), FIRST_PROJECT, bounds);
      await within(started.promise, 'start of the thread');
      const exit = Promise.withResolvers<void>();
      const [thread] = staged.threads;
      if (thread === undefined) {
        throw new Error('no thread was started');
      }
      thread.once('exit', (code) => {
        events.push(`exit ${code}`);
        exit.resolve();
      });
      const terminate = thread.terminate.bind(thread);
      vi.spyOn(thread, 'terminate').mockImplementation(() => {
        events.push('terminate');
        return terminate();
      });
      stop.abort();
      await within(exit.promise, 'end of the thread');
      // A thread that ended by itself has the code 0, and nobody ended it before.
      expect(events).toEqual(['terminate', 'exit 1']);
      await expect(read).resolves.toEqual({
        kind: 'refused',
        reason: 'read_not_finished',
        detail: 'the reading was stopped before its end, so nothing was taken: start it again',
        readerEnded: true,
      });
    } finally {
      await endStartedThreads();
    }
  });

  test('tells of a thread that goes on after its answer', async () => {
    staged.mode = 'answer_and_idle';
    const { Worker: AnyWorker } = await import('node:worker_threads');
    vi.spyOn(AnyWorker.prototype, 'terminate').mockResolvedValueOnce(0);
    try {
      const bounds = { limitMs: REAL_WAIT_MS, graceMs: 1 };
      const read = await boundedRead(new Uint8Array(1), FIRST_PROJECT, bounds);
      expect(read).toEqual({ kind: 'read', readerEnded: false });
    } finally {
      await endStartedThreads();
    }
  });

  test('names the limit when that ends the thread, and a thread that goes on', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    staged.mode = 'idle';
    const { Worker: AnyWorker } = await import('node:worker_threads');
    vi.spyOn(AnyWorker.prototype, 'terminate').mockResolvedValueOnce(0);
    try {
      const bounds = { ...BOUNDS, wholeLimitMs: 7000 };
      const read = boundedRead(new Uint8Array(1), FIRST_PROJECT, bounds);
      // The limit is the one given with the call, whatever the caller does with its object later.
      bounds.wholeLimitMs = 1000;
      await vi.advanceTimersByTimeAsync(LIMIT_MS);
      await vi.advanceTimersByTimeAsync(GRACE_MS);
      await expect(read).resolves.toEqual({
        kind: 'refused',
        reason: 'read_not_finished',
        detail:
          'the reading reached its time limit of 7 seconds before its end, so nothing was taken: start it again; the thread that read it has not ended yet: it holds memory, and this program cannot end by itself before it does',
        readerEnded: false,
      });
    } finally {
      await endStartedThreads();
    }
  });
});
