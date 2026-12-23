import { Worker } from 'node:worker_threads';
import { causeOf } from '../tools/refusal.ts';
import type { EarlierRead, ReaderAnswer } from '../types/earlier-read.ts';
import type { ReaderBounds, ReaderSettled, ReaderThread } from '../types/reader-thread.ts';

const MS_IN_SECOND = 1000;

const STILL_RUNS =
  '; the thread that read it has not ended yet: it holds memory, and this program cannot end by itself before it does';

type Outcome =
  | { kind: 'answered'; answer: unknown }
  | { kind: 'failed'; detail: string }
  | { kind: 'cut'; cause: 'limit' | 'stopped' };

/**
 * Reads one project out of the file's bytes in a thread of its own, because neither a query nor a
 * window's pattern can be stopped from inside. The memory of the bytes is given to the thread:
 * the caller has none of them after the call.
 */
export async function boundedRead(
  bytes: Uint8Array<ArrayBuffer>,
  projectId: string,
  bounds: ReaderBounds,
): Promise<EarlierRead> {
  const { limitMs, wholeLimitMs = limitMs } = bounds;
  const start = () =>
    new Worker(new URL('./reader-worker.ts', import.meta.url), {
      workerData: { bytes, projectId },
      transferList: [bytes.buffer],
    });
  const settled = await settleReader(start, bounds);
  const answer = answerOf(settled, wholeLimitMs);
  const readerEnded = settled.threadEnded;
  if (answer.kind === 'read' || readerEnded) {
    return { ...answer, readerEnded };
  }
  return { ...answer, detail: `${answer.detail}${STILL_RUNS}`, readerEnded };
}

function answerOf(settled: ReaderSettled, wholeLimitMs: number): ReaderAnswer {
  switch (settled.kind) {
    case 'answered':
      return isReaderAnswer(settled.answer)
        ? settled.answer
        : failed('it gave an answer of another form');
    case 'failed':
      return failed(settled.detail);
    case 'cut': {
      const detail =
        settled.cause === 'stopped'
          ? 'the reading was stopped before its end, so nothing was taken: start it again'
          : `the reading reached its time limit of ${wholeLimitMs / MS_IN_SECOND} seconds before its end, so nothing was taken: start it again`;
      return { kind: 'refused', reason: 'read_not_finished', detail };
    }
  }
}

function failed(cause: string): ReaderAnswer {
  const detail = `the thread that reads the project failed: ${cause}`;
  return { kind: 'refused', reason: 'reader_failed', detail };
}

// The thread is this program's own, so its answer is told from a stray message by its kind alone.
function isReaderAnswer(answer: unknown): answer is ReaderAnswer {
  const kind = (answer as { kind?: unknown } | null | undefined)?.kind;
  return kind === 'read' || kind === 'refused';
}

/**
 * Waits for the first thing that comes of a thread: its answer, its failure, its end without an
 * answer, the limit or the stop. That one stands, whatever comes after it. Then the thread is
 * ended. One that does not end in its time is not waited for here any longer, but Node waits for it
 * at the end of the process, after `process.exit` too: a call to SQLite cannot be cut short.
 */
export async function settleReader(
  start: () => ReaderThread,
  bounds: ReaderBounds,
): Promise<ReaderSettled> {
  const { limitMs, graceMs, signal, onStarted } = bounds;
  const endsAt = performance.now() + limitMs;
  if (signal?.aborted === true) {
    return { kind: 'cut', cause: 'stopped', threadEnded: true };
  }
  if (limitMs <= 0) {
    return { kind: 'cut', cause: 'limit', threadEnded: true };
  }
  let thread: ReaderThread;
  try {
    thread = start();
  } catch (error) {
    return { kind: 'failed', detail: causeOf(error), threadEnded: true };
  }
  const outcome = Promise.withResolvers<Outcome>();
  const exit = Promise.withResolvers<boolean>();
  thread.on('error', (error) => outcome.resolve({ kind: 'failed', detail: causeOf(error) }));
  thread.on('exit', (code) => {
    outcome.resolve({ kind: 'failed', detail: `it ended with the code ${code} and no answer` });
    exit.resolve(true);
  });
  thread.on('message', (message) => {
    if ((message as { started?: unknown } | null)?.started === true) {
      onStarted?.();
      return;
    }
    // A busy main thread can take the answer before the timer that was due earlier.
    const isLate = performance.now() >= endsAt;
    outcome.resolve(
      isLate ? { kind: 'cut', cause: 'limit' } : { kind: 'answered', answer: message },
    );
  });
  const stop = () => outcome.resolve({ kind: 'cut', cause: 'stopped' });
  signal?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(() => outcome.resolve({ kind: 'cut', cause: 'limit' }), limitMs);
  const settled = await outcome.promise;
  clearTimeout(timer);
  signal?.removeEventListener('abort', stop);
  return { ...settled, threadEnded: await endThread(thread, exit, graceMs) };
}

async function endThread(
  thread: ReaderThread,
  exit: PromiseWithResolvers<boolean>,
  graceMs: number,
): Promise<boolean> {
  const timer = setTimeout(() => exit.resolve(false), graceMs);
  // A request to end that fails shows as a thread that has not ended.
  thread.terminate().catch(() => undefined);
  const hasEnded = await exit.promise;
  clearTimeout(timer);
  if (!hasEnded) {
    thread.unref();
  }
  return hasEnded;
}
