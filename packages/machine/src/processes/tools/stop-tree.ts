import { type ChildProcess, spawn } from 'node:child_process';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { StartedProgram } from '../types/processes.ts';
import { isGroupAlive, isProcessAlive } from './process-alive.ts';
import { hasProgramEnded } from './program-exit.ts';

/** How long a stop waits for what it stopped to be gone before it fails. */
export const STOP_DEADLINE_MS = 10_000;
const STOP_POLL_MS = 20;

// The stop of each program under way; removed when it settles, so a failed stop can be asked again.
const runningStops = new WeakMap<ChildProcess, Promise<void>>();

/** Runs taskkill over the tree of a process; gives taskkill's exit code. */
function runTaskkill(processId: number): Promise<number | null> {
  const systemRoot = process.env.SystemRoot;
  if (systemRoot === undefined) {
    throw new Error('SystemRoot is not set, so taskkill cannot be found');
  }
  const taskkill = join(systemRoot, 'System32', 'taskkill.exe');
  return new Promise((resolve, reject) => {
    const child = spawn(taskkill, ['/T', '/F', '/PID', String(processId)], {
      stdio: 'ignore',
      windowsHide: true,
      // Every stop of the program waits on this one, so a taskkill that never ends must not
      // hold them all.
      timeout: STOP_DEADLINE_MS,
    });
    child.once('error', (error) => {
      reject(new Error(`could not start taskkill: ${error.message}`, { cause: error }));
    });
    child.once('close', (code) => {
      resolve(code);
    });
  });
}

/** Looks until isAlive says no; past the deadline throws the error describe gives. */
async function waitUntilGone(
  isAlive: () => boolean,
  describe: (waitedMs: number) => string,
): Promise<void> {
  const startedAt = performance.now();
  while (isAlive()) {
    const waitedMs = Math.round(performance.now() - startedAt);
    if (waitedMs > STOP_DEADLINE_MS) {
      throw new Error(describe(waitedMs));
    }
    await delay(STOP_POLL_MS);
  }
}

// Every wait below ends only once Node has seen the program end, so a stop that resolved
// leaves the program marked ended, and a later stop does nothing.
async function stopRunningProgram(program: StartedProgram): Promise<void> {
  const { child, processId } = program;
  // Measured: right after a kill on Windows the process is already not alive while Node has
  // not seen the exit. Until Node sees it, Node's open handle keeps the id from going to
  // another process, so this look is about this program.
  if (!isProcessAlive(processId)) {
    await waitUntilGone(
      () => !hasProgramEnded(child),
      (waitedMs) => `Node has not seen process ${processId} end ${waitedMs} ms after it was gone`,
    );
    return;
  }
  if (process.platform === 'win32') {
    // taskkill finds the tree through parent ids. Measured: a process whose parent has ended
    // is out of its reach, both under a root killed a moment before and under a middle
    // process that had ended; only the program's own process is waited for here.
    const code = await runTaskkill(processId);
    // Its exit code decides nothing: measured, 0, 128 and 255 all came with every process gone.
    await waitUntilGone(
      () => !hasProgramEnded(child),
      (waitedMs) =>
        `process ${processId} has not ended ${waitedMs} ms after taskkill exited with code ${code}`,
    );
    return;
  }
  // In the same turn as the looks above: until Node collects the program its group exists, so
  // the signal cannot miss and no error is expected.
  process.kill(-processId, 'SIGKILL');
  await waitUntilGone(
    () => isGroupAlive(processId) || !hasProgramEnded(child),
    (waitedMs) =>
      `the process group ${processId} still has a live process ${waitedMs} ms after it was killed`,
  );
}

/**
 * Stops a started program with every process it started. On Windows it waits for the
 * program's own process only; elsewhere for the whole process group. A program Node has seen
 * end is left as it is, since its id may belong to another process by now, and stops of one
 * program at the same time share one stop.
 */
export function stopTree(program: StartedProgram): Promise<void> {
  const { child } = program;
  // The running stop is looked for first: elsewhere than on Windows it goes on waiting for the
  // group after Node has seen the program's own process end, and a second caller must share
  // its outcome, not take that end for a finished stop.
  const running = runningStops.get(child);
  if (running !== undefined) {
    return running;
  }
  if (hasProgramEnded(child)) {
    return Promise.resolve();
  }
  const stop = stopRunningProgram(program).finally(() => {
    runningStops.delete(child);
  });
  runningStops.set(child, stop);
  return stop;
}
