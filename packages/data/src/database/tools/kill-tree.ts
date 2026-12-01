import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import type { ProcessRow } from '../types/database.ts';
import { runProgram, windowsSystemProgram } from './run-program.ts';

const KILL_POLL_MS = 20;
export const KILL_DEADLINE_MS = 10_000;
// 200 ms after the root was seen gone allow for a child it was creating as it died.
const END_SLOP_MS = 200;
// The root's row is the one with its id created within this time after its spawn was noted.
const ROOT_SPAWN_WINDOW_MS = 2_000;
// Measured: one reading of 319 processes takes about 310 ms.
const PROCESS_TABLE_TIMEOUT_MS = 3_000;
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
 * The processes of a root's tree in one process table: a row is taken when its parent is the
 * root or a row taken from this table, and it was created at or after that parent; a child of
 * the root also no later than just after the root was seen gone. The root itself is not taken.
 */
export function descendantsIn(
  rows: readonly ProcessRow[],
  rootId: number,
  rootCreatedMs: number,
  goneAtMs: number,
): number[] {
  // Exact against reused ids: a taken row is in the table, so its id is its own at this reading;
  // a former owner of that id died before this process was created, so anything that former
  // owner started is older than the row, and is not taken.
  const latestRootChild = goneAtMs + END_SLOP_MS;
  const taken = new Set<number>();
  // Each parent of the current level with its creation.
  let parents = new Map([[rootId, rootCreatedMs]]);
  while (parents.size > 0) {
    const nextParents = new Map<number, number>();
    for (const row of rows) {
      const parentCreatedMs = parents.get(row.parent);
      const isNew = row.id !== rootId && !taken.has(row.id);
      if (parentCreatedMs === undefined || !isNew) {
        continue;
      }
      const isAfterParent = row.createdMs >= parentCreatedMs;
      const isRootChildTooLate = row.parent === rootId && row.createdMs > latestRootChild;
      if (isAfterParent && !isRootChildTooLate) {
        taken.add(row.id);
        nextParents.set(row.id, row.createdMs);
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
  let processes = [processId];
  try {
    processes = [processId, ...(await descendantsOf(processId))];
  } finally {
    // Also when the listing failed: the root must not be left stopped.
    for (const id of processes) {
      signalIgnoringGone(id, 'SIGKILL');
    }
  }
  await waitUntilGone(processes, processId, deadline);
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function taskkill(processIds: readonly number[], isWholeTree: boolean): Promise<void> {
  const args = isWholeTree ? ['/F', '/T'] : ['/F'];
  for (const id of processIds) {
    args.push('/PID', String(id));
  }
  await runProgram(windowsSystemProgram('taskkill.exe'), args);
}

async function killRoot(processId: number, deadline: number): Promise<void> {
  let failure: unknown = null;
  try {
    await taskkill([processId], true);
  } catch (error) {
    // taskkill fails on a root that has ended meanwhile (measured: exit code 128); that root is
    // as gone as a killed one, and one that does not go is named at the deadline.
    failure = error;
  }
  try {
    await waitUntilGone([processId], processId, deadline);
  } catch (stillAlive) {
    if (failure === null) {
      throw stillAlive;
    }
    throw new Error(reasonOf(stillAlive), { cause: failure });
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

/** The system's process table, on Windows: one row for each process. */
export async function readProcessTable(): Promise<ProcessRow[]> {
  const unreadable = 'the process table could not be read, so the killed tree is not proven gone';
  const powershell = windowsSystemProgram('WindowsPowerShell\\v1.0\\powershell.exe');
  let output: string;
  try {
    const args = ['-NoProfile', '-NonInteractive', '-Command', PROCESS_TABLE_COMMAND];
    output = await runProgram(powershell, args, PROCESS_TABLE_TIMEOUT_MS);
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

function isRootRow(row: ProcessRow, processId: number, startedAtMs: number): boolean {
  const isInSpawnWindow =
    row.createdMs >= startedAtMs && row.createdMs <= startedAtMs + ROOT_SPAWN_WINDOW_MS;
  return row.id === processId && isInSpawnWindow;
}

// taskkill /T misses a child the root starts while it is killed: the root goes first, then the
// table is read for the rest of the tree, which no longer grows, and read again until a reading
// finds nothing left.
async function killTreeOnWindows(
  processId: number,
  startedAtMs: number,
  deadline: number,
): Promise<void> {
  const rootRow = (await readProcessTable()).find((row) => isRootRow(row, processId, startedAtMs));
  // No row: the root has already ended, and a process with its id created at another time is
  // another process; nothing is killed under that id.
  let rootCreatedMs = startedAtMs;
  if (rootRow !== undefined) {
    await killRoot(processId, deadline);
    rootCreatedMs = rootRow.createdMs;
  }
  const goneAtMs = Date.now();
  for (;;) {
    const descendants = descendantsIn(await readProcessTable(), processId, rootCreatedMs, goneAtMs);
    if (descendants.length === 0) {
      return;
    }
    try {
      await taskkill(descendants, false);
    } catch {
      // Some may have ended meanwhile; the next reading of the table decides.
    }
    if (Date.now() > deadline) {
      throw new Error(
        `processes still alive after killing ${processId}: ${descendants.join(', ')}`,
      );
    }
    await delay(KILL_POLL_MS);
  }
}

/**
 * The last resort for a server that would not stop: kills it with every process under it and
 * waits until all are gone, so none keeps the data folder. Covered: the root, its children, and
 * their children as long as the parent is still in the table at the reading. Only for a process
 * this code started, at the moment given by this process's clock, never for an id read from a
 * file, which may name an unrelated process by now.
 */
export async function killTree(processId: number, startedAtMs: number): Promise<void> {
  const deadline = Date.now() + KILL_DEADLINE_MS;
  if (process.platform === 'win32') {
    await killTreeOnWindows(processId, startedAtMs, deadline);
    return;
  }
  await killTreeElsewhere(processId, deadline);
}
