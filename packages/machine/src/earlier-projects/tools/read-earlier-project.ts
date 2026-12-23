import { boundedRead } from '../system/bounded-read.ts';
import { EARLIER_FILE_LIMIT_BYTES, readHeld } from '../system/held-bytes.ts';
import type { EarlierRead } from '../types/earlier-read.ts';

/** How long one project may take, from the opening of the file to the answer. */
export const EARLIER_READ_LIMIT_MS = 300_000;

/** How long a reading thread that was told to end is waited for. */
export const READER_END_GRACE_MS = 10_000;

/**
 * Reads one project of the program's earlier generation out of its database file. The limit and
 * the stop hold for both parts, the reading of the file and the work of the thread.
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
    return held;
  }
  // Each part is given its own time and the caller's stop, so each names what ended it.
  const limitMs = endsAt - performance.now();
  return boundedRead(held.bytes, projectId, { limitMs, graceMs: READER_END_GRACE_MS, signal });
}
