import { boundedRead } from '../system/bounded-read.ts';
import { EARLIER_FILE_LIMIT_BYTES, readHeld } from '../system/held-bytes.ts';
import type { EarlierRead } from '../types/earlier-read.ts';

/**
 * How long one project may take, from the opening of the file to its outcome. The answer may come
 * `READER_END_GRACE_MS` later: the end of the thread is waited for after it.
 */
export const EARLIER_READ_LIMIT_MS = 300_000;

/** How long a reading thread that was told to end is waited for. */
export const READER_END_GRACE_MS = 10_000;

/**
 * Reads one project of the program's earlier generation out of its database file. The limit and
 * the stop hold for both parts, the reading of the file and the work of the thread.
 *
 * A program that lives on must not call this in its own process. A thread inside a long call to
 * SQLite cannot be ended: until the call returns it keeps the memory of the file, and the process
 * cannot end by itself. `readerEnded` tells of it, and then the caller has to end its own process:
 * `process.exit` waits for the thread too, and only an end from outside the process's own exit,
 * `process.kill(process.pid, 'SIGKILL')`, does not.
 */
export async function readEarlierProject(
  file: string,
  projectId: string,
  options: { signal?: AbortSignal } = {},
): Promise<EarlierRead> {
  const { signal = new AbortController().signal } = options;
  const endsAt = performance.now() + EARLIER_READ_LIMIT_MS;
  const held = await readHeld(file, signal, {
    ms: EARLIER_READ_LIMIT_MS,
    bytes: EARLIER_FILE_LIMIT_BYTES,
  });
  if (held.kind === 'refused') {
    // No thread was started.
    return { ...held, readerEnded: true };
  }
  // Each part is given its own time and the caller's stop, so each names what ended it.
  const limitMs = endsAt - performance.now();
  return boundedRead(held.bytes, projectId, {
    limitMs,
    wholeLimitMs: EARLIER_READ_LIMIT_MS,
    graceMs: READER_END_GRACE_MS,
    signal,
  });
}
