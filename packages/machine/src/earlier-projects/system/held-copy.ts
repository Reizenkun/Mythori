import { type FileHandle, mkdtemp, open, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HeldCopy, HeldCopyRefusal } from '../types/earlier.ts';
import { formatProblem } from './read-rows.ts';

// libuv's UV_FS_O_EXLOCK, a number Node's fs.constants does not name on Windows. The file is
// opened for reading and shared with nobody: the open fails with EBUSY while any other handle
// to the file is open, and every other open fails with EBUSY while this one is.
const READ_SHARED_WITH_NOBODY = 0x10000000;
const HELD_BY_ANOTHER = 'EBUSY';
const MISSING_CODES: ReadonlySet<unknown> = new Set(['ENOENT', 'ENOTDIR']);

const FOLDER_PREFIX = 'mythori-earlier-file-';
const COPY_NAME = 'copy.db';
const CHUNK_BYTES = 1024 * 1024;
const FILE_HEAD = Buffer.from('SQLite format 3\0', 'latin1');

/** How long a copy may take: a longer one is given up. */
export const COPY_LIMIT_MS = 300_000;

// A program that looks at each new file, such as a virus scanner, may hold the copy for a moment.
const REMOVE_RETRIES = 10;
const REMOVE_RETRY_DELAY_MS = 100;

/** When the work must end: at the caller's signal, or at a point of the steady clock. */
interface Halt {
  signal: AbortSignal;
  endsAt: number;
}

/** Ends the work from any depth with the answer the caller gets; it never leaves this file. */
class Refusal extends Error {
  readonly reason: HeldCopyRefusal;

  constructor(reason: HeldCopyRefusal, detail: string) {
    super(detail);
    this.reason = reason;
  }
}

/**
 * Copies a database file while no other program can have it open, and checks that the copy can be
 * read as one of the program's earlier generation. Nothing is written to the file or beside it.
 */
export async function copyHeld(file: string, signal: AbortSignal): Promise<HeldCopy> {
  const halt: Halt = { signal, endsAt: performance.now() + COPY_LIMIT_MS };
  try {
    return await holdAndCopy(file, halt);
  } catch (error) {
    const refusal = asRefusal(error);
    return { kind: 'refused', reason: refusal.reason, detail: refusal.message };
  }
}

// What is not a refusal yet is a call to the system that failed on the way.
function asRefusal(error: unknown): Refusal {
  if (error instanceof Refusal) {
    return error;
  }
  return new Refusal(
    'copy_failed',
    `the file could not be copied into ${tmpdir()}, which needs free space of the file's size: ${messageOf(error)}`,
  );
}

async function holdAndCopy(file: string, halt: Halt): Promise<HeldCopy> {
  if (process.platform !== 'win32') {
    throw new Refusal(
      'cannot_know',
      'this system gives no way to hold the file closed to others, so it cannot be told whether it is being written: read it on Windows',
    );
  }
  refuseWhenHalted(halt);
  const place = await placeOf(file);
  refuseWhenHalted(halt);
  const source = await openHeld(place);
  try {
    await refuseUnfinishedWrites(place);
    const size = await sizeOfDatabase(source, place);
    refuseWhenHalted(halt);
    return await copyToOwnFolder(source, { place, size, halt });
  } finally {
    await source.close();
  }
}

function refuseWhenHalted(halt: Halt): void {
  if (halt.signal.aborted) {
    throw new Refusal(
      'copy_not_finished',
      'the copy was stopped before its end, so nothing was read: start it again',
    );
  }
  if (performance.now() >= halt.endsAt) {
    throw new Refusal(
      'copy_not_finished',
      `the copy did not end within ${COPY_LIMIT_MS / 60_000} minutes: start it again when the disks are less busy`,
    );
  }
}

// The journals lie beside the file itself under its full name, so a link to it and a short name
// are followed first.
async function placeOf(file: string): Promise<string> {
  try {
    return await realpath(file);
  } catch (error) {
    throw notOpened(file, error);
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
    throw notOpened(place, error);
  }
}

function notOpened(file: string, error: unknown): Refusal {
  if (MISSING_CODES.has(codeOf(error))) {
    return new Refusal('no_file', `there is no file ${file}: check the path`);
  }
  return new Refusal('copy_failed', `the file ${file} could not be opened: ${messageOf(error)}`);
}

// Nobody else can open the file while it is held, so what lies beside it stays as it is seen.
async function refuseUnfinishedWrites(place: string): Promise<void> {
  const rollbackJournal = `${place}-journal`;
  const isRollbackLeft = (await sizeBeside(rollbackJournal)) !== null;
  if (isRollbackLeft) {
    throw new Refusal(
      'needs_recovery',
      `${rollbackJournal} lies beside the file, so the last write to it did not end: start the program the file belongs to, which repairs it, close that program and start again`,
    );
  }
  const writeAheadJournal = `${place}-wal`;
  const waitingBytes = (await sizeBeside(writeAheadJournal)) ?? 0;
  if (waitingBytes > 0) {
    throw new Refusal(
      'journal_not_empty',
      `${writeAheadJournal} holds changes that are not in the file yet: start the program the file belongs to and close it in the ordinary way, which writes them in, and start again`,
    );
  }
}

/** The size of a file, or null when none stands there; a look that fails otherwise refuses the file. */
async function sizeBeside(place: string): Promise<number | null> {
  try {
    const stats = await stat(place);
    return stats.size;
  } catch (error) {
    if (MISSING_CODES.has(codeOf(error))) {
      return null;
    }
    throw new Refusal(
      'cannot_know',
      `it cannot be told whether the file is whole, because ${place} could not be looked at: ${messageOf(error)}`,
    );
  }
}

async function sizeOfDatabase(source: FileHandle, place: string): Promise<number> {
  const stats = await source.stat();
  if (!stats.isFile()) {
    throw new Refusal('no_file', `${place} is not a file: check the path`);
  }
  const head = Buffer.alloc(FILE_HEAD.length);
  await source.read(head, 0, head.length, 0);
  if (!head.equals(FILE_HEAD)) {
    throw notThisFormat(place, 'it is not a SQLite database');
  }
  return stats.size;
}

function notThisFormat(place: string, problem: string): Refusal {
  return new Refusal(
    'not_this_format',
    `${place} is not a database file of the program's earlier generation (${problem}): check the path`,
  );
}

interface CopyTask {
  place: string;
  size: number;
  halt: Halt;
}

async function copyToOwnFolder(source: FileHandle, task: CopyTask): Promise<HeldCopy> {
  const folder = await mkdtemp(join(tmpdir(), FOLDER_PREFIX));
  try {
    const path = join(folder, COPY_NAME);
    await writeCopy(source, path, task);
    // Its own program may have the file back as soon as its bytes are copied.
    await source.close();
    const problem = formatProblem(path);
    if (problem !== null) {
      throw notThisFormat(task.place, problem);
    }
    refuseWhenHalted(task.halt);
    return { kind: 'copied', path, remove: () => removeFolder(folder) };
  } catch (error) {
    try {
      await removeFolder(folder);
    } catch (removeError) {
      const refusal = asRefusal(error);
      throw new Refusal(refusal.reason, `${refusal.message}; and ${messageOf(removeError)}`);
    }
    throw error;
  }
}

async function writeCopy(source: FileHandle, path: string, task: CopyTask): Promise<void> {
  refuseWhenHalted(task.halt);
  const target = await open(path, 'wx');
  try {
    const copied = await copyBytes(source, target, task.halt);
    if (copied !== task.size) {
      throw new Error(`${copied} bytes were read of a file of ${task.size}`);
    }
  } finally {
    await target.close();
  }
}

/** Copies from the first byte to the last and tells how many there were. */
async function copyBytes(source: FileHandle, target: FileHandle, halt: Halt): Promise<number> {
  const chunk = Buffer.allocUnsafe(CHUNK_BYTES);
  let copied = 0;
  while (true) {
    const { bytesRead } = await source.read(chunk, 0, chunk.length, copied);
    refuseWhenHalted(halt);
    if (bytesRead === 0) {
      return copied;
    }
    await target.appendFile(chunk.subarray(0, bytesRead));
    copied += bytesRead;
  }
}

async function removeFolder(folder: string): Promise<void> {
  try {
    await rm(folder, {
      recursive: true,
      force: true,
      maxRetries: REMOVE_RETRIES,
      retryDelay: REMOVE_RETRY_DELAY_MS,
    });
  } catch (error) {
    throw new Error(
      `the folder ${folder}, which holds a copy of the file, could not be removed: ${messageOf(error)}. Remove it by hand`,
      { cause: error },
    );
  }
}

function codeOf(error: unknown): unknown {
  return (error as NodeJS.ErrnoException).code;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
