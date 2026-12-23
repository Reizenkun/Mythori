import { createHash } from 'node:crypto';
import {
  type FileHandle,
  link,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  stat,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { removeTemporaryFolders, temporaryFolder } from '../../../test-temporary-folder/index.ts';
import { EARLIER_FILE_LIMIT_BYTES, HELD_READ_LIMIT_MS, readHeld } from '../../system/held-bytes.ts';
import type { HeldBytes, HeldRefusal } from '../../types/earlier.ts';
import { buildEarlierFile, changeFile, SERVICE_MARKER } from '../earlier-file.ts';

const IS_WINDOWS = process.platform === 'win32';

// The number the code opens the file with, written again: a test that took it from there would
// agree with any other number.
const SHARED_WITH_NOBODY = 0x10000000;
const NO_STOP = new AbortController().signal;
const LIMITS = { ms: HELD_READ_LIMIT_MS, bytes: EARLIER_FILE_LIMIT_BYTES };
// More than the piece the file is read by, so the reading takes one piece more.
const LARGE_FILLER_BYTES = 9_000_000;
const ADD_FILLER = `
  create table filler (bytes blob);
  insert into filler values (randomblob(${LARGE_FILLER_BYTES}));`;

// What the disk or the time does only by chance, put beside the real calls.
const staged = vi.hoisted(() => ({
  /** A look at a file whose name ends so fails. */
  unseenEnding: null as string | null,
  /** A link and the file it leads to: Windows lets few accounts make a real one. */
  link: null as { from: string; to: string } | null,
  /** Runs once, when the next file opened has been closed. */
  onClosed: null as (() => void) | null,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const lookAt = async (...args: Parameters<typeof actual.stat>) => {
    const ending = staged.unseenEnding;
    if (ending !== null && String(args[0]).endsWith(ending)) {
      throw Object.assign(new Error('refused on purpose'), { code: 'EPERM' });
    }
    return actual.stat(...args);
  };
  const openFile = async (...args: Parameters<typeof actual.open>) => {
    const handle = await actual.open(...args);
    const onClosed = staged.onClosed;
    if (onClosed !== null) {
      staged.onClosed = null;
      const close = handle.close;
      handle.close = async () => {
        await close();
        onClosed();
      };
    }
    return handle;
  };
  const follow = async (path: string) => {
    const link = staged.link;
    return actual.realpath(link !== null && path === link.from ? link.to : path);
  };
  return { ...actual, open: openFile, realpath: follow, stat: lookAt as typeof actual.stat };
});

afterEach(async () => {
  staged.unseenEnding = null;
  staged.link = null;
  staged.onClosed = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
  await removeTemporaryFolders();
});

/** A file of the earlier generation, alone in its folder. */
async function builtFile(change?: string): Promise<string> {
  const folder = join(await temporaryFolder(), 'source');
  await mkdir(folder);
  const file = join(folder, 'app.db');
  buildEarlierFile(file);
  if (change !== undefined) {
    changeFile(file, change);
  }
  return file;
}

/** Everything about the folder of a file that a write to it or beside it would change. */
async function stateOfFolder(file: string): Promise<unknown[]> {
  const folder = dirname(file);
  const names = await readdir(folder);
  const states: unknown[] = [];
  for (const name of ['.', ...names]) {
    const place = join(folder, name);
    const stats = await stat(place, { bigint: true });
    const bytes = stats.isFile() ? await readFile(place) : '';
    const hash = createHash('sha256').update(bytes).digest('hex');
    states.push({
      name,
      size: stats.size,
      written: stats.mtimeNs,
      changed: stats.ctimeNs,
      made: stats.birthtimeNs,
      hash,
    });
  }
  return states;
}

interface Asked {
  /** The path given to the code when it is not the file's own. */
  named?: string;
  signal?: AbortSignal;
  limits?: { ms: number; bytes: number };
}

/**
 * Reads the file as the code does, and holds what is so after every outcome: its folder is as it
 * was, and no handle to the file is left.
 */
async function read(file: string, asked: Asked = {}): Promise<HeldBytes> {
  const before = await stateOfFolder(file);
  const held = await readHeld(asked.named ?? file, asked.signal ?? NO_STOP, asked.limits);
  // Fails while any handle to the file is open.
  const handle = await open(file, SHARED_WITH_NOBODY);
  await handle.close();
  expect(await stateOfFolder(file)).toEqual(before);
  return held;
}

function detailOf(held: HeldBytes, reason: HeldRefusal): string {
  if (held.kind === 'read') {
    throw new Error(`the file was read, and ${reason} was expected`);
  }
  expect(held.reason).toBe(reason);
  expect(held.detail).not.toContain(SERVICE_MARKER);
  return held.detail;
}

function bytesOf(held: HeldBytes): Uint8Array {
  if (held.kind === 'refused') {
    throw new Error(`the file was not read: ${held.reason}: ${held.detail}`);
  }
  return held.bytes;
}

async function codeOfOpen(file: string): Promise<unknown> {
  try {
    const handle = await open(file, 'r');
    await handle.close();
    return 'opened';
  } catch (error) {
    return (error as NodeJS.ErrnoException).code;
  }
}

// Every file handle of Node shares one prototype: a spy on it sees the calls of any handle.
async function handlePrototype(): Promise<FileHandle> {
  const handle = await open(import.meta.filename, 'r');
  await handle.close();
  return Object.getPrototypeOf(handle);
}

/** Runs `act` in the middle of the reading: when the first piece after the head was read. */
async function afterFirstPiece(act: () => unknown) {
  const prototype = await handlePrototype();
  const original = prototype.read as (...args: unknown[]) => Promise<unknown>;
  const spy = vi.spyOn(prototype, 'read');
  spy.mockImplementationOnce(original as typeof prototype.read);
  spy.mockImplementationOnce(async function (this: FileHandle, ...args: unknown[]) {
    const result = await original.apply(this, args);
    await act();
    return result as never;
  } as typeof prototype.read);
  return spy;
}

// Runs everywhere: on Windows the name of the system is changed for the time of the call.
test('refuses on a system that cannot hold a file closed to others', async () => {
  const file = await builtFile();
  const before = await stateOfFolder(file);
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  if (platform === undefined) {
    throw new Error('the process tells no platform');
  }
  let held: HeldBytes;
  try {
    Object.defineProperty(process, 'platform', { ...platform, value: 'linux' });
    held = await readHeld(file, NO_STOP);
  } finally {
    Object.defineProperty(process, 'platform', platform);
  }
  const detail = detailOf(held, 'cannot_know');
  expect(detail).toContain('no way to hold the file closed to others');
  expect(await stateOfFolder(file)).toEqual(before);
});

describe.runIf(IS_WINDOWS)('readHeld', () => {
  test('gives every byte of the file, and its full path', async () => {
    const file = await builtFile(ADD_FILLER);
    const held = await read(file, { named: file.toUpperCase() });
    const bytes = bytesOf(held);
    expect(Buffer.from(bytes).equals(await readFile(file))).toBe(true);
    expect(bytes.length).toBeGreaterThan(LARGE_FILLER_BYTES);
    // Memory of its own from end to end, as a thread that takes it over needs.
    expect(bytes.byteLength).toBe(bytes.buffer.byteLength);
    expect(held).toMatchObject({ place: await realpath(file) });
  });

  test('gives every byte when one read gives fewer than were asked for', async () => {
    const file = await builtFile();
    const prototype = await handlePrototype();
    const original = prototype.read as (...args: unknown[]) => Promise<unknown>;
    const spy = vi.spyOn(prototype, 'read');
    const readFew = async function (this: FileHandle, ...args: unknown[]) {
      const [memory, offset, length, position] = args;
      return original.call(this, memory, offset, Math.min(7, Number(length)), position);
    } as unknown as typeof prototype.read;
    // The head takes three such reads, and two more fall into what follows it.
    for (let i = 0; i < 5; i++) {
      spy.mockImplementationOnce(readFew);
    }
    const held = await readHeld(file, NO_STOP);
    spy.mockRestore();
    expect(Buffer.from(bytesOf(held)).equals(await readFile(file))).toBe(true);
  });

  test('lets no other open of the file succeed while it reads', async () => {
    const file = await builtFile(ADD_FILLER);
    const opens: unknown[] = [];
    const reads = await afterFirstPiece(async () => {
      opens.push(await codeOfOpen(file));
    });
    const held = await readHeld(file, NO_STOP);
    expect(held.kind).toBe('read');
    expect(opens).toEqual(['EBUSY']);
    // The head, the first piece and the rest: the open above came before the end.
    expect(reads.mock.calls.length).toBeGreaterThan(2);
    expect(await codeOfOpen(file)).toBe('opened');
  });

  test('takes its limits as they are at the call', async () => {
    const file = await builtFile();
    const limits = { ...LIMITS };
    const reading = readHeld(file, NO_STOP, limits);
    limits.ms = 0;
    limits.bytes = 1;
    expect((await reading).kind).toBe('read');
  });

  describe('a file another program has open', () => {
    const HOLDS = [
      { name: 'for reading, shared with all', flags: 'r' },
      { name: 'shared with nobody', flags: SHARED_WITH_NOBODY },
    ];

    test.each(HOLDS)('$name, is refused', async ({ flags }) => {
      const file = await builtFile();
      const handle = await open(file, flags);
      try {
        const detail = detailOf(await readHeld(file, NO_STOP), 'held_open');
        expect(detail).toContain('close it and start again');
      } finally {
        await handle.close();
      }
    });

    test('as a database, and does nothing with, is refused', async () => {
      const file = await builtFile();
      const database = new DatabaseSync(file);
      try {
        database.prepare('select count(*) from app_lines').get();
        detailOf(await readHeld(file, NO_STOP), 'held_open');
      } finally {
        database.close();
      }
    });
  });

  describe('a file whose last write may not be in it', () => {
    const JOURNALS: { name: string; ending: string; reason: HeldRefusal }[] = [
      { name: 'a rollback journal', ending: '-journal', reason: 'needs_recovery' },
      { name: 'a write-ahead journal', ending: '-wal', reason: 'journal_not_empty' },
    ];

    test.each(JOURNALS)('is refused for $name beside it', async ({ ending, reason }) => {
      const file = await builtFile();
      await writeFile(`${file}${ending}`, 'x');
      expect(detailOf(await read(file), reason)).toContain(`app.db${ending}`);
    });

    test.each(JOURNALS)('is read when $name beside it is empty', async ({ ending }) => {
      const file = await builtFile();
      await writeFile(`${file}${ending}`, '');
      expect((await read(file)).kind).toBe('read');
    });

    test('is refused by the journal beside it when it is named through a link', async () => {
      const file = await builtFile();
      await writeFile(`${file}-wal`, 'x');
      const named = join(dirname(dirname(file)), 'link.db');
      staged.link = { from: named, to: file };
      const detail = detailOf(await read(file, { named }), 'journal_not_empty');
      expect(detail).toContain('app.db-wal');
    });

    test('is refused when it has a second name, whose journals are not seen', async () => {
      const file = await builtFile();
      await link(file, join(dirname(dirname(file)), 'second.db'));
      const detail = detailOf(await read(file), 'cannot_know');
      expect(detail).toContain('has 2 names on this disk');
    });

    test.each(JOURNALS)('is refused when $name cannot be looked at', async ({ ending }) => {
      const file = await builtFile();
      staged.unseenEnding = ending;
      const detail = detailOf(await readHeld(file, NO_STOP), 'cannot_know');
      expect(detail).toContain(`app.db${ending} could not be looked at: refused on purpose`);
    });
  });

  describe('a path that names no such file', () => {
    test('is refused when nothing stands there', async () => {
      const file = await builtFile();
      const named = `${file}.gone`;
      expect(detailOf(await read(file, { named }), 'no_file')).toContain(named);
    });

    test('is refused when a folder stands there', async () => {
      const file = await builtFile();
      detailOf(await read(file, { named: dirname(file) }), 'no_file');
    });

    const OTHERS = [
      { name: 'an empty file', text: '', told: 'is empty' },
      { name: 'a file shorter than a head', text: 'SQLite', told: 'is not an SQLite database' },
      { name: 'a longer text', text: 'x'.repeat(5000), told: 'is not an SQLite database' },
    ];

    test.each(OTHERS)('is refused for $name', async ({ text, told }) => {
      const file = await builtFile();
      await writeFile(file, text);
      expect(detailOf(await read(file), 'not_this_format')).toContain(told);
    });

    test('is refused for a file over the limit, with both sizes', async () => {
      const file = await builtFile();
      const { size } = await stat(file);
      const limits = { ...LIMITS, bytes: 1000 };
      const detail = detailOf(await read(file, { limits }), 'too_large');
      expect(detail).toContain(`holds ${size} bytes, and at most 1000 are read`);
    });

    test('is not refused for a file of just the limit', async () => {
      const file = await builtFile();
      const { size } = await stat(file);
      expect((await read(file, { limits: { ...LIMITS, bytes: size } })).kind).toBe('read');
    });
  });

  describe('a reading that fails', () => {
    test('tells the cause of the call that failed', async () => {
      const file = await builtFile(ADD_FILLER);
      await afterFirstPiece(() => {
        throw Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' });
      });
      const detail = detailOf(await read(file), 'read_failed');
      expect(detail).toBe('the file could not be read: EIO: i/o error, read');
    });

    test('tells how much was read when the file ends before its size', async () => {
      const file = await builtFile();
      const { size } = await stat(file);
      const prototype = await handlePrototype();
      const original = prototype.read;
      vi.spyOn(prototype, 'read')
        .mockImplementationOnce(original)
        .mockResolvedValueOnce({ bytesRead: 0, buffer: Buffer.alloc(0) });
      const detail = detailOf(await read(file), 'read_failed');
      expect(detail).toContain(`ended after 16 bytes, where ${size} were expected`);
    });

    /** Makes one look at the open file, the first or the second, tell another size. */
    async function tellSize(size: number, look: 1 | 2): Promise<void> {
      const prototype = await handlePrototype();
      const original = prototype.stat as () => ReturnType<typeof stat>;
      const spy = vi.spyOn(prototype, 'stat');
      if (look === 2) {
        spy.mockImplementationOnce(original as typeof prototype.stat);
      }
      spy.mockImplementationOnce(async function (this: FileHandle) {
        const stats = await original.call(this);
        stats.size = size;
        return stats;
      } as typeof prototype.stat);
    }

    test('tells both sizes when the file has another size after it was read', async () => {
      const file = await builtFile();
      const { size } = await stat(file);
      await tellSize(size + 1, 2);
      const detail = detailOf(await read(file), 'read_failed');
      expect(detail).toContain(`held ${size} bytes before it was read and ${size + 1} after`);
    });

    test('tells the memory that was not given', async () => {
      const file = await builtFile();
      const size = Number.MAX_SAFE_INTEGER;
      await tellSize(size, 1);
      const detail = detailOf(
        await read(file, { limits: { ...LIMITS, bytes: size } }),
        'read_failed',
      );
      expect(detail).toContain(`did not give the ${size} bytes of memory`);
    });
  });

  describe('a reading that must end early', () => {
    const STOPPED = 'the reading was stopped before its end';
    const OUT_OF_TIME = 'the reading did not end within 300 seconds';

    test('is not begun when the stop came before it', async () => {
      const file = await builtFile();
      const looked = vi.spyOn(await handlePrototype(), 'stat');
      const detail = detailOf(
        await read(file, { signal: AbortSignal.abort() }),
        'read_not_finished',
      );
      expect(detail).toContain(STOPPED);
      expect(looked).not.toHaveBeenCalled();
    });

    test('is not begun when its limit is nothing', async () => {
      const file = await builtFile();
      const limits = { ...LIMITS, ms: 0 };
      const detail = detailOf(await read(file, { limits }), 'read_not_finished');
      expect(detail).toContain('did not end within 0 seconds');
    });

    const ENDS = [
      { name: 'the stop came', told: STOPPED, end: (stop: AbortController) => stop.abort() },
      {
        name: 'its limit ran out',
        told: OUT_OF_TIME,
        end: () => vi.advanceTimersByTime(HELD_READ_LIMIT_MS),
      },
    ];

    test.each(ENDS)('is given up when $name in the middle, and reads no more', async (row) => {
      const file = await builtFile(ADD_FILLER);
      const stop = new AbortController();
      vi.useFakeTimers({ toFake: ['performance'] });
      const reads = await afterFirstPiece(() => row.end(stop));
      const detail = detailOf(await read(file, { signal: stop.signal }), 'read_not_finished');
      expect(detail).toContain(row.told);
      expect(reads).toHaveBeenCalledTimes(2);
    });

    test.each(ENDS)('is not given when $name while the file was let go', async (row) => {
      const file = await builtFile();
      const stop = new AbortController();
      vi.useFakeTimers({ toFake: ['performance'] });
      staged.onClosed = () => row.end(stop);
      const held = await readHeld(file, stop.signal);
      expect(detailOf(held, 'read_not_finished')).toContain(row.told);
    });

    test('is whole just before its limit', async () => {
      const file = await builtFile();
      vi.useFakeTimers({ toFake: ['performance'] });
      await afterFirstPiece(() => vi.advanceTimersByTime(HELD_READ_LIMIT_MS - 1));
      expect((await read(file)).kind).toBe('read');
    });
  });
});
