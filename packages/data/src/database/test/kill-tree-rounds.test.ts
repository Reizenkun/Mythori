import type { ChildProcess } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { TreeRoot } from '../types/database.ts';
import {
  endRounds,
  hasEnded,
  recordedIds,
  startChildren,
  survivorsOf,
  waitForChildren,
} from './kill-tree-rounds.ts';
import {
  DATABASE_TEST_TIMEOUT_MS,
  removeTemporaryDataFolders,
  temporaryDataFolder,
} from './temporary-data-folder.ts';

// Six digits, put into a child's command line, so its survival is told by who started it.
const MARK_FROM = 100_000;
const MARK_TO = 1_000_000;

/** How many of the next readings of the process table fail. */
const tableRead = vi.hoisted(() => ({ readsToFail: 0 }));

// Lets a test make the next readings of the process table fail, as a PowerShell on a loaded
// machine would.
vi.mock('../tools/run-program.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../tools/run-program.ts')>();
  return {
    ...actual,
    runProgram: async (...args: Parameters<typeof actual.runProgram>): Promise<string> => {
      const [program] = args;
      const isTableRead = program.endsWith('powershell.exe');
      if (isTableRead && tableRead.readsToFail > 0) {
        tableRead.readsToFail -= 1;
        throw new Error('powershell.exe did not answer, on purpose');
      }
      return actual.runProgram(...args);
    },
  };
});

/** The root a test hands to killTree: its own child, held through Node's handle. */
function rootOf(child: ChildProcess, spawnedAtMs: number): TreeRoot {
  if (child.pid === undefined) {
    throw new Error('the process did not start');
  }
  let exitSeenAtMs = hasEnded(child) ? Date.now() : null;
  child.once('exit', () => {
    exitSeenAtMs = Date.now();
  });
  return {
    processId: child.pid,
    spawnedAtMs,
    isRunning: () => !hasEnded(child),
    exitSeenAtMs: () => exitSeenAtMs,
  };
}

afterEach(removeTemporaryDataFolders);

test('the fixture stops at the most children it is given and ends by itself', {
  timeout: DATABASE_TEST_TIMEOUT_MS,
}, async () => {
  const folder = await temporaryDataFolder();
  const file = join(folder, 'children');
  const mark = String(randomInt(MARK_FROM, MARK_TO));
  const started = startChildren(file, mark, { mostChildren: 5, lifeMs: 1_500 });
  try {
    await vi.waitFor(() => expect(hasEnded(started.child)).toBe(true), {
      timeout: 30_000,
      interval: 20,
    });
    expect(started.child.exitCode).toBe(0);
    expect(await recordedIds(file)).toHaveLength(5);
  } finally {
    await endRounds([started]);
  }
});

describe('endRounds, the cleanup of the rounds', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  test("the cleanup ends a round's root and what it started", async () => {
    const folder = await temporaryDataFolder();
    const file = join(folder, 'children');
    const mark = String(randomInt(MARK_FROM, MARK_TO));
    const started = startChildren(file, mark);
    await waitForChildren(file, started.child);
    const rootId = rootOf(started.child, started.startedAtMs).processId;
    await endRounds([started]);
    expect(hasEnded(started.child), 'the root has ended').toBe(true);
    const survivors = await survivorsOf({
      rootId,
      startedAtMs: started.startedAtMs,
      goneAtMs: started.goneAtMs ?? Date.now(),
      file,
      mark,
    });
    expect(survivors).toEqual([]);
  });

  test.runIf(process.platform !== 'win32')(
    'the cleanup says so when its time is up before the children are proven gone',
    async () => {
      const folder = await temporaryDataFolder();
      const file = join(folder, 'children');
      const started = startChildren(file, String(randomInt(MARK_FROM, MARK_TO)));
      try {
        await waitForChildren(file, started.child);
        await expect(endRounds([started], 0)).rejects.toThrow('not proven gone after 0 ms');
        expect(hasEnded(started.child), 'the root has ended').toBe(true);
      } finally {
        await endRounds([started]);
      }
    },
  );

  test.runIf(process.platform === 'win32')(
    'the cleanup goes on after a reading of the process table that failed',
    async () => {
      const folder = await temporaryDataFolder();
      const file = join(folder, 'children');
      const mark = String(randomInt(MARK_FROM, MARK_TO));
      const started = startChildren(file, mark);
      try {
        await waitForChildren(file, started.child);
        const rootId = rootOf(started.child, started.startedAtMs).processId;
        tableRead.readsToFail = 1;
        await endRounds([started]);
        expect(tableRead.readsToFail, 'the failing reading ran').toBe(0);
        const survivors = await survivorsOf({
          rootId,
          startedAtMs: started.startedAtMs,
          goneAtMs: started.goneAtMs ?? Date.now(),
          file,
          mark,
        });
        expect(survivors).toEqual([]);
      } finally {
        tableRead.readsToFail = 0;
        await endRounds([started]);
      }
    },
  );

  test.runIf(process.platform === 'win32')(
    'the cleanup says so when no reading succeeds in its time',
    async () => {
      const folder = await temporaryDataFolder();
      const file = join(folder, 'children');
      const started = startChildren(file, String(randomInt(MARK_FROM, MARK_TO)));
      try {
        await waitForChildren(file, started.child);
        tableRead.readsToFail = Number.POSITIVE_INFINITY;
        const cleanup = endRounds([started], 1_000);
        await expect(cleanup).rejects.toThrow('not proven gone after 1000 ms');
        await expect(cleanup).rejects.toHaveProperty(
          'cause.message',
          expect.stringContaining('the process table could not be read'),
        );
        expect(hasEnded(started.child), 'the root has ended').toBe(true);
      } finally {
        tableRead.readsToFail = 0;
        await endRounds([started]);
      }
    },
  );
});
