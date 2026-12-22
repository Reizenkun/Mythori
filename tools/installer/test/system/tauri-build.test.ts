import { execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { isProcessAlive, KILL_DEADLINE_MS, killTree } from '@mythori/system/processes/index.ts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { listTree } from '../../src/system/stage-folder.ts';
import {
  builtScript,
  bundlerVersion,
  firstDifference,
  newSetupFile,
  profileTools,
  runBuild,
  treeOrNull,
} from '../../src/system/tauri-build.ts';
import { releaseFinding } from '../../src/tools/template.ts';
import type { TreeEntry } from '../../src/types/stage.ts';
import { writeFiles } from '../fake-sources.ts';

// A child that ends by itself: on a busy machine a start of Node takes tens of seconds.
const RUN_LIMIT_MS = 60_000;
const RUN_TEST_LIMIT_MS = RUN_LIMIT_MS + 30_000;
const SHORT_LIMIT_MS = 300;
const KILL_TEST_LIMIT_MS = SHORT_LIMIT_MS + KILL_DEADLINE_MS + 30_000;
const FAILED_END_TEST_LIMIT_MS = RUN_LIMIT_MS + KILL_DEADLINE_MS + 30_000;
// Past the limit of its test, so a child that is gone before it was killed.
const LEFT_CHILD_ENDS_MS = 300_000;
// A few small files written, listed and removed.
const FILES_LIMIT_MS = 60_000;
const NEVER_ENDING = ['-e', 'setInterval(() => {}, 1000)'];
const FAILING = ['-e', 'process.exit(7)'];

const SINCE_MS = Date.UTC(2026, 0, 1);
const APART_MS = 10_000;
const BEFORE = new Date(SINCE_MS - APART_MS);
const AFTER = new Date(SINCE_MS + APART_MS);

const repositoryRoot = fileURLToPath(new URL('../../../..', import.meta.url));
const buildModule = fileURLToPath(new URL('../../src/system/tauri-build.ts', import.meta.url));

// Trees are killed as they are; the tests see what was asked, and one gives a failure after it.
vi.mock('@mythori/system/processes/index.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('@mythori/system/processes/index.ts')>();
  return { ...original, killTree: vi.fn(original.killTree) };
});
// Programs start as they do; one test takes the started child from here to end it by a signal.
vi.mock('node:child_process', { spy: true });
// Files are read as they are; one test gives a text in place of a read.
vi.mock('node:fs/promises', { spy: true });

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'mythori-tauri-build-'));
}, FILES_LIMIT_MS);

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  // Back to what each of them does by itself, a failure made for one test and not met included.
  vi.resetAllMocks();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}, FILES_LIMIT_MS);

/** Writes a file below the temporary folder, as old as the time says; gives its full path. */
async function fileOf(path: string, time: Date, text = 'x'): Promise<string> {
  await writeFiles(root, { [path]: text });
  const full = join(root, path);
  await utimes(full, time, time);
  return full;
}

/** The reason a promise was rejected with. */
async function reasonOf(promise: Promise<unknown>): Promise<Error> {
  return await promise.then(
    () => {
      throw new Error('it resolved');
    },
    (error: Error) => error,
  );
}

describe('runBuild', { timeout: RUN_TEST_LIMIT_MS }, () => {
  test('ends with the program and leaves no timer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await runBuild(process.execPath, ['-e', ''], root, RUN_LIMIT_MS);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('runs the program in the folder', async () => {
    const script = "require('node:fs').writeFileSync('here.txt', 'here')";
    await runBuild(process.execPath, ['-e', script], root, RUN_LIMIT_MS);
    expect(await readFile(join(root, 'here.txt'), 'utf8')).toBe('here');
  });

  test("gives the program's output to standard error and none to standard output", async () => {
    const program = "console.log('to the output'); console.error('to the error')";
    const script = `
      import { runBuild } from ${JSON.stringify(pathToFileURL(buildModule).href)};
      await runBuild(process.execPath, ['-e', ${JSON.stringify(program)}], '.', ${RUN_LIMIT_MS});
    `;
    const args = ['--input-type=module', '-e', script];
    const { stdout, stderr } = await promisify(execFile)(process.execPath, args, {
      timeout: RUN_LIMIT_MS,
    });
    expect(stdout).toBe('');
    expect(stderr).toContain('to the output');
    expect(stderr).toContain('to the error');
  });

  test('says that a program could not start and leaves no timer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const program = join(root, 'no-such-program.exe');
    const running = runBuild(program, [], root, RUN_LIMIT_MS);
    await expect(running).rejects.toThrow(`could not start ${program}: not found`);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('runBuild after a failed end', { timeout: FAILED_END_TEST_LIMIT_MS }, () => {
  test('names the code of a program that failed', async () => {
    const running = runBuild(process.execPath, ['-e', 'process.exit(3)'], root, RUN_LIMIT_MS);
    await expect(running).rejects.toThrow('the installer build exited with code 3');
  });

  test('names the signal that ended the program', async () => {
    const running = runBuild(process.execPath, NEVER_ENDING, root, RUN_LIMIT_MS);
    const started = vi.mocked(spawn).mock.results.at(-1)?.value;
    started.kill('SIGKILL');
    await expect(running).rejects.toThrow('the installer build was ended by the signal SIGKILL');
  });

  test.skipIf(process.platform !== 'win32')('ends what the program left running', async () => {
    const startedAt = performance.now();
    // Detached: a child that is not is ended by Windows together with the program.
    const program = `
      const { spawn } = require('node:child_process');
      const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, ${LEFT_CHILD_ENDS_MS})'], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      require('node:fs').writeFileSync('child.txt', String(child.pid));
      process.exit(7);
    `;
    try {
      const running = runBuild(process.execPath, ['-e', program], root, RUN_LIMIT_MS);
      await expect(running).rejects.toThrow(/^the installer build exited with code 7$/);
      expect(killTree).toHaveBeenCalledTimes(1);
      expect(isProcessAlive(await leftChild())).toBe(false);
      expect(performance.now() - startedAt).toBeLessThan(LEFT_CHILD_ENDS_MS);
    } finally {
      const processId = await leftChild();
      if (isProcessAlive(processId)) {
        process.kill(processId);
      }
    }
  });

  test('says why what the program left could not all be ended', async () => {
    const left = new Error('one is left');
    vi.mocked(killTree).mockRejectedValueOnce(left);
    const failure = await reasonOf(runBuild(process.execPath, FAILING, root, RUN_LIMIT_MS));
    expect(failure.message).toBe(
      'the installer build exited with code 7, and its processes could not all be ended: one is left',
    );
    expect(failure.cause).toBe(left);
  });

  test('stops its limit before it ends anything', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const timersAtKill: number[] = [];
    vi.mocked(killTree).mockImplementationOnce(async () => {
      timersAtKill.push(vi.getTimerCount());
    });
    const running = runBuild(process.execPath, FAILING, root, RUN_LIMIT_MS);
    await expect(running).rejects.toThrow('exited with code 7');
    expect(timersAtKill).toEqual([0]);
  });

  test('ends nothing after a program that ended well', async () => {
    await runBuild(process.execPath, ['-e', ''], root, RUN_LIMIT_MS);
    expect(killTree).not.toHaveBeenCalled();
  });

  /** The id of the child the program started, as the program wrote it. */
  async function leftChild(): Promise<number> {
    return Number(await readFile(join(root, 'child.txt'), 'utf8'));
  }
});

describe('runBuild past its limit', { timeout: KILL_TEST_LIMIT_MS }, () => {
  test('ends the program past its limit and says so', async () => {
    const running = runBuild(process.execPath, NEVER_ENDING, root, SHORT_LIMIT_MS);
    const { message } = await reasonOf(running);
    expect(message).toMatch(
      /^the installer build \(process \d+\) did not end within 300 ms and its processes were ended$/,
    );
    const processId = Number(/process (\d+)/.exec(message)?.[1]);
    expect(vi.mocked(killTree).mock.calls.map(([{ processId: id }]) => id)).toEqual([processId]);
    expect(isProcessAlive(processId)).toBe(false);
  });

  test('says why the processes could not all be ended', async () => {
    const { killTree: realKill } = await vi.importActual<
      typeof import('@mythori/system/processes/index.ts')
    >('@mythori/system/processes/index.ts');
    const left = new Error('one is left');
    vi.mocked(killTree).mockImplementationOnce(async (tree) => {
      await realKill(tree);
      throw left;
    });
    const failure = await reasonOf(runBuild(process.execPath, NEVER_ENDING, root, SHORT_LIMIT_MS));
    expect(failure.message).toMatch(
      /^the installer build \(process \d+\) did not end within 300 ms, and could not all be ended: one is left$/,
    );
    expect(failure.cause).toBe(left);
  });
});

describe('newSetupFile', { timeout: FILES_LIMIT_MS }, () => {
  function expectCount(folder: string, count: number): Promise<void> {
    return expect(newSetupFile(folder, SINCE_MS)).rejects.toThrow(
      `${count} new setup files in ${folder}, and one was expected`,
    );
  }

  test('finds none where there is no folder, and none in an empty one', async () => {
    await expectCount(join(root, 'absent'), 0);
    await expectCount(root, 0);
  });

  test('gives the path of the one new file', async () => {
    const path = await fileOf('Mythori_1.0.0_x64-setup.exe', AFTER);
    expect(await newSetupFile(root, SINCE_MS)).toBe(path);
  });

  test('leaves out a file of an earlier build', async () => {
    await fileOf('Mythori_0.9.0_x64-setup.exe', BEFORE);
    const path = await fileOf('Mythori_1.0.0_x64-setup.exe', AFTER);
    expect(await newSetupFile(root, SINCE_MS)).toBe(path);
  });

  test('refuses two new files', async () => {
    await fileOf('Mythori_0.9.0_x64-setup.exe', AFTER);
    await fileOf('Mythori_1.0.0_x64-setup.exe', AFTER);
    await expectCount(root, 2);
  });

  test('counts neither a file of another ending nor a folder', async () => {
    await fileOf('Mythori_1.0.0_x64-setup.exe.sig', AFTER);
    await mkdir(join(root, 'x-setup.exe'));
    await utimes(join(root, 'x-setup.exe'), AFTER, AFTER);
    await expectCount(root, 0);
  });

  test('takes a folder that cannot be read for a failure, not for an empty one', async () => {
    const file = await fileOf('file', AFTER);
    const failure = await reasonOf(newSetupFile(file, SINCE_MS));
    expect(failure.message).toContain(`${file} could not be read`);
    expect(failure.cause).toMatchObject({ code: 'ENOTDIR' });
  });
});

describe('builtScript', { timeout: FILES_LIMIT_MS }, () => {
  test('gives the text of a new script', async () => {
    const path = await fileOf('installer.nsi', AFTER, 'the script');
    expect(await builtScript(path, SINCE_MS)).toBe('the script');
  });

  test('says where it looked for a script that is not there', async () => {
    const path = join(root, 'installer.nsi');
    await expect(builtScript(path, SINCE_MS)).rejects.toThrow(
      `the bundler's script is not at ${path}; another target folder set for cargo moves it`,
    );
  });

  test('refuses a script of an earlier build', async () => {
    const path = await fileOf('installer.nsi', BEFORE);
    await expect(builtScript(path, SINCE_MS)).rejects.toThrow(
      `the script at ${path} is older than this build`,
    );
  });

  test('takes a script that cannot be read for a failure, not for a missing one', async () => {
    const failure = await reasonOf(builtScript(root, 0));
    expect(failure.message).toContain(`${root} could not be read`);
    expect(failure.cause).toMatchObject({ code: 'EISDIR' });
  });
});

describe('treeOrNull', { timeout: FILES_LIMIT_MS }, () => {
  test('lists a folder', async () => {
    await writeFiles(root, { 'folder/a.txt': 'a', 'folder/inner/b.txt': 'bb' });
    const tree = await treeOrNull(join(root, 'folder'));
    expect(tree).toEqual(await listTree(join(root, 'folder')));
    expect(tree?.map(({ path }) => path)).toEqual(['a.txt', 'inner', 'inner/b.txt']);
  });

  test('gives null for a folder that is not there', async () => {
    expect(await treeOrNull(join(root, 'absent'))).toBeNull();
  });

  test('takes a file in its place for a failure, not for a missing folder', async () => {
    const file = await fileOf('file', AFTER);
    const failure = await reasonOf(treeOrNull(file));
    expect(failure.message).toContain(`${file} could not be read`);
    expect(failure.cause).toMatchObject({ code: 'ENOTDIR' });
  });
});

describe('profileTools', { timeout: FILES_LIMIT_MS }, () => {
  test("lists the bundler's folder in the user's profile", async () => {
    vi.stubEnv('LOCALAPPDATA', root);
    await writeFiles(root, { 'tauri/NSIS/makensis.exe': 'x', 'other/file.txt': 'x' });
    expect(await profileTools()).toEqual(await listTree(join(root, 'tauri')));
  });

  test('gives null for a profile without that folder', async () => {
    vi.stubEnv('LOCALAPPDATA', root);
    expect(await profileTools()).toBeNull();
  });

  test.each([undefined, ''])('refuses a profile that is not named: %j', async (value) => {
    vi.stubEnv('LOCALAPPDATA', value);
    await expect(profileTools()).rejects.toThrow(
      "LOCALAPPDATA is not set, so the user's profile cannot be checked",
    );
  });
});

describe('bundlerVersion', { timeout: FILES_LIMIT_MS }, () => {
  test("is the installed release, which is the template's", async () => {
    const lock = JSON.parse(await readFile(join(repositoryRoot, 'package-lock.json'), 'utf8'));
    const version = await bundlerVersion();
    expect(version).toBe(lock.packages['node_modules/@tauri-apps/cli'].version);
    expect(releaseFinding(version)).toBeNull();
  });

  test.each(['{ "version": 2 }', '{ "version'])('refuses a package that reads %j', async (text) => {
    vi.mocked(readFile).mockResolvedValueOnce(text);
    const failure = await reasonOf(bundlerVersion());
    expect(failure.message).toMatch(/^the installed bundler's release could not be read: ./);
    expect(failure.cause).toBeInstanceOf(Error);
  });
});

describe('firstDifference', { timeout: FILES_LIMIT_MS }, () => {
  let listing: TreeEntry[];

  beforeEach(async () => {
    await writeFiles(root, { 'a.txt': 'a', 'b/c.txt': 'cc', 'd.txt': 'ddd' });
    listing = await listTree(root);
  });

  /** The listing with the entry of one path changed. */
  function changed(path: string, change: (entry: TreeEntry) => Partial<TreeEntry>): TreeEntry[] {
    expect(listing.map((entry) => entry.path)).toContain(path);
    return listing.map((entry) => (entry.path === path ? { ...entry, ...change(entry) } : entry));
  }

  test('is null while nothing changes', async () => {
    expect(firstDifference(listing, await listTree(root))).toBeNull();
  });

  test('is a file that came, and a file that went', async () => {
    await writeFiles(root, { 'e.txt': 'e' });
    const later = await listTree(root);
    expect(firstDifference(listing, later)).toBe('e.txt');
    expect(firstDifference(later, listing)).toBe('e.txt');
  });

  test('is a path whose size, kind or time changed', () => {
    const resized = changed('b/c.txt', (entry) => ({ bytes: entry.bytes + 1 }));
    expect(firstDifference(listing, resized)).toBe('b/c.txt');
    const turned = changed('b/c.txt', (entry) => ({ isFolder: !entry.isFolder }));
    expect(firstDifference(listing, turned)).toBe('b/c.txt');
    const touched = changed('b/c.txt', (entry) => ({ mtimeNs: entry.mtimeNs + 1n }));
    expect(firstDifference(listing, touched)).toBe('b/c.txt');
  });

  test('is the earlier of two paths, whichever comes first in the listing', () => {
    const later = changed('d.txt', (entry) => ({ bytes: entry.bytes + 1 }));
    const both = later.map((entry) =>
      entry.path === 'a.txt' ? { ...entry, bytes: entry.bytes + 1 } : entry,
    );
    expect(firstDifference(listing.toReversed(), both.toReversed())).toBe('a.txt');
  });
});
