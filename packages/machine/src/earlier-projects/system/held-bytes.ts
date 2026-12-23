import { type FileHandle, open, realpath, stat } from 'node:fs/promises';
import type { HeldBytes, HeldRefusal } from '../types/earlier.ts';

// libuv's UV_FS_O_EXLOCK, a number Node's fs.constants does not name on Windows. The file is
// opened for reading and shared with nobody: the open fails with EBUSY while any other handle
// to the file is open, and every other open fails with EBUSY while this one is.
const READ_SHARED_WITH_NOBODY = 0x10000000;
const HELD_BY_ANOTHER = 'EBUSY';
const MISSING_CODES: ReadonlySet<unknown> = new Set(['ENOENT', 'ENOTDIR']);

const FILE_HEAD = Buffer.from('SQLite format 3\0', 'latin1');
const CHUNK_BYTES = 8 * 1024 * 1024;
const MS_IN_SECOND = 1000;

/** How long a reading may take: a longer one is given up. */
export const HELD_READ_LIMIT_MS = 300_000;

/**
 * The largest file read: all of it is held in memory, and a database made of the bytes keeps a copy
 * of its own and sorts there too. Measured on one file of 232 MB: the process held 300 MB after the
 * reading, and up to 692 MB while one project of it was queried.
 */
export const EARLIER_FILE_LIMIT_BYTES = 1024 ** 3;

interface Bounds {
  signal: AbortSignal;
  /** The limit as it was given, for the answer. */
  ms: number;
  /** The same limit as a point of the steady clock. */
  endsAt: number;
  bytes: number;
}

/** Ends the work from any depth with the answer the caller gets; it never leaves this file. */
class Refusal extends Error {
  readonly reason: HeldRefusal;

  constructor(reason: HeldRefusal, detail: string) {
    super(detail);
    this.reason = reason;
  }
}

/**
 * Reads a database file into memory while no other program can have it open, and only when no
 * change waits in a journal beside it. No copy of the file is made on the disk, and nothing is
 * written to it or beside it. The stop and the limit are looked at on the way, after each piece
 * read too, and once more when the file is let go: one call to the system that never returns is
 * not ended.
 */
export async function readHeld(
  file: string,
  signal: AbortSignal,
  limits: { ms: number; bytes: number } = {
    ms: HELD_READ_LIMIT_MS,
    bytes: EARLIER_FILE_LIMIT_BYTES,
  },
): Promise<HeldBytes> {
  const { ms, bytes } = limits;
  const bounds: Bounds = { signal, ms, endsAt: performance.now() + ms, bytes };
  try {
    const read = await holdAndRead(file, bounds);
    // Once more when the file is let go: what ended too late is told as late.
    refuseWhenHalted(bounds);
    return read;
  } catch (error) {
    if (error instanceof Refusal) {
      return { kind: 'refused', reason: error.reason, detail: error.message };
    }
    // What is not a refusal is a call to the system that failed on the way.
    const detail = `the file could not be read: ${messageOf(error)}`;
    return { kind: 'refused', reason: 'read_failed', detail };
  }
}

async function holdAndRead(file: string, bounds: Bounds): Promise<HeldBytes> {
  if (process.platform !== 'win32') {
    throw new Refusal(
      'cannot_know',
      'this system gives no way to hold the file closed to others, so it cannot be told whether it is being written: read it on Windows',
    );
  }
  refuseWhenHalted(bounds);
  const place = await placeOf(file);
  refuseWhenHalted(bounds);
  const source = await openHeld(place);
  try {
    const size = await sizeOf(source, place, bounds);
    await refuseUnfinishedWrites(place, bounds);
    const bytes = await readWhole(source, { place, size, bounds });
    const { size: sizeAfter } = await source.stat();
    if (sizeAfter !== size) {
      throw new Refusal(
        'read_failed',
        `the file held ${size} bytes before it was read and ${sizeAfter} after: start again`,
      );
    }
    return { kind: 'read', bytes, place };
  } finally {
    await source.close();
  }
}

function refuseWhenHalted(bounds: Bounds): void {
  if (bounds.signal.aborted) {
    throw new Refusal(
      'read_not_finished',
      'the reading was stopped before its end, so nothing was taken: start it again',
    );
  }
  if (performance.now() >= bounds.endsAt) {
    throw new Refusal(
      'read_not_finished',
      `the reading did not end within ${bounds.ms / MS_IN_SECOND} seconds: start it again when the disk is less busy`,
    );
  }
}

// The journals lie beside the file itself under its full name, so a link to it and a short name
// are followed first.
async function placeOf(file: string): Promise<string> {
  try {
    return await realpath(file);
  } catch (error) {
    if (MISSING_CODES.has(codeOf(error))) {
      throw new Refusal('no_file', `there is no file ${file}: check the path`);
    }
    throw error;
  }
}

async function openHeld(place: string): Promise<FileHandle> {
  try {
    return await open(place, READ_SHARED_WITH_NOBODY);
  } catch (error) {
    if (codeOf(error) === HELD_BY_ANOTHER) {
      throw new Refusal(
        'held_open',
        `another program has the file ${place} open: close it and start again`,
      );
    }
    throw error;
  }
}

/** The size of the file, when it is one that can be read whole and has no name elsewhere. */
async function sizeOf(source: FileHandle, place: string, bounds: Bounds): Promise<number> {
  const stats = await source.stat();
  refuseWhenHalted(bounds);
  if (!stats.isFile()) {
    throw new Refusal('no_file', `${place} is not a file: check the path`);
  }
  // A program that opens the file by another name keeps its journals beside that name.
  if (stats.nlink > 1) {
    throw new Refusal(
      'cannot_know',
      `the file ${place} has ${stats.nlink} names on this disk, and a journal beside another of them cannot be seen from here: leave the file one name (fsutil hardlink list shows them) and start again`,
    );
  }
  if (stats.size === 0) {
    throw new Refusal('not_this_format', `the file ${place} is empty: check the path`);
  }
  if (stats.size > bounds.bytes) {
    throw new Refusal(
      'too_large',
      `the file ${place} holds ${stats.size} bytes, and at most ${bounds.bytes} are read: check the path`,
    );
  }
  return stats.size;
}

// Nobody else can open the file while it is held, so no change of it can start to wait there.
async function refuseUnfinishedWrites(place: string, bounds: Bounds): Promise<void> {
  const rollbackJournal = `${place}-journal`;
  const rollbackBytes = await sizeBeside(rollbackJournal);
  refuseWhenHalted(bounds);
  if (rollbackBytes > 0) {
    throw new Refusal(
      'needs_recovery',
      `${rollbackJournal} lies beside the file, so the last write to it did not end: start the program the file belongs to, which repairs it, close that program and start again`,
    );
  }
  const writeAheadJournal = `${place}-wal`;
  const waitingBytes = await sizeBeside(writeAheadJournal);
  refuseWhenHalted(bounds);
  if (waitingBytes > 0) {
    throw new Refusal(
      'journal_not_empty',
      `${writeAheadJournal} holds changes that are not in the file yet: start the program the file belongs to and close it in the ordinary way, which writes them in, and start again`,
    );
  }
}

/** The size of a journal, 0 when there is none: an empty one holds nothing either. */
async function sizeBeside(journal: string): Promise<number> {
  try {
    const stats = await stat(journal);
    return stats.size;
  } catch (error) {
    if (MISSING_CODES.has(codeOf(error))) {
      return 0;
    }
    throw new Refusal(
      'cannot_know',
      `it cannot be told whether the file is whole, because ${journal} could not be looked at: ${messageOf(error)}`,
    );
  }
}

interface ReadTask {
  place: string;
  size: number;
  bounds: Bounds;
}

async function readWhole(source: FileHandle, task: ReadTask): Promise<Uint8Array<ArrayBuffer>> {
  const { place, size, bounds } = task;
  const bytes = memoryFor(size);
  // The head first, so that a large file of another kind is refused before it is read.
  const headEnd = Math.min(FILE_HEAD.length, size);
  await fill(source, bytes.subarray(0, headEnd), { from: 0, bounds });
  const isDatabase = FILE_HEAD.equals(bytes.subarray(0, headEnd));
  if (!isDatabase) {
    throw new Refusal(
      'not_this_format',
      `the file ${place} is not an SQLite database: check the path`,
    );
  }
  await fill(source, bytes.subarray(headEnd), { from: headEnd, bounds });
  return bytes;
}

/** Fills the memory with the file's bytes from a position on: one read may give fewer. */
async function fill(
  source: FileHandle,
  memory: Uint8Array,
  { from, bounds }: { from: number; bounds: Bounds },
): Promise<void> {
  let done = 0;
  while (done < memory.length) {
    const length = Math.min(CHUNK_BYTES, memory.length - done);
    const { bytesRead } = await source.read(memory, done, length, from + done);
    refuseWhenHalted(bounds);
    if (bytesRead === 0) {
      const wanted = from + memory.length;
      throw new Refusal(
        'read_failed',
        `the file ended after ${from + done} bytes, where ${wanted} were expected: start again`,
      );
    }
    done += bytesRead;
  }
}

// Memory of its own and not a piece of Node's shared pool, so it can be handed to a thread.
function memoryFor(size: number): Uint8Array<ArrayBuffer> {
  try {
    return new Uint8Array(size);
  } catch (error) {
    throw new Refusal(
      'read_failed',
      `the system did not give the ${size} bytes of memory the file takes (${messageOf(error)}): close other programs and start again`,
    );
  }
}

function codeOf(error: unknown): unknown {
  return (error as NodeJS.ErrnoException).code;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
