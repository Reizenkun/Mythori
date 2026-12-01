import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import type { ProcessRow } from '../types/database.ts';
import { runProgram, windowsSystemProgram } from './run-program.ts';

const KILL_POLL_MS = 20;
export const KILL_DEADLINE_MS = 10_000;
// A process belongs to the killed tree only when it was created while the root lived: Windows
// keeps a dead parent's id on its children and hands ids out again, so the parent id alone
// could take an unrelated process. Two seconds before the root's start allow for the system's
// clock and this process's to differ; 200 ms after the root was seen gone allow for a child it
// was creating as it died.
const START_SLOP_MS = 2_000;
const END_SLOP_MS = 200;
const PROCESS_TABLE_FIELDS = 3;
// One line per process: its id, its parent's id and its creation in Unix milliseconds. wmic is
// gone from current Windows 11, and tasklist does not show parents.
const PROCESS_TABLE_COMMAND =
  "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, $(if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 }) }";

/** A line that holds a whole number written plainly, or null. */
export function plainWholeNumber(line: string | undefined): number | null {
  const trimmed = (line ?? '').trim();
  const value = Number(trimmed);
  const isPlainNumber = String(value) === trimmed;
  if (!isPlainNumber || !Number.isInteger(value)) {
    return null;
  }
  return value;
}

/** Whether a process with this id exists, whether or not this user may signal it. */
export function isProcessAlive(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ESRCH') {
      return false;
    }
    if (code === 'EPERM') {
      return true;
    }
    throw error;
  }
}

/**
 * The processes of a root's tree in a process table: a row is taken when its parent is the root
 * or a row already taken, and it was created while the root lived. The root itself is not taken.
 */
export function descendantsIn(
  rows: readonly ProcessRow[],
  rootId: number,
  startedAtMs: number,
  goneAtMs: number,
): number[] {
  const earliest = startedAtMs - START_SLOP_MS;
  const latest = goneAtMs + END_SLOP_MS;
  const taken = new Set<number>();
  let parents = new Set([rootId]);
  while (parents.size > 0) {
    const nextParents = new Set<number>();
    for (const row of rows) {
      const isChild = parents.has(row.parent);
      const isOfRootsLife = row.createdMs >= earliest && row.createdMs <= latest;
      const isNew = row.id !== rootId && !taken.has(row.id);
      if (isChild && isOfRootsLife && isNew) {
        taken.add(row.id);
        nextParents.add(row.id);
      }
    }
    parents = nextParents;
  }
  return [...taken];
}

async function waitUntilGone(
  processes: readonly number[],
  rootId: number,
  deadline: number,
): Promise<void> {
  for (;;) {
    const survivors = processes.filter((id) => isProcessAlive(id));
    if (survivors.length === 0) {
      return;
    }
    if (Date.now() > deadline) {
      throw new Error(`processes still alive after killing ${rootId}: ${survivors.join(', ')}`);
    }
    await delay(KILL_POLL_MS);
  }
}

async function childrenOf(processId: number): Promise<number[]> {
  let text: string;
  try {
    text = await readFile(`/proc/${processId}/task/${processId}/children`, 'utf8');
  } catch (error) {
    // The process has ended since it was found, and so has its list of children.
    const code = (error as NodeJS.ErrnoException).code;
    const isGone = code === 'ENOENT' || code === 'ESRCH';
    if (isGone) {
      return [];
    }
    throw error;
  }
  const children: number[] = [];
  for (const word of text.split(' ')) {
    const trimmed = word.trim();
    if (trimmed !== '') {
      children.push(Number(trimmed));
    }
  }
  return children;
}

async function descendantsOf(processId: number): Promise<number[]> {
  const descendants: number[] = [];
  let level = [processId];
  while (level.length > 0) {
    const nextLevel: number[] = [];
    for (const parent of level) {
      nextLevel.push(...(await childrenOf(parent)));
    }
    descendants.push(...nextLevel);
    level = nextLevel;
  }
  return descendants;
}

function signalIgnoringGone(processId: number, signal: NodeJS.Signals): void {
  try {
    process.kill(processId, signal);
  } catch (error) {
    const isGone = (error as NodeJS.ErrnoException).code === 'ESRCH';
    if (!isGone) {
      throw error;
    }
  }
}

// Measured with a root that starts a child every 10 ms: without the stop, 9 of 260 children
// were started after the list was read and lived on; a stopped process starts no more.
async function killTreeElsewhere(processId: number, deadline: number): Promise<void> {
  signalIgnoringGone(processId, 'SIGSTOP');
  const processes = [processId, ...(await descendantsOf(processId))];
  for (const id of processes) {
    signalIgnoringGone(id, 'SIGKILL');
  }
  await waitUntilGone(processes, processId, deadline);
}

interface TaskkillOptions {
  withTree: boolean;
  rootId: number;
  deadline: number;
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function taskkill(processIds: readonly number[], options: TaskkillOptions): Promise<void> {
  const args = options.withTree ? ['/F', '/T'] : ['/F'];
  for (const id of processIds) {
    args.push('/PID', String(id));
  }
  try {
    await runProgram(windowsSystemProgram('taskkill.exe'), args);
  } catch (error) {
    // taskkill fails on a process that has already ended (measured: exit code 128); that
    // process is as gone as a killed one, and one that does not go is named at the deadline.
    try {
      await waitUntilGone(processIds, options.rootId, options.deadline);
    } catch (stillAlive) {
      throw new Error(reasonOf(stillAlive), { cause: error });
    }
  }
}

function processRow(line: string): ProcessRow | null {
  const fields = line.split(' ');
  if (fields.length !== PROCESS_TABLE_FIELDS) {
    return null;
  }
  const id = plainWholeNumber(fields[0]);
  const parent = plainWholeNumber(fields[1]);
  const createdMs = plainWholeNumber(fields[2]);
  if (id === null || parent === null || createdMs === null) {
    return null;
  }
  return { id, parent, createdMs };
}

async function readProcessTable(): Promise<ProcessRow[]> {
  const unreadable = 'the process table could not be read, so the killed tree is not proven gone';
  const powershell = windowsSystemProgram('WindowsPowerShell\\v1.0\\powershell.exe');
  let output: string;
  try {
    const args = ['-NoProfile', '-NonInteractive', '-Command', PROCESS_TABLE_COMMAND];
    output = await runProgram(powershell, args);
  } catch (error) {
    throw new Error(unreadable, { cause: error });
  }
  const rows: ProcessRow[] = [];
  for (const line of output.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') {
      continue;
    }
    const row = processRow(trimmed);
    if (row === null) {
      throw new Error(`${unreadable}: ${trimmed}`);
    }
    rows.push(row);
  }
  return rows;
}

// taskkill /T misses a child the root starts while it is killed: the root goes first, then the
// table is read for the rest of the tree, which no longer grows, and read again until a reading
// finds nothing left.
async function killTreeOnWindows(
  processId: number,
  startedAtMs: number,
  deadline: number,
): Promise<void> {
  const root = [processId];
  await taskkill(root, { withTree: true, rootId: processId, deadline });
  await waitUntilGone(root, processId, deadline);
  const goneAtMs = Date.now();
  for (;;) {
    const rows = await readProcessTable();
    const descendants = descendantsIn(rows, processId, startedAtMs, goneAtMs);
    const alive = descendants.filter((id) => isProcessAlive(id));
    if (alive.length === 0) {
      return;
    }
    if (Date.now() > deadline) {
      throw new Error(`processes still alive after killing ${processId}: ${alive.join(', ')}`);
    }
    await taskkill(alive, { withTree: false, rootId: processId, deadline });
    await waitUntilGone(alive, processId, deadline);
  }
}

/**
 * The last resort for a server that would not stop: kills it with every process under it and
 * waits until all are gone, so none keeps the data folder. Only for a process this code
 * started, at the moment given by this process's clock, never for an id read from a file,
 * which may name an unrelated process by now.
 */
export async function killTree(processId: number, startedAtMs: number): Promise<void> {
  const deadline = Date.now() + KILL_DEADLINE_MS;
  if (process.platform === 'win32') {
    await killTreeOnWindows(processId, startedAtMs, deadline);
    return;
  }
  await killTreeElsewhere(processId, deadline);
}
