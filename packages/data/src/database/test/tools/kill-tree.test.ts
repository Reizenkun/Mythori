import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, test } from 'vitest';
import { descendantsIn, isProcessAlive, killTree } from '../../tools/kill-tree.ts';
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

/** Ends a child this test found alive a moment ago: it lives 20 s, so the id is still its own. */
function endSurvivor(processId: number): void {
  try {
    process.kill(processId, 'SIGKILL');
  } catch {
    // It ended by itself meanwhile.
  }
}

afterEach(removeTemporaryDataFolders);

const ROOT = 100;
const ROOT_STARTED_MS = 1_700_000_000_000;
const ROOT_GONE_MS = ROOT_STARTED_MS + 5_000;
// Far outside the root's life, whatever the slop the tool allows around it.
const LONG_BEFORE_MS = ROOT_STARTED_MS - 60_000;
const LONG_AFTER_MS = ROOT_GONE_MS + 60_000;

function treeOf(rows: ProcessRow[]): number[] {
  return descendantsIn(rows, ROOT, ROOT_STARTED_MS, ROOT_GONE_MS);
}

describe('descendantsIn', () => {
  test('takes a child and its own child', () => {
    const rows = [
      { id: 200, parent: ROOT, createdMs: ROOT_STARTED_MS + 10 },
      { id: 300, parent: 200, createdMs: ROOT_STARTED_MS + 20 },
    ];
    expect(treeOf(rows)).toEqual([200, 300]);
  });

  test('does not take a process with the root as parent created before the root started', () => {
    expect(treeOf([{ id: 200, parent: ROOT, createdMs: LONG_BEFORE_MS }])).toEqual([]);
  });

  test('does not take a process created after the root was seen gone', () => {
    expect(treeOf([{ id: 200, parent: ROOT, createdMs: LONG_AFTER_MS }])).toEqual([]);
  });

  test('ends its walk at a process that is its own parent or has none', () => {
    const rows = [
      { id: 400, parent: 400, createdMs: ROOT_STARTED_MS + 10 },
      { id: 500, parent: 0, createdMs: ROOT_STARTED_MS + 10 },
    ];
    expect(treeOf(rows)).toEqual([]);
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
        const startedAtMs = Date.now();
        const parent = spawn(process.execPath, [START_CHILDREN, file], {
          stdio: 'ignore',
          windowsHide: true,
        });
        parents.push(parent);
        await waitForChildren(file, parent);
        if (parent.pid === undefined) {
          throw new Error('the process that starts children did not start');
        }
        await killTree(parent.pid, startedAtMs);
        const ids = await recordedIds(file);
        children += ids.length;
        survivors.push(...ids.filter((id) => isProcessAlive(id)));
      }
    } finally {
      for (const parent of parents) {
        if (!hasEnded(parent)) {
          parent.kill('SIGKILL');
        }
      }
      for (const id of survivors) {
        endSurvivor(id);
      }
    }
    expect(survivors, `${survivors.length} of ${children} children survived`).toEqual([]);
  });

  test('takes a process that has already ended as killed', async () => {
    const startedAtMs = Date.now();
    const ended = spawn(process.execPath, ['-e', 'process.exit(0)'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    await once(ended, 'exit');
    const endedId = ended.pid;
    if (endedId === undefined) {
      throw new Error('the process did not start');
    }
    await expect(killTree(endedId, startedAtMs)).resolves.toBeUndefined();
  });
});
