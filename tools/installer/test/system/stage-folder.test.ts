import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { emptyStageFolder, listTree, stageFolderRefusal } from '../../src/system/stage-folder.ts';
import { STAGE_MARK, STAGE_MARK_TEXT } from '../../src/tools/layout.ts';
import { writeFiles } from '../fake-sources.ts';

// How long a Node may take to start and print, and to end: on a busy machine a start takes tens
// of seconds.
const START_LIMIT_MS = 120_000;
const EXIT_LIMIT_MS = 30_000;
const REMOVAL_ALLOWANCE_MS = 30_000;
const HOLDER_TEST_LIMIT_MS = START_LIMIT_MS + EXIT_LIMIT_MS + REMOVAL_ALLOWANCE_MS;
const CLEANUP_LIMIT_MS = EXIT_LIMIT_MS + REMOVAL_ALLOWANCE_MS;
// A few small files written, listed and removed.
const FILES_LIMIT_MS = 60_000;

let root: string;
let stage: string;
let holder: ChildProcess | null = null;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'mythori-stage-folder-'));
  stage = join(root, 'stage');
}, FILES_LIMIT_MS);

afterEach(async () => {
  await endHolder();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}, CLEANUP_LIMIT_MS);

/**
 * Starts a process that works in the folder, and waits until it holds it. Measured: when the spawn
 * is reported the folder can still be removed, in 10 of 10 tries, and once the process has printed
 * it cannot, in 10 of 10.
 */
async function startHolder(folder: string): Promise<void> {
  const script = "process.stdout.write('x'); setInterval(() => {}, 1000)";
  const child = spawn(process.execPath, ['-e', script], {
    cwd: folder,
    stdio: ['ignore', 'pipe', 'inherit'],
    windowsHide: true,
  });
  holder = child;
  const signal = AbortSignal.timeout(START_LIMIT_MS);
  await once(child, 'spawn', { signal });
  await once(child.stdout, 'data', { signal });
}

/** Ends the process that holds a folder, and waits until it has. */
async function endHolder(): Promise<void> {
  if (holder === null) {
    return;
  }
  const child = holder;
  const isRunning = child.pid !== undefined && child.exitCode === null && child.signalCode === null;
  if (isRunning) {
    const exited = once(child, 'exit', { signal: AbortSignal.timeout(EXIT_LIMIT_MS) });
    child.kill();
    await exited;
  }
  holder = null;
}

/** The folder is refused for the reason, and neither look nor emptying changes anything in it. */
async function expectRefused(reason: string): Promise<void> {
  const before = await listTree(root);
  expect(await stageFolderRefusal(stage)).toContain(reason);
  await expect(emptyStageFolder(stage)).rejects.toThrow(reason);
  expect(await listTree(root)).toEqual(before);
}

async function expectOnlyMark(): Promise<void> {
  expect(await readdir(stage)).toEqual([STAGE_MARK]);
  expect(await readFile(join(stage, STAGE_MARK), 'utf8')).toBe(STAGE_MARK_TEXT);
}

describe('emptyStageFolder', { timeout: FILES_LIMIT_MS }, () => {
  test('makes a folder that is not there, with the folders above it', async () => {
    stage = join(root, 'above', 'stage');
    expect(await stageFolderRefusal(stage)).toBeNull();
    await emptyStageFolder(stage);
    await expectOnlyMark();
  });

  test('marks an empty folder', async () => {
    await mkdir(stage);
    expect(await stageFolderRefusal(stage)).toBeNull();
    await emptyStageFolder(stage);
    await expectOnlyMark();
  });

  test('leaves nothing of an earlier stage but the mark', async () => {
    await writeFiles(stage, {
      [STAGE_MARK]: STAGE_MARK_TEXT,
      'stage.json': '{}',
      'runtime/a.txt': 'a',
      'licenses/b.txt': 'b',
    });
    expect(await stageFolderRefusal(stage)).toBeNull();
    await emptyStageFolder(stage);
    await expectOnlyMark();
  });

  test('takes a mark that was cut off while it was written, and writes it whole', async () => {
    await writeFiles(stage, { [STAGE_MARK]: STAGE_MARK_TEXT.slice(0, 10), 'runtime/a.txt': 'a' });
    expect(await stageFolderRefusal(stage)).toBeNull();
    await emptyStageFolder(stage);
    await expectOnlyMark();
  });

  test('refuses a stage with a foreign file in it, and names the file', async () => {
    await writeFiles(stage, {
      [STAGE_MARK]: STAGE_MARK_TEXT,
      'runtime/a.txt': 'a',
      'letter.txt': 'of the user',
    });
    await expectRefused("holds what is not the stage's: letter.txt");
  });

  test('refuses a folder without the mark, though it holds a name of the stage', async () => {
    await writeFiles(stage, { 'runtime/a.txt': 'a' });
    await expectRefused('is not a stage');
  });

  test('refuses a mark with another text', async () => {
    await writeFiles(stage, { [STAGE_MARK]: 'A note of the user.\n', 'runtime/a.txt': 'a' });
    await expectRefused('is not a stage');
  });

  test('refuses a mark that is a folder', async () => {
    await mkdir(join(stage, STAGE_MARK), { recursive: true });
    await expectRefused('is not a stage');
  });

  test('refuses a file', async () => {
    await writeFile(stage, 'of the user');
    await expectRefused('is not a folder');
  });

  test('refuses a link to a folder, and leaves what the folder holds', async () => {
    const target = join(root, 'target');
    await writeFiles(target, { [STAGE_MARK]: STAGE_MARK_TEXT, 'runtime/a.txt': 'a' });
    await symlink(target, stage, 'junction');
    await expectRefused('is not a folder');
    expect(await readFile(join(target, 'runtime/a.txt'), 'utf8')).toBe('a');
  });

  // Elsewhere a folder is removed under the process that works in it.
  test.skipIf(process.platform !== 'win32')(
    'names what it could not remove, and no longer looks like a whole stage',
    async () => {
      const held = join(stage, 'runtime', 'held');
      await writeFiles(stage, { [STAGE_MARK]: STAGE_MARK_TEXT, 'stage.json': '{}' });
      await mkdir(held, { recursive: true });
      await startHolder(held);

      await expect(emptyStageFolder(stage)).rejects.toThrow(join(stage, 'runtime'));
      expect((await readdir(stage)).sort()).toEqual([STAGE_MARK, 'runtime']);

      await endHolder();
      await emptyStageFolder(stage);
      await expectOnlyMark();
    },
    HOLDER_TEST_LIMIT_MS,
  );
});

test(
  'listTree gives every file and folder below, sorted, with sizes and times',
  async () => {
    await writeFiles(root, { 'b/inner/c.txt': 'three', 'a.txt': '1', 'b.txt': '' });
    await mkdir(join(root, 'empty'));
    const tree = await listTree(root);
    expect(tree.map(({ path, isFolder, bytes }) => ({ path, isFolder, bytes }))).toEqual([
      { path: 'a.txt', isFolder: false, bytes: 1 },
      { path: 'b', isFolder: true, bytes: 0 },
      { path: 'b.txt', isFolder: false, bytes: 0 },
      { path: 'b/inner', isFolder: true, bytes: 0 },
      { path: 'b/inner/c.txt', isFolder: false, bytes: 5 },
      { path: 'empty', isFolder: true, bytes: 0 },
    ]);
    for (const { mtimeNs } of tree) {
      expect(mtimeNs).toBeGreaterThan(0n);
    }
  },
  FILES_LIMIT_MS,
);

test(
  'listTree gives a link to a folder and nothing behind it',
  async () => {
    await writeFiles(root, { 'target/a.txt': '1', 'listed/b.txt': '2' });
    await symlink(join(root, 'target'), join(root, 'listed', 'link'), 'junction');
    const tree = await listTree(join(root, 'listed'));
    expect(tree.map(({ path, isFolder }) => ({ path, isFolder }))).toEqual([
      { path: 'b.txt', isFolder: false },
      { path: 'link', isFolder: false },
    ]);
  },
  FILES_LIMIT_MS,
);
