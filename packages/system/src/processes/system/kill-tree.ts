import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import type { ProcessRow, TreeRoot } from '../types/kill-tree.ts';
import { reasonText, runProgram, windowsSystemProgram } from './run-program.ts';

const KILL_POLL_MS = 20;
// A kill needs at least three readings of the process table, one before the root is killed, one
// after it and one that finds nothing left, with a taskkill between them. Under load a reading
// has taken over 3 s, and a kill on a loaded machine had used about 8 s when a later reading got
// only 1,989 ms and was cut off. The deadline leaves room for three slow readings; a kill on a
// quiet machine still ends at its first clean reading.
export const KILL_DEADLINE_MS = 30_000;
// The kill's readings of the process table and its taskkills run at high priority: a kill is most
// needed on a busy machine. Measured beside two busy loops for each logical processor: a reading
// took 10.9 to 20 s at ordinary priority and 1.05 to 1.25 s at high, a taskkill 1.2 to 3.0 s and
// 0.5 to 1.3 s. A kill of a tree of children failed at its deadline in 2 of 2 tries as it was, and
// in 2 of 2 with only its readings at high; with both at high it ended in 3 of 3, in 6.5 to 9.4 s.
const IS_URGENT = true;
// Node notes the root's exit by its own clock, and the system dates a process's creation by its
// clock: 200 ms allow for the difference between the two. Measured: in a fresh Node process the
// creation times of six processes lay inside the milliseconds Node noted before and after each
// spawn.
const END_SLOP_MS = 200;
const PROCESS_TABLE_FIELDS = 3;
const UNREADABLE_TABLE =
  'the process table could not be read, so the killed tree is not proven gone';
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
 * The processes of a root's tree in one process table, read after the root was gone: a row is
 * taken when its parent is the root or a row taken from this table, and it was created at or
 * after that parent. A child of the root is taken only when it was also created no later than
 * just after the root was seen gone, and before the next owner of the root's id, a row with that
 * id created after the root, when the table holds one. The root itself is not taken.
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
  // What a later owner of the root's id started names the root's id as parent too, and was
  // created at or after that owner. Both creations are the system's, so no clock allowance lies
  // between them. A row with the root's own creation is the root itself, not a later owner.
  const nextOwner = rows.find((row) => row.id === rootId && row.createdMs > rootCreatedMs);
  const nextOwnerCreatedMs = nextOwner?.createdMs ?? Number.POSITIVE_INFINITY;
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
      const isRootChildTooLate =
        row.parent === rootId &&
        (row.createdMs > latestRootChild || row.createdMs >= nextOwnerCreatedMs);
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

/** Kills the root when Node still holds it, in the same turn as the look; says whether it did. */
function killIfHeld(root: TreeRoot): boolean {
  if (!root.isRunning()) {
    return false;
  }
  signalIgnoringGone(root.processId, 'SIGKILL');
  return true;
}

async function waitUntilExitSeen(root: TreeRoot, deadline: number): Promise<void> {
  while (root.isRunning()) {
    if (Date.now() > deadline) {
      throw new Error(`processes still alive after killing ${root.processId}: ${root.processId}`);
    }
    await delay(KILL_POLL_MS);
  }
}

// Measured with a root that starts a child every 10 ms: without the stop, 9 of 260 children
// were started after the list was read and lived on; a stopped process starts no more.
async function killTreeElsewhere(root: TreeRoot, deadline: number): Promise<void> {
  // A root that ended by itself has no children under /proc any more, and its id may be
  // another process's by now.
  if (!root.isRunning()) {
    return;
  }
  const processId = root.processId;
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

async function taskkill(processIds: readonly number[], timeoutMs: number): Promise<void> {
  const args = ['/F'];
  for (const id of processIds) {
    args.push('/PID', String(id));
  }
  await runProgram(windowsSystemProgram('taskkill.exe'), args, timeoutMs, IS_URGENT);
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

/** The system's process table, on Windows: one row for each process, read within the limit. */
export async function readProcessTable(timeoutMs: number): Promise<ProcessRow[]> {
  const powershell = windowsSystemProgram('WindowsPowerShell\\v1.0\\powershell.exe');
  let output: string;
  try {
    const args = ['-NoProfile', '-NonInteractive', '-Command', PROCESS_TABLE_COMMAND];
    output = await runProgram(powershell, args, timeoutMs, IS_URGENT);
  } catch (error) {
    throw new Error(UNREADABLE_TABLE, { cause: error });
  }
  const rows: ProcessRow[] = [];
  for (const line of output.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') {
      continue;
    }
    const row = processRow(trimmed);
    if (row === null) {
      throw new Error(`${UNREADABLE_TABLE}: ${trimmed}`);
    }
    rows.push(row);
  }
  return rows;
}

/**
 * The process table, read with all the time left until the kill's deadline, and read again after
 * a failed reading while time is left. Measured: a reading takes about 310 ms on an idle machine,
 * but a cold PowerShell under the load of many test files took more than 3 s; a kill is most
 * needed on a loaded machine, so no reading is cut off before the kill's own deadline.
 */
async function readTableBefore(deadline: number): Promise<ProcessRow[]> {
  let lastError: unknown = null;
  for (;;) {
    const timeLeftMs = deadline - Date.now();
    if (timeLeftMs <= 0) {
      throw lastError ?? new Error(`${UNREADABLE_TABLE}: no time was left before the deadline`);
    }
    try {
      return await readProcessTable(timeLeftMs);
    } catch (error) {
      lastError = error;
    }
    await delay(KILL_POLL_MS);
  }
}

/**
 * Why a kill on Windows gave up with processes of the tree left: the ids the last reading of the
 * table found, why the last taskkill failed when it did, and why a later reading failed when one
 * did. They were alive at that reading; after a taskkill that was cut off nothing has been read
 * since, so the error does not say they are alive still.
 */
function treeLeftError(
  rootId: number,
  lastFound: readonly number[],
  taskkillError: unknown,
  readError: unknown,
): Error {
  const alive = lastFound.join(', ');
  let message = `processes of the tree of ${rootId} were alive at the last reading of the process table: ${alive}`;
  if (taskkillError !== null) {
    message += `; the last taskkill failed: ${reasonText(taskkillError)}`;
  }
  if (readError !== null) {
    message += `; ${reasonText(readError)}`;
  }
  const cause = readError ?? taskkillError;
  return cause === null ? new Error(message) : new Error(message, { cause });
}

// The table is read first: a process's creation is in it only while the process lives, and the
// root's creation is what its children are judged by. The look at Node's handle and the kill of
// the root share one turn: while Node holds the root its id is its own, and nothing can run
// between the look and the kill. The rest of the tree no longer grows once the root is gone, and
// the table is read again until a reading finds nothing left.
async function killTreeOnWindows(root: TreeRoot, deadline: number): Promise<void> {
  let rows: ProcessRow[];
  try {
    rows = await readTableBefore(deadline);
  } catch (error) {
    // A table that cannot be read before the deadline must not leave the server alive.
    killIfHeld(root);
    throw error;
  }
  const hasKilledRoot = killIfHeld(root);
  // Held after the reading means held during it, so a row with its id was the root's; a root
  // no longer held may have given its id to another process, whose row is not taken.
  const rootRow = hasKilledRoot ? rows.find((row) => row.id === root.processId) : undefined;
  if (hasKilledRoot) {
    await waitUntilExitSeen(root, deadline);
  }
  // No row: the root ended by itself before or during the reading.
  const rootCreatedMs = rootRow?.createdMs ?? root.spawnedAtMs;
  // The moment Node saw the root's exit, not this line's: a root that ended long before the kill
  // would otherwise count as its own what a later owner of its id started meanwhile. The moment
  // is set once isRunning() is false, as it is after the wait; Date.now() serves only a root that
  // breaks that contract.
  const goneAtMs = root.exitSeenAtMs() ?? Date.now();
  // The tree as the last reading found it, and why the last taskkill failed, while none since
  // has succeeded.
  let lastFound: number[] = [];
  let taskkillError: unknown = null;
  for (;;) {
    let table: ProcessRow[];
    try {
      table = await readTableBefore(deadline);
    } catch (error) {
      if (lastFound.length === 0) {
        throw error;
      }
      throw treeLeftError(root.processId, lastFound, taskkillError, error);
    }
    lastFound = descendantsIn(table, root.processId, rootCreatedMs, goneAtMs);
    if (lastFound.length === 0) {
      return;
    }
    // A taskkill that hangs is cut off at the kill's own deadline; the error then names what the
    // last reading found, and why that taskkill failed.
    const timeLeftMs = deadline - Date.now();
    if (timeLeftMs <= 0) {
      throw treeLeftError(root.processId, lastFound, taskkillError, null);
    }
    try {
      await taskkill(lastFound, timeLeftMs);
      taskkillError = null;
    } catch (error) {
      // Some may have ended meanwhile, or the limit cut it off; the next reading decides.
      taskkillError = error;
    }
    await delay(KILL_POLL_MS);
  }
}

/**
 * The last resort for a server that would not stop: kills it with every process under it and
 * waits until all are gone, so none keeps the data folder. Covered: the root, its children, and
 * their children as long as the parent is still in the table at the reading. On Windows a child
 * of the root is one created during the root's life, up to the moment root.exitSeenAtMs() names,
 * and before any later process that got the root's id; what that later process started is left
 * alone.
 *
 * It signals a process by the root's id only in the same turn in which root.isRunning() said
 * yes, and resolves only when root.isRunning() is false. On Windows it resolves only after a
 * reading of the process table found no process of the tree. Elsewhere, for a running root, it
 * resolves only after every process listed under the root in /proc is gone; a root that is not
 * running is left at once with nothing read, since its children are no longer listed under it.
 * It rejects when the deadline passes first, or on Windows when the table cannot be read, after
 * it has killed a running root. On Windows, once a reading has found processes of the tree, the
 * rejection names them as the last reading found them, with why the last taskkill failed when it
 * did and why a later reading failed when one did.
 */
export async function killTree(root: TreeRoot): Promise<void> {
  const deadline = Date.now() + KILL_DEADLINE_MS;
  if (process.platform === 'win32') {
    await killTreeOnWindows(root, deadline);
    return;
  }
  await killTreeElsewhere(root, deadline);
}
