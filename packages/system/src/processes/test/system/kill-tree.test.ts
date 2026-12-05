import { type ChildProcess, spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { descendantsIn, KILL_DEADLINE_MS, killTree } from '../../system/kill-tree.ts';
import { isProcessAlive } from '../../system/process-alive.ts';
import type { ProcessRow, TreeRoot } from '../../types/kill-tree.ts';
import type { StartedRoot } from '../../types/kill-tree-rounds.ts';
import {
  CLEANUP_LIMIT_MS,
  endRounds,
  hasEnded,
  recordedIds,
  startChildren,
  survivorsIn,
  survivorsOf,
  waitForChildren,
  withCleanup,
} from '../kill-tree-rounds.ts';
import {
  PROCESS_TEST_TIMEOUT_MS,
  removeTemporaryFolders,
  temporaryFolder,
} from '../temporary-folder.ts';

const ROUNDS = 5;
// Each round's kill and its reading of what survived may each take the kill's deadline, then the
// cleanup its own limit, and one deadline more for the rest: 400 s.
const FIVE_ROUNDS_TIMEOUT_MS = ROUNDS * 2 * KILL_DEADLINE_MS + CLEANUP_LIMIT_MS + KILL_DEADLINE_MS;
// Fourteen digits, put into a child's command line, so its survival is told by who started it:
// no other process is likely to carry the same number in its own.
const MARK_FROM = 10 ** 13;
const MARK_TO = 10 ** 14;
// Above any process id either system hands out.
const NO_SUCH_PROCESS = 2_147_483_644;
// A process that only waits, about 20 s, then ends by itself.
const SLEEP_SCRIPT = 'setTimeout(() => {}, 20000)';
// How long a killed root may take until Node has seen its exit, looked at every 10 ms.
const ROOT_END_LIMIT_MS = 5_000;
const ROOT_END_POLL_MS = 10;

/** One taskkill the kill ran: the limit it was given, and when it was called. */
interface TaskkillRun {
  limitMs: number | undefined;
  calledAtMs: number;
}

/**
 * How the next readings of the process table go: how many fail, how much slower the next one is,
 * and how much slower every one is while it is set.
 */
const tableRead = vi.hoisted(() => ({ readsToFail: 0, slowerNextMs: 0, slowerEveryMs: 0 }));
/** Every taskkill the kill ran, how many of the next ones fail, and whether each never ends. */
const taskkill = vi.hoisted(() => ({
  runs: [] as TaskkillRun[],
  isNeverEnding: false,
  failsLeft: 0,
}));
/** Whether each reading of the process table and each taskkill was asked to run urgent. */
const urgency = vi.hoisted(() => ({ asked: [] as (boolean | undefined)[] }));
// The time between the kill's own reading of the clock and the test's, either side of a call.
const TIME_LEFT_SLACK_MS = 50;
// Longer than the 3 s a reading of the table was once allowed; measured, a cold PowerShell under
// the load of many test files took more than that.
const SLOW_READ_MS = 3_500;

// Lets a test make the next readings of the process table fail, or one of them slow, as a
// PowerShell on a loaded machine would, see the limit each taskkill was given and whether it and
// each reading were urgent, and make a taskkill fail or never end.
vi.mock('../../system/run-program.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../system/run-program.ts')>();
  const NEVER_ENDING_SCRIPT = 'setInterval(() => {}, 1000)';
  return {
    ...actual,
    runProgram: async (...args: Parameters<typeof actual.runProgram>): Promise<string> => {
      const [program, programArgs, timeoutMs, isUrgent] = args;
      const isTableRead = program.endsWith('powershell.exe');
      if (isTableRead || program.endsWith('taskkill.exe')) {
        urgency.asked.push(isUrgent);
      }
      if (isTableRead && tableRead.readsToFail > 0) {
        tableRead.readsToFail -= 1;
        throw new Error('powershell.exe did not answer, on purpose');
      }
      const slowerMs =
        tableRead.slowerNextMs > 0 ? tableRead.slowerNextMs : tableRead.slowerEveryMs;
      if (isTableRead && slowerMs > 0) {
        tableRead.slowerNextMs = 0;
        // The delay runs under the reading's own limit, as a slow PowerShell start would.
        const startedAtMs = Date.now();
        const wait = [`setTimeout(() => {}, ${slowerMs})`];
        await actual.runProgram(process.execPath, ['-e', ...wait], timeoutMs);
        const leftMs = timeoutMs === undefined ? undefined : timeoutMs - (Date.now() - startedAtMs);
        return actual.runProgram(program, programArgs, leftMs, isUrgent);
      }
      if (program.endsWith('taskkill.exe')) {
        taskkill.runs.push({ limitMs: timeoutMs, calledAtMs: Date.now() });
        if (taskkill.failsLeft > 0) {
          taskkill.failsLeft -= 1;
          throw new Error('taskkill.exe failed, on purpose');
        }
        if (taskkill.isNeverEnding) {
          return actual.runProgram(process.execPath, ['-e', NEVER_ENDING_SCRIPT], timeoutMs);
        }
      }
      return actual.runProgram(...args);
    },
  };
});

/** Every taskkill of a kill ran with the time left until the kill's deadline, not a fixed limit. */
function expectTaskkillsWithinTheKillsDeadline(
  runs: readonly TaskkillRun[],
  killStartedAtMs: number,
): void {
  expect(runs.length, 'taskkill ran for the children').toBeGreaterThan(0);
  for (const run of runs) {
    const timeLeftMs = killStartedAtMs + KILL_DEADLINE_MS - run.calledAtMs;
    expect(run.limitMs).toBeGreaterThan(0);
    expect(run.limitMs).toBeLessThanOrEqual(timeLeftMs + TIME_LEFT_SLACK_MS);
  }
}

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

afterEach(removeTemporaryFolders);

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

/** A later process that got the root's id, started by some other process. */
function owner(createdAfterRootMs: number): ProcessRow {
  return { id: ROOT, parent: 900, createdMs: ROOT_CREATED_MS + createdAfterRootMs };
}

const AFTER_GONE_MS = ROOT_GONE_MS - ROOT_CREATED_MS;

describe('survivorsIn, the count of what a kill left', () => {
  test('counts only children the root started during its own life', () => {
    const round = {
      rootId: ROOT,
      startedAtMs: ROOT_CREATED_MS,
      goneAtMs: ROOT_GONE_MS,
      file: '',
      mark: '',
    };
    const rows: ProcessRow[] = [
      { id: 200, parent: ROOT, createdMs: ROOT_CREATED_MS + 10 },
      // Another process given the root's id after the root's exit, and a child it started.
      { id: 300, parent: ROOT, createdMs: ROOT_GONE_MS + 1 },
      { id: 400, parent: ROOT, createdMs: ROOT_CREATED_MS - 1 },
      { id: 500, parent: CHILD, createdMs: ROOT_CREATED_MS + 10 },
    ];
    expect(survivorsIn(rows, round).map((row) => row.id)).toEqual([200]);
  });
});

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
    [
      "a child created after the next owner of the root's id",
      [child(AFTER_GONE_MS + 100), owner(AFTER_GONE_MS + 50)],
      [],
    ],
    [
      "a child created in the next owner's own millisecond",
      [child(AFTER_GONE_MS + 50), owner(AFTER_GONE_MS + 50)],
      [],
    ],
    [
      'a child created 1 ms before the next owner',
      [child(AFTER_GONE_MS + 49), owner(AFTER_GONE_MS + 50)],
      [CHILD],
    ],
    ['a child of the root, beside a later owner', [child(10), owner(AFTER_GONE_MS + 50)], [CHILD]],
    [
      "a child after a next owner that came before the root's exit was seen",
      [child(AFTER_GONE_MS - 20), owner(AFTER_GONE_MS - 50)],
      [],
    ],
    [
      "the next owner's row before the child's",
      [owner(AFTER_GONE_MS + 50), child(AFTER_GONE_MS + 100)],
      [],
    ],
    [
      "a grandchild of the root's child, beside a later owner",
      [child(10), grandchild(AFTER_GONE_MS + MINUTE_MS), owner(AFTER_GONE_MS + 50)],
      [CHILD, GRANDCHILD],
    ],
    ["a row with the root's own creation is no next owner", [owner(0), child(10)], [CHILD]],
    [
      "a grandchild of the next owner's child",
      [owner(AFTER_GONE_MS + 50), child(AFTER_GONE_MS + 100), grandchild(AFTER_GONE_MS + 150)],
      [],
    ],
  ])('%s', (_name, rows, expected) => {
    expect(descendantsIn(rows, ROOT, ROOT_CREATED_MS, ROOT_GONE_MS)).toEqual(expected);
  });
});

describe('killTree', { timeout: PROCESS_TEST_TIMEOUT_MS }, () => {
  test('ends every child of a process that starts children while it is killed', {
    timeout: FIVE_ROUNDS_TIMEOUT_MS,
  }, async () => {
    const folder = await temporaryFolder();
    const rounds: StartedRoot[] = [];
    const survivors: string[] = [];
    let children = 0;
    await withCleanup(
      async () => {
        urgency.asked.length = 0;
        for (let round = 0; round < ROUNDS; round++) {
          const file = join(folder, `children-${round}`);
          const mark = String(randomInt(MARK_FROM, MARK_TO));
          const started = startChildren(file, mark);
          rounds.push(started);
          await waitForChildren(file, started.child);
          const root = rootOf(started.child, started.startedAtMs);
          taskkill.runs.length = 0;
          const killStartedAtMs = Date.now();
          await killTree(root);
          expect(hasEnded(started.child), 'the root has ended').toBe(true);
          if (process.platform === 'win32') {
            expectTaskkillsWithinTheKillsDeadline([...taskkill.runs], killStartedAtMs);
          }
          children += (await recordedIds(file)).length;
          const killed = {
            rootId: root.processId,
            startedAtMs: started.startedAtMs,
            goneAtMs: started.goneAtMs ?? Date.now(),
            file,
            mark,
          };
          survivors.push(...(await survivorsOf(killed)));
        }
        expect(survivors, `${survivors.length} of ${children} children survived`).toEqual([]);
        const isWindows = process.platform === 'win32';
        expect([...new Set(urgency.asked)]).toEqual(isWindows ? [true] : []);
      },
      () => endRounds(rounds),
    );
  });

  test.each([
    [MINUTE_MS, 'a minute late'],
    [-MINUTE_MS, 'a minute early'],
  ])(
    'kills the root and its children when the moment noted for the root is %i ms off (%s)',
    async (skewMs) => {
      const folder = await temporaryFolder();
      const file = join(folder, 'children');
      const mark = String(randomInt(MARK_FROM, MARK_TO));
      const started = startChildren(file, mark);
      await withCleanup(
        async () => {
          await waitForChildren(file, started.child);
          const root = rootOf(started.child, started.startedAtMs + skewMs);
          await killTree(root);
          expect(hasEnded(started.child), 'the root has ended').toBe(true);
          const survivors = await survivorsOf({
            rootId: root.processId,
            startedAtMs: started.startedAtMs,
            goneAtMs: started.goneAtMs ?? Date.now(),
            file,
            mark,
          });
          expect(survivors).toEqual([]);
        },
        () => endRounds([started]),
      );
    },
  );

  test("leaves a process alone once the root's exit has been seen", async () => {
    const sleeper = spawn(process.execPath, ['-e', SLEEP_SCRIPT], {
      stdio: 'ignore',
      windowsHide: true,
    });
    try {
      const processId = rootOf(sleeper, Date.now()).processId;
      const ended: TreeRoot = {
        processId,
        spawnedAtMs: Date.now(),
        isRunning: () => false,
        exitSeenAtMs: () => Date.now(),
      };
      await expect(killTree(ended)).resolves.toBeUndefined();
      expect(isProcessAlive(processId)).toBe(true);
    } finally {
      sleeper.kill('SIGKILL');
    }
  });

  test('takes an id that names no process as killed', async () => {
    const root: TreeRoot = {
      processId: NO_SUCH_PROCESS,
      spawnedAtMs: Date.now(),
      isRunning: () => false,
      exitSeenAtMs: () => Date.now(),
    };
    await expect(killTree(root)).resolves.toBeUndefined();
  });

  test('goes on when a held root is gone before its row could be read', async () => {
    let looks = 0;
    const root: TreeRoot = {
      processId: NO_SUCH_PROCESS,
      spawnedAtMs: Date.now(),
      isRunning: () => {
        looks += 1;
        return looks === 1;
      },
      exitSeenAtMs: () => Date.now(),
    };
    await expect(killTree(root)).resolves.toBeUndefined();
  });

  describe.runIf(process.platform === 'win32')("a later owner of the root's id", () => {
    test.each([
      ['the owner still runs', false],
      ['the owner has ended', true],
    ])(
      "leaves alone the children of a later owner of the root's id: %s",
      async (_name, hasOwnerEnded) => {
        const folder = await temporaryFolder();
        const file = join(folder, 'children');
        const mark = String(randomInt(MARK_FROM, MARK_TO));
        // The later owner of the id: a process that starts children of its own.
        const started = startChildren(file, mark);
        await withCleanup(
          async () => {
            await waitForChildren(file, started.child);
            const ownerId = rootOf(started.child, started.startedAtMs).processId;
            if (hasOwnerEnded) {
              started.child.kill('SIGKILL');
              while (!hasEnded(started.child)) {
                await delay(ROOT_END_POLL_MS);
              }
            }
            // A root that held this id before the owner and whose exit was seen: beside a running
            // owner, only now; beside an ended owner, a second before the owner was started.
            const rootExitSeenAtMs = hasOwnerEnded ? started.startedAtMs - 1_000 : null;
            const root: TreeRoot = {
              processId: ownerId,
              spawnedAtMs: started.startedAtMs - MINUTE_MS,
              isRunning: () => false,
              exitSeenAtMs: () => rootExitSeenAtMs ?? Date.now(),
            };
            taskkill.runs.length = 0;
            await expect(killTree(root)).resolves.toBeUndefined();
            expect(taskkill.runs).toHaveLength(0);
            const ids = await recordedIds(file);
            expect(ids.some((id) => isProcessAlive(id))).toBe(true);
          },
          () => endRounds([started]),
        );
      },
    );
  });

  test.runIf(process.platform === 'win32')(
    'kills the root when the process table cannot be read',
    async () => {
      const spawnedAtMs = Date.now();
      const sleeper = spawn(process.execPath, ['-e', SLEEP_SCRIPT], {
        stdio: 'ignore',
        windowsHide: true,
      });
      try {
        tableRead.readsToFail = Number.POSITIVE_INFINITY;
        const killing = killTree(rootOf(sleeper, spawnedAtMs));
        await expect(killing).rejects.toThrow('the process table could not be read');
        const limit = Date.now() + ROOT_END_LIMIT_MS;
        while (!hasEnded(sleeper) && Date.now() < limit) {
          await delay(ROOT_END_POLL_MS);
        }
        expect(hasEnded(sleeper), 'the root has ended').toBe(true);
      } finally {
        tableRead.readsToFail = 0;
        if (!hasEnded(sleeper)) {
          sleeper.kill('SIGKILL');
        }
      }
    },
  );

  test.runIf(process.platform === 'win32')(
    'gives a slow reading of the process table the time left, and finishes the kill',
    async () => {
      const spawnedAtMs = Date.now();
      const sleeper = spawn(process.execPath, ['-e', SLEEP_SCRIPT], {
        stdio: 'ignore',
        windowsHide: true,
      });
      try {
        tableRead.slowerNextMs = SLOW_READ_MS;
        await expect(killTree(rootOf(sleeper, spawnedAtMs))).resolves.toBeUndefined();
        expect(hasEnded(sleeper), 'the root has ended').toBe(true);
      } finally {
        tableRead.slowerNextMs = 0;
        if (!hasEnded(sleeper)) {
          sleeper.kill('SIGKILL');
        }
      }
    },
  );

  test.runIf(process.platform === 'win32')(
    'reads the process table again after a failed reading, and finishes the kill',
    async () => {
      const spawnedAtMs = Date.now();
      const sleeper = spawn(process.execPath, ['-e', SLEEP_SCRIPT], {
        stdio: 'ignore',
        windowsHide: true,
      });
      try {
        tableRead.readsToFail = 1;
        await expect(killTree(rootOf(sleeper, spawnedAtMs))).resolves.toBeUndefined();
        expect(hasEnded(sleeper), 'the root has ended').toBe(true);
      } finally {
        tableRead.readsToFail = 0;
        if (!hasEnded(sleeper)) {
          sleeper.kill('SIGKILL');
        }
      }
    },
  );

  test.runIf(process.platform === 'win32')(
    'finishes the kill when every reading of the process table is slow',
    async () => {
      const folder = await temporaryFolder();
      const file = join(folder, 'children');
      const mark = String(randomInt(MARK_FROM, MARK_TO));
      const started = startChildren(file, mark);
      await withCleanup(
        async () => {
          await waitForChildren(file, started.child);
          const root = rootOf(started.child, started.startedAtMs);
          tableRead.slowerEveryMs = SLOW_READ_MS;
          await expect(killTree(root)).resolves.toBeUndefined();
          tableRead.slowerEveryMs = 0;
          const survivors = await survivorsOf({
            rootId: root.processId,
            startedAtMs: started.startedAtMs,
            goneAtMs: started.goneAtMs ?? Date.now(),
            file,
            mark,
          });
          expect(survivors).toEqual([]);
        },
        async () => {
          // The cleanup's own readings go through the same stand-in.
          tableRead.slowerEveryMs = 0;
          await endRounds([started]);
        },
      );
    },
  );

  test.runIf(process.platform === 'win32')(
    'names the processes last read alive and why taskkill failed, when taskkill never ends',
    async () => {
      const folder = await temporaryFolder();
      const file = join(folder, 'children');
      const mark = String(randomInt(MARK_FROM, MARK_TO));
      const started = startChildren(file, mark);
      await withCleanup(
        async () => {
          await waitForChildren(file, started.child);
          taskkill.isNeverEnding = true;
          const killing = killTree(rootOf(started.child, started.startedAtMs));
          await expect(killing).rejects.toThrow('were alive at the last reading');
          await expect(killing).rejects.toThrow('the last taskkill failed');
          await expect(killing).rejects.toThrow('was cut off');
          const message = await killing.then(
            () => '',
            (error: unknown) => (error instanceof Error ? error.message : String(error)),
          );
          const listed = message.split('process table: ')[1]?.split(';')[0] ?? '';
          const ids = listed.split(', ').filter((id) => id !== '');
          expect(ids, 'the ids the error lists').not.toEqual([]);
          const recorded = await recordedIds(file);
          expect(ids.some((id) => recorded.includes(Number(id)))).toBe(true);
          expect(hasEnded(started.child), 'the root has ended').toBe(true);
        },
        async () => {
          // The cleanup's taskkill goes through the same stand-in.
          taskkill.isNeverEnding = false;
          await endRounds([started]);
        },
      );
    },
  );

  test.runIf(process.platform === 'win32')(
    'goes on after a taskkill that failed, and finishes the kill',
    async () => {
      const folder = await temporaryFolder();
      const file = join(folder, 'children');
      const mark = String(randomInt(MARK_FROM, MARK_TO));
      const started = startChildren(file, mark);
      await withCleanup(
        async () => {
          await waitForChildren(file, started.child);
          const root = rootOf(started.child, started.startedAtMs);
          taskkill.failsLeft = 1;
          await expect(killTree(root)).resolves.toBeUndefined();
          expect(taskkill.failsLeft, 'the failing taskkill ran').toBe(0);
          const survivors = await survivorsOf({
            rootId: root.processId,
            startedAtMs: started.startedAtMs,
            goneAtMs: started.goneAtMs ?? Date.now(),
            file,
            mark,
          });
          expect(survivors).toEqual([]);
        },
        async () => {
          taskkill.failsLeft = 0;
          await endRounds([started]);
        },
      );
    },
  );
});
