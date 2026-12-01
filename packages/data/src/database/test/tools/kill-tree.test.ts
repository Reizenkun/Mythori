import { type ChildProcess, spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, test } from 'vitest';
import { descendantsIn, killTree, readProcessTable } from '../../tools/kill-tree.ts';
import type { ProcessRow } from '../../types/database.ts';
import {
  DATABASE_TEST_TIMEOUT_MS,
  removeTemporaryDataFolders,
  temporaryDataFolder,
} from '../temporary-data-folder.ts';

const START_CHILDREN = fileURLToPath(new URL('../fixtures/start-children.ts', import.meta.url));
const ROUNDS = 5;
const CHILDREN_BEFORE_KILL = 20;
const IDS_POLL_MS = 10;
// Six digits, put into a child's command line, so its survival is told by who started it.
const MARK_FROM = 100_000;
const MARK_TO = 1_000_000;
// Above any process id either system hands out.
const NO_SUCH_PROCESS = 2_147_483_644;

async function recordedIds(file: string): Promise<number[]> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    const isMissing = (error as NodeJS.ErrnoException).code === 'ENOENT';
    if (isMissing) {
      return [];
    }
    throw error;
  }
  const ids: number[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed !== '') {
      ids.push(Number(trimmed));
    }
  }
  return ids;
}

function hasEnded(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

async function waitForChildren(file: string, parent: ChildProcess): Promise<void> {
  for (;;) {
    if (hasEnded(parent)) {
      throw new Error(
        `the process that starts children ended before it started ${CHILDREN_BEFORE_KILL}`,
      );
    }
    const ids = await recordedIds(file);
    if (ids.length >= CHILDREN_BEFORE_KILL) {
      return;
    }
    await delay(IDS_POLL_MS);
  }
}

/** The children of a round's root still in the table: started by it, at or after the round's start. */
async function survivorsOnWindows(rootId: number, startedAtMs: number): Promise<number[]> {
  const rows = await readProcessTable();
  const survivors: number[] = [];
  for (const row of rows) {
    if (row.parent === rootId && row.createdMs >= startedAtMs) {
      survivors.push(row.id);
    }
  }
  return survivors;
}

/** The recorded children still running with the round's mark in their command line. */
async function survivorsElsewhere(ids: readonly number[], mark: string): Promise<number[]> {
  const survivors: number[] = [];
  for (const id of ids) {
    let commandLine: string;
    try {
      commandLine = await readFile(`/proc/${id}/cmdline`, 'utf8');
    } catch (error) {
      const isGone = (error as NodeJS.ErrnoException).code === 'ENOENT';
      if (isGone) {
        continue;
      }
      throw error;
    }
    if (commandLine.includes(mark)) {
      survivors.push(id);
    }
  }
  return survivors;
}

async function survivorsOf(round: KillRound): Promise<number[]> {
  if (process.platform === 'win32') {
    return survivorsOnWindows(round.rootId, round.startedAtMs);
  }
  return survivorsElsewhere(await recordedIds(round.file), round.mark);
}

interface KillRound {
  rootId: number;
  startedAtMs: number;
  file: string;
  mark: string;
}

afterEach(removeTemporaryDataFolders);

const ROOT = 100;
const CHILD = 200;
const GRANDCHILD = 300;
const MINUTE_MS = 60_000;
const ROOT_CREATED_MS = 1_700_000_000_000;
const ROOT_GONE_MS = ROOT_CREATED_MS + 60 * MINUTE_MS;

function child(createdAfterRootMs: number): ProcessRow {
  return { id: CHILD, parent: ROOT, createdMs: ROOT_CREATED_MS + createdAfterRootMs };
}

function grandchild(createdAfterRootMs: number): ProcessRow {
  return { id: GRANDCHILD, parent: CHILD, createdMs: ROOT_CREATED_MS + createdAfterRootMs };
}

const AFTER_GONE_MS = ROOT_GONE_MS - ROOT_CREATED_MS;

describe('descendantsIn', () => {
  test.each<[string, ProcessRow[], number[]]>([
    ['a child and its own child', [child(10), grandchild(20)], [CHILD, GRANDCHILD]],
    ['a child created a minute before the root', [child(-MINUTE_MS)], []],
    ['a child created 1.5 s before the root', [child(-1_500)], []],
    ['a child created 1 ms before the root', [child(-1)], []],
    ["a child created in the root's own millisecond", [child(0)], [CHILD]],
    ['a child created 100 ms after the root was seen gone', [child(AFTER_GONE_MS + 100)], [CHILD]],
    [
      'a child created a minute after the root was seen gone',
      [child(AFTER_GONE_MS + MINUTE_MS)],
      [],
    ],
    [
      'a child 30 min in, and a row naming it as parent created 10 min in',
      [child(30 * MINUTE_MS), grandchild(10 * MINUTE_MS)],
      [CHILD],
    ],
    [
      'a grandchild created after the root was gone, its parent still in the table',
      [child(10), grandchild(AFTER_GONE_MS + MINUTE_MS)],
      [CHILD, GRANDCHILD],
    ],
    ["the grandchild's row before the child's", [grandchild(20), child(10)], [CHILD, GRANDCHILD]],
    [
      'a process that is its own parent, and one with none',
      [
        { id: 400, parent: 400, createdMs: ROOT_CREATED_MS + 10 },
        { id: 500, parent: 0, createdMs: ROOT_CREATED_MS + 10 },
      ],
      [],
    ],
    [
      'two processes that name each other as parent',
      [
        { id: 600, parent: 700, createdMs: ROOT_CREATED_MS + 10 },
        { id: 700, parent: 600, createdMs: ROOT_CREATED_MS + 10 },
      ],
      [],
    ],
    ["a row with the root's own id", [{ id: ROOT, parent: ROOT, createdMs: ROOT_CREATED_MS }], []],
  ])('%s', (_name, rows, expected) => {
    expect(descendantsIn(rows, ROOT, ROOT_CREATED_MS, ROOT_GONE_MS)).toEqual(expected);
  });
});

describe('killTree', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  test('ends every child of a process that starts children while it is killed', async () => {
    const folder = await temporaryDataFolder();
    const parents: ChildProcess[] = [];
    const survivors: number[] = [];
    let children = 0;
    try {
      for (let round = 0; round < ROUNDS; round++) {
        const file = join(folder, `children-${round}`);
        const mark = String(randomInt(MARK_FROM, MARK_TO));
        const startedAtMs = Date.now();
        const parent = spawn(process.execPath, [START_CHILDREN, file, mark], {
          stdio: 'ignore',
          windowsHide: true,
        });
        parents.push(parent);
        await waitForChildren(file, parent);
        if (parent.pid === undefined) {
          throw new Error('the process that starts children did not start');
        }
        await killTree(parent.pid, startedAtMs);
        children += (await recordedIds(file)).length;
        survivors.push(...(await survivorsOf({ rootId: parent.pid, startedAtMs, file, mark })));
      }
    } finally {
      // A root still alive is ended through Node's own handle; its children end by themselves
      // after 20 s, and nothing is killed by an id that may be another process's by now.
      for (const parent of parents) {
        if (!hasEnded(parent)) {
          parent.kill('SIGKILL');
        }
      }
    }
    expect(survivors, `${survivors.length} of ${children} children survived`).toEqual([]);
  });

  test('takes an id that names no process as killed', async () => {
    await expect(killTree(NO_SUCH_PROCESS, Date.now())).resolves.toBeUndefined();
  });
});
