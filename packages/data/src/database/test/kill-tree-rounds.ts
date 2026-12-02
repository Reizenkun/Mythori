import { type ChildProcess, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { descendantsIn, KILL_DEADLINE_MS, readProcessTable } from '../tools/kill-tree.ts';
import { runProgram, windowsSystemProgram } from '../tools/run-program.ts';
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

/** A root of the fixture this test started: when it was started, and when its exit was seen. */
interface StartedRoot {
  child: ChildProcess;
  startedAtMs: number;
  goneAtMs: number | null;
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
export async function endRound(started: StartedRoot): Promise<void> {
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
