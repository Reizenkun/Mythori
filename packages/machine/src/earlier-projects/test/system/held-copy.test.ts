import { type FileHandle, mkdir, open, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { removeTemporaryFolders, temporaryFolder } from '../../../test-temporary-folder/index.ts';
import { COPY_LIMIT_MS, copyHeld } from '../../system/held-copy.ts';
import { listProjects } from '../../system/read-rows.ts';
import type { HeldCopy, HeldCopyRefusal } from '../../types/earlier.ts';
import {
  buildEarlierFile,
  changeFile,
  hideServicesBehindScenes,
  SERVICE_MARKER,
  SERVICES_TABLE,
} from '../earlier-file.ts';

const IS_WINDOWS = process.platform === 'win32';

// The number the code opens the file with, written again: a test that took it from there would
// agree with any other number.
const SHARED_WITH_NOBODY = 0x10000000;
const NO_STOP = new AbortController().signal;
// More than two of the pieces the file is copied by, so the copy takes several writes.
const LARGE_FILLER_BYTES = 2_500_000;
// A removal tries again for longer than vitest's own limit of a test.
const REMOVE_TEST_LIMIT_MS = 30_000;

// What the disk or the time does only by chance, put beside the real calls.
const staged = vi.hoisted(() => ({
  /** A look at a file whose name ends so fails. */
  unseenEnding: null as string | null,
  isRemovalFailing: false,
  /** A link and the file it leads to: Windows lets few accounts make a real one. */
  link: null as { from: string; to: string } | null,
  /** Runs when the copy, with every byte in it, has been closed. */
  onCopyClosed: null as (() => void) | null,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const refuse = () => Object.assign(new Error('refused on purpose'), { code: 'EPERM' });
  const lookAt = async (...args: Parameters<typeof actual.stat>) => {
    const ending = staged.unseenEnding;
    if (ending !== null && String(args[0]).endsWith(ending)) {
      throw refuse();
    }
    return actual.stat(...args);
  };
  const remove = async (...args: Parameters<typeof actual.rm>) => {
    if (staged.isRemovalFailing) {
      throw refuse();
    }
    return actual.rm(...args);
  };
  const openFile = async (...args: Parameters<typeof actual.open>) => {
    const handle = await actual.open(...args);
    const onClosed = staged.onCopyClosed;
    if (args[1] === 'wx' && onClosed !== null) {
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
  return {
    ...actual,
    open: openFile,
    realpath: follow,
    stat: lookAt as typeof actual.stat,
    rm: remove,
  };
});

afterEach(async () => {
  staged.unseenEnding = null;
  staged.isRemovalFailing = false;
  staged.link = null;
  staged.onCopyClosed = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await removeTemporaryFolders();
});

interface Setup {
  /** The folder of the test, which holds the two below. */
  root: string;
  /** The file to copy, alone in its folder. */
  file: string;
  /** The system's temporary folder as the code sees it: the test's own, and empty. */
  temporary: string;
}

async function setUp(): Promise<Setup> {
  const root = await temporaryFolder();
  const temporary = join(root, 'temporary');
  await mkdir(temporary);
  for (const name of ['TEMP', 'TMP', 'TMPDIR']) {
    vi.stubEnv(name, temporary);
  }
  const folder = join(root, 'source');
  await mkdir(folder);
  const file = join(folder, 'app.db');
  buildEarlierFile(file);
  return { root, file, temporary };
}

/** Everything about the folder of a file that a write to it or beside it would change. */
async function stateOfFolder(file: string): Promise<unknown[]> {
  const folder = dirname(file);
  const names = await readdir(folder);
  const states: unknown[] = [];
  for (const name of ['.', ...names]) {
    const place = join(folder, name);
    const stats = await stat(place, { bigint: true });
    const bytes = stats.isFile() ? (await readFile(place)).toString('base64') : null;
    states.push({
      name,
      size: stats.size,
      written: stats.mtimeNs,
      changed: stats.ctimeNs,
      made: stats.birthtimeNs,
      bytes,
    });
  }
  return states;
}

async function expectRefused(copy: HeldCopy, reason: HeldCopyRefusal): Promise<string> {
  if (copy.kind === 'copied') {
    await copy.remove();
    throw new Error(`the file was copied, and ${reason} was expected`);
  }
  expect(copy.reason).toBe(reason);
  expect(copy.detail).not.toContain(SERVICE_MARKER);
  return copy.detail;
}

function expectCopied(copy: HeldCopy): Extract<HeldCopy, { kind: 'copied' }> {
  if (copy.kind === 'refused') {
    throw new Error(`the file was not copied: ${copy.reason}: ${copy.detail}`);
  }
  return copy;
}

/** Opens as the code does: it fails while any handle to the file is left. */
async function expectFree(file: string): Promise<void> {
  const handle = await open(file, SHARED_WITH_NOBODY);
  await handle.close();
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

/** Runs `act` in the middle of the copy: before its first write. */
async function beforeFirstWrite(act: () => unknown) {
  const prototype = await handlePrototype();
  const write = prototype.appendFile;
  const spy = vi.spyOn(prototype, 'appendFile');
  spy.mockImplementationOnce(async function (this: FileHandle, ...args) {
    await act();
    return write.apply(this, args);
  });
  return spy;
}

// Runs everywhere: on Windows the name of the system is changed for the time of the call.
test('refuses on a system that cannot hold a file closed to others, and makes nothing', async () => {
  const { file, temporary } = await setUp();
  const before = await stateOfFolder(file);
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  if (platform === undefined) {
    throw new Error('the process tells no platform');
  }
  let copy: HeldCopy;
  try {
    Object.defineProperty(process, 'platform', { ...platform, value: 'linux' });
    copy = await copyHeld(file, NO_STOP);
  } finally {
    Object.defineProperty(process, 'platform', platform);
  }
  const detail = await expectRefused(copy, 'cannot_know');
  expect(detail).toContain('no way to hold the file closed to others');
  expect(await readdir(temporary)).toEqual([]);
  expect(await stateOfFolder(file)).toEqual(before);
});

describe.runIf(IS_WINDOWS)('copyHeld', () => {
  test('copies the file byte for byte, lets it go, and removes the copy with its folder', async () => {
    const { file, temporary } = await setUp();
    changeFile(
      file,
      `create table filler (bytes blob); insert into filler values (randomblob(${LARGE_FILLER_BYTES}))`,
    );
    const before = await stateOfFolder(file);
    const copy = expectCopied(await copyHeld(file, NO_STOP));
    const folders = await readdir(temporary);
    expect(folders).toEqual([basename(dirname(copy.path))]);
    expect(await readdir(dirname(copy.path))).toEqual([basename(copy.path)]);
    expect((await readFile(copy.path)).equals(await readFile(file))).toBe(true);
    expect(listProjects(copy.path)).toHaveLength(2);
    await expectFree(file);
    await copy.remove();
    expect(await readdir(temporary)).toEqual([]);
    expect(await stateOfFolder(file)).toEqual(before);
    await copy.remove();
  });

  test('lets no other open of the file succeed while it copies', async () => {
    const { file } = await setUp();
    const opens: unknown[] = [];
    await beforeFirstWrite(async () => {
      opens.push(await codeOfOpen(file));
    });
    const copy = expectCopied(await copyHeld(file, NO_STOP));
    await copy.remove();
    expect(opens).toEqual(['EBUSY']);
    expect(await codeOfOpen(file)).toBe('opened');
  });

  describe('a file another program has open', () => {
    const HOLDS = [
      { name: 'for reading, shared with all', flags: 'r' },
      { name: 'shared with nobody', flags: SHARED_WITH_NOBODY },
    ];

    test.each(HOLDS)('$name, is refused', async ({ flags }) => {
      const { file, temporary } = await setUp();
      const handle = await open(file, flags);
      try {
        const detail = await expectRefused(await copyHeld(file, NO_STOP), 'held_open');
        expect(detail).toContain('close it and start again');
      } finally {
        await handle.close();
      }
      expect(await readdir(temporary)).toEqual([]);
    });

    test('as a database, and does nothing with, is refused', async () => {
      const { file, temporary } = await setUp();
      const database = new DatabaseSync(file);
      try {
        database.prepare('select count(*) from app_lines').get();
        await expectRefused(await copyHeld(file, NO_STOP), 'held_open');
      } finally {
        database.close();
      }
      expect(await readdir(temporary)).toEqual([]);
    });
  });

  describe('a file whose last write may not be in it', () => {
    const JOURNALS: { name: string; ending: string; text: string; reason: HeldCopyRefusal }[] = [
      { name: 'a rollback journal', ending: '-journal', text: 'x', reason: 'needs_recovery' },
      { name: 'an empty rollback journal', ending: '-journal', text: '', reason: 'needs_recovery' },
      { name: 'a write-ahead journal', ending: '-wal', text: 'x', reason: 'journal_not_empty' },
    ];

    test.each(JOURNALS)('is refused for $name beside it, and left as it is', async (row) => {
      const { file, temporary } = await setUp();
      await writeFile(`${file}${row.ending}`, row.text);
      const before = await stateOfFolder(file);
      const detail = await expectRefused(await copyHeld(file, NO_STOP), row.reason);
      expect(detail).toContain(`app.db${row.ending}`);
      expect(await stateOfFolder(file)).toEqual(before);
      expect(await readdir(temporary)).toEqual([]);
    });

    test('is copied when its write-ahead journal is empty', async () => {
      const { file } = await setUp();
      await writeFile(`${file}-wal`, '');
      const before = await stateOfFolder(file);
      const copy = expectCopied(await copyHeld(file, NO_STOP));
      await copy.remove();
      expect(await stateOfFolder(file)).toEqual(before);
    });

    test('is refused by the journal beside it when it is named through a link', async () => {
      const { root, file, temporary } = await setUp();
      await writeFile(`${file}-wal`, 'x');
      staged.link = { from: join(root, 'link.db'), to: file };
      const copy = await copyHeld(staged.link.from, NO_STOP);
      const detail = await expectRefused(copy, 'journal_not_empty');
      expect(detail).toContain('app.db-wal');
      expect(await readdir(temporary)).toEqual([]);
    });

    test('is refused when what lies beside it cannot be looked at', async () => {
      const { file, temporary } = await setUp();
      staged.unseenEnding = '-wal';
      const detail = await expectRefused(await copyHeld(file, NO_STOP), 'cannot_know');
      expect(detail).toContain('app.db-wal could not be looked at: refused on purpose');
      expect(await readdir(temporary)).toEqual([]);
    });
  });

  describe('a path that names no such file', () => {
    test('is refused when nothing stands there', async () => {
      const { file, temporary } = await setUp();
      const missing = `${file}.gone`;
      const detail = await expectRefused(await copyHeld(missing, NO_STOP), 'no_file');
      expect(detail).toContain(missing);
      expect(await readdir(temporary)).toEqual([]);
    });

    test('is refused when a folder stands there', async () => {
      const { file } = await setUp();
      await expectRefused(await copyHeld(dirname(file), NO_STOP), 'no_file');
    });

    test('is refused for a file that is no database', async () => {
      const { file, temporary } = await setUp();
      await writeFile(file, 'a text of some length that no database begins with');
      const detail = await expectRefused(await copyHeld(file, NO_STOP), 'not_this_format');
      expect(detail).toContain('it is not a SQLite database');
      expect(await readdir(temporary)).toEqual([]);
    });

    test('is refused for a database without the tables, which the answer names', async () => {
      const { file, temporary } = await setUp();
      changeFile(file, 'drop table app_translation_memory');
      const detail = await expectRefused(await copyHeld(file, NO_STOP), 'not_this_format');
      expect(detail).toContain('no such table: app_translation_memory');
      expect(await readdir(temporary)).toEqual([]);
    });

    test('is refused for a database whose tables lead to the model services', async () => {
      const { file, temporary } = await setUp();
      hideServicesBehindScenes(file);
      const detail = await expectRefused(await copyHeld(file, NO_STOP), 'not_this_format');
      expect(detail).toContain(`access to ${SERVICES_TABLE}.`);
      expect(await readdir(temporary)).toEqual([]);
    });
  });

  describe('a copy that fails', () => {
    test('on a write leaves nothing, and its cause is told', async () => {
      const { file, temporary } = await setUp();
      await beforeFirstWrite(() => {
        throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
      });
      const detail = await expectRefused(await copyHeld(file, NO_STOP), 'copy_failed');
      expect(detail).toContain('ENOSPC: no space left on device');
      expect(detail).toContain(temporary);
      expect(await readdir(temporary)).toEqual([]);
      await expectFree(file);
    });

    test('by ending before the size of the file leaves nothing', async () => {
      const { file, temporary } = await setUp();
      const { size } = await stat(file);
      const prototype = await handlePrototype();
      const read = prototype.read;
      // The first read looks at the head of the file; the second is the first of the copy.
      vi.spyOn(prototype, 'read')
        .mockImplementationOnce(read)
        .mockResolvedValueOnce({ bytesRead: 0, buffer: Buffer.alloc(0) });
      const detail = await expectRefused(await copyHeld(file, NO_STOP), 'copy_failed');
      expect(detail).toContain(`0 bytes were read of a file of ${size}`);
      expect(await readdir(temporary)).toEqual([]);
    });

    test('for want of a temporary folder tells it', async () => {
      const { file, temporary } = await setUp();
      const missing = join(temporary, 'gone');
      for (const name of ['TEMP', 'TMP', 'TMPDIR']) {
        vi.stubEnv(name, missing);
      }
      const detail = await expectRefused(await copyHeld(file, NO_STOP), 'copy_failed');
      expect(detail).toContain(missing);
      await expectFree(file);
    });

    test('and cannot be removed names the folder that is left', async () => {
      const { file, temporary } = await setUp();
      await beforeFirstWrite(() => {
        staged.isRemovalFailing = true;
        throw new Error('the disk failed on purpose');
      });
      const detail = await expectRefused(await copyHeld(file, NO_STOP), 'copy_failed');
      const [left] = await readdir(temporary);
      expect(left).toBeDefined();
      expect(detail).toContain('the disk failed on purpose; and the folder');
      expect(detail).toContain(`${join(temporary, String(left))}, which holds a copy of the file`);
    });
  });

  describe('a copy that must end early', () => {
    const STOPPED = 'the copy was stopped before its end';
    const OUT_OF_TIME = 'the copy did not end within 5 minutes';

    test('is not begun when the stop came before it', async () => {
      const { file, temporary } = await setUp();
      const opened = vi.spyOn(await handlePrototype(), 'stat');
      const detail = await expectRefused(
        await copyHeld(file, AbortSignal.abort()),
        'copy_not_finished',
      );
      expect(detail).toContain(STOPPED);
      expect(opened).not.toHaveBeenCalled();
      expect(await readdir(temporary)).toEqual([]);
    });

    test('ends at a stop during it, writes no more and leaves nothing', async () => {
      const { file, temporary } = await setUp();
      changeFile(
        file,
        `create table filler (bytes blob); insert into filler values (randomblob(${LARGE_FILLER_BYTES}))`,
      );
      const stop = new AbortController();
      const written = await beforeFirstWrite(() => stop.abort());
      const detail = await expectRefused(await copyHeld(file, stop.signal), 'copy_not_finished');
      expect(detail).toContain(STOPPED);
      expect(written).toHaveBeenCalledOnce();
      expect(await readdir(temporary)).toEqual([]);
      await expectFree(file);
    });

    test('ends when its limit runs out during it, and leaves nothing', async () => {
      const { file, temporary } = await setUp();
      vi.useFakeTimers({ toFake: ['performance'] });
      await beforeFirstWrite(() => vi.advanceTimersByTime(COPY_LIMIT_MS));
      const detail = await expectRefused(await copyHeld(file, NO_STOP), 'copy_not_finished');
      expect(detail).toContain(OUT_OF_TIME);
      expect(await readdir(temporary)).toEqual([]);
      await expectFree(file);
    });

    test('is whole just before its limit', async () => {
      const { file } = await setUp();
      vi.useFakeTimers({ toFake: ['performance'] });
      await beforeFirstWrite(() => vi.advanceTimersByTime(COPY_LIMIT_MS - 1));
      const copy = expectCopied(await copyHeld(file, NO_STOP));
      await copy.remove();
    });

    test('is not given when the stop came after its last write', async () => {
      const { file, temporary } = await setUp();
      const stop = new AbortController();
      staged.onCopyClosed = () => stop.abort();
      const detail = await expectRefused(await copyHeld(file, stop.signal), 'copy_not_finished');
      expect(detail).toContain(STOPPED);
      expect(await readdir(temporary)).toEqual([]);
    });

    test('is not given when its limit ran out after its last write', async () => {
      const { file, temporary } = await setUp();
      vi.useFakeTimers({ toFake: ['performance'] });
      staged.onCopyClosed = () => vi.advanceTimersByTime(COPY_LIMIT_MS);
      const detail = await expectRefused(await copyHeld(file, NO_STOP), 'copy_not_finished');
      expect(detail).toContain(OUT_OF_TIME);
      expect(await readdir(temporary)).toEqual([]);
    });
  });

  describe('the removal of the copy', { timeout: REMOVE_TEST_LIMIT_MS }, () => {
    test('waits for a program that holds the copy for a moment', async () => {
      const { file, temporary } = await setUp();
      const copy = expectCopied(await copyHeld(file, NO_STOP));
      const holder = await open(copy.path, SHARED_WITH_NOBODY);
      const removed = copy.remove();
      // The removal's own tries last several seconds, so the end of this hold lies within them.
      await new Promise((resolve) => setTimeout(resolve, 50));
      await holder.close();
      await removed;
      expect(await readdir(temporary)).toEqual([]);
    });

    test('is told when it fails, with the folder that is left', async () => {
      const { file } = await setUp();
      const copy = expectCopied(await copyHeld(file, NO_STOP));
      staged.isRemovalFailing = true;
      await expect(copy.remove()).rejects.toThrow(
        `the folder ${dirname(copy.path)}, which holds a copy of the file, could not be removed`,
      );
      staged.isRemovalFailing = false;
      await copy.remove();
    });
  });
});
