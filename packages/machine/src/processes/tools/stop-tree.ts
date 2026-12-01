import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { StartedProgram } from '../types/processes.ts';
import { isGroupAlive, isProcessAlive } from './process-alive.ts';

/** How long a stop waits for what it stopped to be gone before it fails. */
export const STOP_DEADLINE_MS = 10_000;
const STOP_POLL_MS = 20;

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

/**
 * Stops a started program with every process it started, and waits until they are gone. A
 * program that has already ended is left as it is: its id may belong to another process by now.
 */
export async function stopTree(program: StartedProgram): Promise<void> {
  const { child, processId } = program;
  const hasEnded = child.exitCode !== null || child.signalCode !== null;
  if (hasEnded) {
    return;
  }
  if (process.platform === 'win32') {
    // taskkill finds the tree through parent ids. Measured: a process whose parent has ended
    // is out of its reach, both under a root killed a moment before and under a middle
    // process that had ended; only the program's own process is waited for here.
    const code = await runTaskkill(processId);
    // Its exit code decides nothing: measured, 0, 128 and 255 all came with every process gone.
    await waitUntilGone(
      () => isProcessAlive(processId),
      (waitedMs) =>
        `process ${processId} is still alive ${waitedMs} ms after taskkill exited with code ${code}`,
    );
    return;
  }
  // In the same turn as the look above: until Node collects the program its group exists, so
  // the signal cannot miss and no error is expected.
  process.kill(-processId, 'SIGKILL');
  await waitUntilGone(
    () => isGroupAlive(processId),
    (waitedMs) =>
      `the process group ${processId} still has a live process ${waitedMs} ms after it was killed`,
  );
}
