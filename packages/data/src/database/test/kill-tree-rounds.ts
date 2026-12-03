import { type ChildProcess, spawn } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { descendantsIn, KILL_DEADLINE_MS, readProcessTable } from '../tools/kill-tree.ts';
import { reasonText, runProgram, windowsSystemProgram } from '../tools/run-program.ts';
import type { ProcessRow } from '../types/database.ts';

const START_CHILDREN = fileURLToPath(new URL('./fixtures/start-children.ts', import.meta.url));
const CHILDREN_BEFORE_KILL = 20;
const IDS_POLL_MS = 10;
// The most children a round's root starts. The kill reads the process table before it kills the
// root, and that reading may take the kill's whole deadline: a root with no limit left 1,902
// children of one failed round running, and every process more slows the next reading.
export const MOST_CHILDREN = 500;
// How long a round's root lives unless it is killed: longer than a round's kill may take, and
// over in two minutes when a failed test leaves the root behind.
const ROOT_LIFE_MS = 120_000;
// How long a killed root may take to end before the cleanup says so.
const ROOT_END_LIMIT_MS = 10_000;
// How long the cleanup may read the table and kill what the roots started. Each reading and each
// taskkill gets the time left, so one that hangs ends the cleanup with its reason.
const SWEEP_LIMIT_MS = 2 * KILL_DEADLINE_MS;
// The pause after a reading of the table that failed, before the next one.
const SWEEP_RETRY_MS = 100;
// The longest the cleanup takes: its wait for the roots, then its sweep.
export const CLEANUP_LIMIT_MS = ROOT_END_LIMIT_MS + SWEEP_LIMIT_MS;

/** A failure's message and the message of each cause under it, as one line. */
function reasonsOf(failure: unknown): string {
  const reasons = [reasonText(failure)];
  let cause = failure instanceof Error ? failure.cause : undefined;
  while (cause !== undefined) {
    reasons.push(reasonText(cause));
    cause = cause instanceof Error ? cause.cause : undefined;
  }
  return reasons.join(': ');
}

/**
 * Runs `body`, then `cleanup` whatever came of it. A `finally` lets a cleanup that fails replace
 * the body's error, and the reason the test failed is lost; here, when both fail, one error says
 * both, with the body's error as its cause.
 */
export async function withCleanup(
  body: () => Promise<void>,
  cleanup: () => Promise<void>,
): Promise<void> {
  let hasBodyFailed = false;
  let bodyFailure: unknown;
  try {
    await body();
  } catch (error) {
    hasBodyFailed = true;
    bodyFailure = error;
  }
  try {
    await cleanup();
  } catch (error) {
    if (!hasBodyFailed) {
      throw error;
    }
    const message = `${reasonsOf(bodyFailure)}. The cleanup failed too: ${reasonsOf(error)}`;
    throw new Error(message, { cause: bodyFailure });
  }
  if (hasBodyFailed) {
    throw bodyFailure;
  }
}

export async function recordedIds(file: string): Promise<number[]> {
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

export function hasEnded(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

export async function waitForChildren(file: string, parent: ChildProcess): Promise<void> {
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
export function survivorsIn(rows: readonly ProcessRow[], round: KillRound): ProcessRow[] {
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

export async function survivorsOf(round: KillRound): Promise<string[]> {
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

/**
 * A root of the fixture this test started: when it was started, when its exit was seen, and the
 * file and mark it was given.
 */
interface StartedRoot {
  child: ChildProcess;
  startedAtMs: number;
  goneAtMs: number | null;
  file: string;
  mark: string;
}

/** What bounds a root of the fixture: the most children it starts, and how long it lives unless it is killed. */
interface RoundLimits {
  mostChildren: number;
  lifeMs: number;
}

export function startChildren(
  file: string,
  mark: string,
  limits: RoundLimits = { mostChildren: MOST_CHILDREN, lifeMs: ROOT_LIFE_MS },
): StartedRoot {
  const startedAtMs = Date.now();
  const args = [START_CHILDREN, file, mark, String(limits.mostChildren), String(limits.lifeMs)];
  const child = spawn(process.execPath, args, {
    stdio: 'ignore',
    windowsHide: true,
  });
  const started: StartedRoot = { child, startedAtMs, goneAtMs: null, file, mark };
  child.once('exit', () => {
    started.goneAtMs = Date.now();
  });
  return started;
}

/** Kills every root that has not ended, and waits until all have; rejects naming one that did not in time. */
async function endRoots(rounds: readonly StartedRoot[]): Promise<void> {
  for (const started of rounds) {
    if (!hasEnded(started.child)) {
      started.child.kill('SIGKILL');
    }
  }
  const limitAtMs = Date.now() + ROOT_END_LIMIT_MS;
  for (;;) {
    const running = rounds.find((started) => !hasEnded(started.child));
    if (running === undefined) {
      return;
    }
    if (Date.now() > limitAtMs) {
      throw new Error(
        `fixture root ${running.child.pid} did not end within ${ROOT_END_LIMIT_MS} ms of its kill`,
      );
    }
    await delay(IDS_POLL_MS);
  }
}

/** What the ended roots started, in one table, each told as the kill tells it: by its parent and its creation during the root's life. */
function descendantsOfRounds(
  rows: readonly ProcessRow[],
  rounds: readonly StartedRoot[],
): number[] {
  const found = new Set<number>();
  for (const started of rounds) {
    const rootId = started.child.pid;
    if (rootId === undefined) {
      continue;
    }
    const goneAtMs = started.goneAtMs ?? Date.now();
    for (const id of descendantsIn(rows, rootId, started.startedAtMs, goneAtMs)) {
      found.add(id);
    }
  }
  return [...found];
}

function notProvenGone(sweepLimitMs: number, lastError: unknown): Error {
  const message = `the children of the fixture roots are not proven gone after ${sweepLimitMs} ms`;
  return lastError === null ? new Error(message) : new Error(message, { cause: lastError });
}

/**
 * Kills what the ended roots started until a reading of the table, taken after the last taskkill,
 * finds none. Each reading and each taskkill gets the time left; when none is left, rejects with
 * the last error as the cause.
 */
async function sweepChildren(rounds: readonly StartedRoot[], sweepLimitMs: number): Promise<void> {
  const deadline = Date.now() + sweepLimitMs;
  let lastError: unknown = null;
  for (;;) {
    const readingTimeMs = deadline - Date.now();
    if (readingTimeMs <= 0) {
      throw notProvenGone(sweepLimitMs, lastError);
    }
    let rows: ProcessRow[];
    try {
      rows = await readProcessTable(readingTimeMs);
    } catch (error) {
      lastError = error;
      await delay(SWEEP_RETRY_MS);
      continue;
    }
    const left = descendantsOfRounds(rows, rounds);
    if (left.length === 0) {
      return;
    }
    const taskkillTimeMs = deadline - Date.now();
    if (taskkillTimeMs <= 0) {
      throw notProvenGone(sweepLimitMs, lastError);
    }
    const args = ['/F'];
    for (const id of left) {
      args.push('/PID', String(id));
    }
    try {
      await runProgram(windowsSystemProgram('taskkill.exe'), args, taskkillTimeMs);
    } catch (error) {
      // Some may have ended meanwhile, or the limit cut it off; the next reading decides.
      lastError = error;
    }
  }
}

/** Whether a command line is of the round: a child with its mark, or a copy of its root not yet its child program. */
function isOfRound(argv: readonly string[], started: StartedRoot): boolean {
  const isChild = argv[0] === 'sleep' && argv[1]?.endsWith(`.${started.mark}`) === true;
  const isRootCopy = argv.includes(started.file) && argv.includes(started.mark);
  return isChild || isRootCopy;
}

/**
 * The processes of the rounds still running off Windows, told by their command lines in all of
 * /proc. The ids file does not serve: a root killed between starting a child and recording its id
 * leaves a child the file does not name.
 */
async function markedElsewhere(rounds: readonly StartedRoot[]): Promise<number[]> {
  const found: number[] = [];
  for (const name of await readdir('/proc')) {
    const isProcess = /^\d+$/.test(name);
    if (!isProcess) {
      continue;
    }
    let commandLine: string;
    try {
      commandLine = await readFile(`/proc/${name}/cmdline`, 'utf8');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const isGone = code === 'ENOENT' || code === 'ESRCH';
      if (isGone) {
        continue;
      }
      throw error;
    }
    const argv = commandLine.split('\0');
    if (rounds.some((started) => isOfRound(argv, started))) {
      found.push(Number(name));
    }
  }
  return found;
}

/** Kills off Windows what the ended roots started until a scan of /proc finds none, within `sweepLimitMs`. */
async function sweepElsewhere(rounds: readonly StartedRoot[], sweepLimitMs: number): Promise<void> {
  const deadline = Date.now() + sweepLimitMs;
  let lastError: unknown = null;
  for (;;) {
    if (deadline - Date.now() <= 0) {
      throw notProvenGone(sweepLimitMs, lastError);
    }
    let left: number[];
    try {
      left = await markedElsewhere(rounds);
    } catch (error) {
      lastError = error;
      await delay(SWEEP_RETRY_MS);
      continue;
    }
    if (left.length === 0) {
      return;
    }
    for (const id of left) {
      try {
        process.kill(id, 'SIGKILL');
      } catch (error) {
        const isGone = (error as NodeJS.ErrnoException).code === 'ESRCH';
        if (!isGone) {
          lastError = error;
        }
      }
    }
    await delay(IDS_POLL_MS);
  }
}

/**
 * Leaves no process of the rounds, also when the kill under test failed: ends every root first,
 * then kills what the roots started, and rejects when it cannot prove them gone within
 * `sweepLimitMs`. On Windows a child is created suspended and resumed by its parent: a root killed
 * between the two leaves that child suspended, and it never ends by itself (seen: a PING -n 20
 * still there minutes later). Elsewhere the children are told by the round's mark in their
 * command line.
 */
export async function endRounds(
  rounds: readonly StartedRoot[],
  sweepLimitMs: number = SWEEP_LIMIT_MS,
): Promise<void> {
  await endRoots(rounds);
  if (process.platform === 'win32') {
    await sweepChildren(rounds, sweepLimitMs);
    return;
  }
  await sweepElsewhere(rounds, sweepLimitMs);
}
