import { type ChildProcess, spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  descendantsIn,
  isProcessAlive,
  KILL_DEADLINE_MS,
  killTree,
  readProcessTable,
} from '../../tools/kill-tree.ts';
import { runProgram, windowsSystemProgram } from '../../tools/run-program.ts';
import type { ProcessRow, TreeRoot } from '../../types/database.ts';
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
const taskkillRuns = vi.hoisted(() => ({ runs: [] as TaskkillRun[] }));
// The time between the kill's own reading of the clock and the test's, either side of a call.
const TIME_LEFT_SLACK_MS = 50;
// Longer than the 3 s a reading of the table was once allowed; measured, a cold PowerShell under
// the load of many test files took more than that.
const SLOW_READ_MS = 3_500;

// Lets a test make the next readings of the process table fail, or one of them slow, as a
// PowerShell on a loaded machine would, and see the limit each taskkill was given.
vi.mock('../../tools/run-program.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../tools/run-program.ts')>();
  return {
    ...actual,
    runProgram: async (...args: Parameters<typeof actual.runProgram>): Promise<string> => {
      const [program, programArgs, timeoutMs] = args;
      const isTableRead = program.endsWith('powershell.exe');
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
        return actual.runProgram(program, programArgs, leftMs);
      }
      if (program.endsWith('taskkill.exe')) {
        taskkillRuns.runs.push({ limitMs: timeoutMs, calledAtMs: Date.now() });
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

/** The root a test hands to killTree: its own child, held through Node's handle. */
function rootOf(child: ChildProcess, spawnedAtMs: number): TreeRoot {
  if (child.pid === undefined) {
    throw new Error('the process did not start');
  }
  return { processId: child.pid, spawnedAtMs, isRunning: () => !hasEnded(child) };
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

/**
 * The children of a round's root in a table: started by it during its life, from the round's
 * start to the moment its exit was seen, the rule the kill itself uses. A process created later
 * with the root's id as parent was started by another process that got the dead root's id.
 */
function survivorsIn(rows: readonly ProcessRow[], round: KillRound): ProcessRow[] {
  const survivors: ProcessRow[] = [];
  for (const row of rows) {
    const isOfRootsLife = row.createdMs >= round.startedAtMs && row.createdMs <= round.goneAtMs;
    if (row.parent === round.rootId && isOfRootsLife) {
      survivors.push(row);
    }
  }
  return survivors;
}

/**
 * The children of a round's root still in the table. Each says when it was created, against the
 * round's start and the root's seen exit.
 */
async function survivorsOnWindows(round: KillRound): Promise<string[]> {
  const rows = await readProcessTable(KILL_DEADLINE_MS);
  const survivors: string[] = [];
  for (const row of survivorsIn(rows, round)) {
    const afterStartMs = row.createdMs - round.startedAtMs;
    const afterExitMs = row.createdMs - round.goneAtMs;
    survivors.push(
      `${row.id}, created ${afterStartMs} ms after the round's start and ${afterExitMs} ms after the root's exit was seen`,
    );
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

async function survivorsOf(round: KillRound): Promise<string[]> {
  if (process.platform === 'win32') {
    return survivorsOnWindows(round);
  }
  const survivors = await survivorsElsewhere(await recordedIds(round.file), round.mark);
  return survivors.map((id) => String(id));
}

interface KillRound {
  rootId: number;
  startedAtMs: number;
  /** When Node saw the root's exit. */
  goneAtMs: number;
  file: string;
  mark: string;
}

/** A root of the fixture this test started: when it was started, and when its exit was seen. */
interface StartedRoot {
  child: ChildProcess;
  startedAtMs: number;
  goneAtMs: number | null;
}

function startChildren(file: string, mark: string): StartedRoot {
  const startedAtMs = Date.now();
  const child = spawn(process.execPath, [START_CHILDREN, file, mark], {
    stdio: 'ignore',
    windowsHide: true,
  });
  const started: StartedRoot = { child, startedAtMs, goneAtMs: null };
  child.once('exit', () => {
    started.goneAtMs = Date.now();
  });
  return started;
}

/**
 * Leaves no process of a round, also when the kill under test failed. On Windows a child is
 * created suspended and resumed by its parent: a root killed between the two leaves that child
 * suspended, and it never ends by itself (seen: a PING -n 20 still there minutes later). Elsewhere
 * a child runs on and ends by itself after 20 s.
 */
async function endRound(started: StartedRoot): Promise<void> {
  if (!hasEnded(started.child)) {
    started.child.kill('SIGKILL');
  }
  while (!hasEnded(started.child)) {
    await delay(IDS_POLL_MS);
  }
  const rootId = started.child.pid;
  if (process.platform !== 'win32' || rootId === undefined) {
    return;
  }
  // Told as the kill tells them: started by this root during its life, at this reading.
  const goneAtMs = started.goneAtMs ?? Date.now();
  const left = descendantsIn(
    await readProcessTable(KILL_DEADLINE_MS),
    rootId,
    started.startedAtMs,
    goneAtMs,
  );
  if (left.length === 0) {
    return;
  }
  const args = ['/F'];
  for (const id of left) {
    args.push('/PID', String(id));
  }
  try {
    await runProgram(windowsSystemProgram('taskkill.exe'), args);
  } catch {
    // Some ended by themselves meanwhile.
  }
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

describe('survivorsIn, the count of what a kill left', () => {
  test('counts only children the root started during its own life', () => {
    const round: KillRound = {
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
  ])('%s', (_name, rows, expected) => {
    expect(descendantsIn(rows, ROOT, ROOT_CREATED_MS, ROOT_GONE_MS)).toEqual(expected);
  });
});

describe('killTree', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  test('ends every child of a process that starts children while it is killed', async () => {
    const folder = await temporaryDataFolder();
    const rounds: StartedRoot[] = [];
    const survivors: string[] = [];
    let children = 0;
    try {
      for (let round = 0; round < ROUNDS; round++) {
        const file = join(folder, `children-${round}`);
        const mark = String(randomInt(MARK_FROM, MARK_TO));
        const started = startChildren(file, mark);
        rounds.push(started);
        await waitForChildren(file, started.child);
        const root = rootOf(started.child, started.startedAtMs);
        taskkillRuns.runs.length = 0;
        const killStartedAtMs = Date.now();
        await killTree(root);
        expect(hasEnded(started.child), 'the root has ended').toBe(true);
        if (process.platform === 'win32') {
          expectTaskkillsWithinTheKillsDeadline([...taskkillRuns.runs], killStartedAtMs);
        }
        children += (await recordedIds(file)).length;
        const killed: KillRound = {
          rootId: root.processId,
          startedAtMs: started.startedAtMs,
          goneAtMs: started.goneAtMs ?? Date.now(),
          file,
          mark,
        };
        survivors.push(...(await survivorsOf(killed)));
      }
    } finally {
      for (const started of rounds) {
        await endRound(started);
      }
    }
    expect(survivors, `${survivors.length} of ${children} children survived`).toEqual([]);
  });

  test.each([
    [MINUTE_MS, 'a minute late'],
    [-MINUTE_MS, 'a minute early'],
  ])(
    'kills the root and its children when the moment noted for the root is %i ms off (%s)',
    async (skewMs) => {
      const folder = await temporaryDataFolder();
      const file = join(folder, 'children');
      const mark = String(randomInt(MARK_FROM, MARK_TO));
      const started = startChildren(file, mark);
      try {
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
      } finally {
        await endRound(started);
      }
    },
  );

  test("leaves a process alone once the root's exit has been seen", async () => {
    const sleeper = spawn(process.execPath, ['-e', SLEEP_SCRIPT], {
      stdio: 'ignore',
      windowsHide: true,
    });
    try {
      const processId = rootOf(sleeper, Date.now()).processId;
      const ended: TreeRoot = { processId, spawnedAtMs: Date.now(), isRunning: () => false };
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
    };
    await expect(killTree(root)).resolves.toBeUndefined();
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
      const folder = await temporaryDataFolder();
      const file = join(folder, 'children');
      const mark = String(randomInt(MARK_FROM, MARK_TO));
      const started = startChildren(file, mark);
      try {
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
      } finally {
        // The cleanup's own readings go through the same stand-in.
        tableRead.slowerEveryMs = 0;
        await endRound(started);
      }
    },
  );
});
