import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { runProgram } from './run-program.ts';

const KILL_POLL_MS = 20;
export const KILL_DEADLINE_MS = 10_000;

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

function killIgnoringGone(processId: number): void {
  try {
    process.kill(processId, 'SIGKILL');
  } catch (error) {
    const isGone = (error as NodeJS.ErrnoException).code === 'ESRCH';
    if (!isGone) {
      throw error;
    }
  }
}

async function killWithDescendants(processId: number): Promise<number[]> {
  if (process.platform === 'win32') {
    const systemRoot = process.env.SystemRoot;
    if (systemRoot === undefined) {
      throw new Error('SystemRoot is not set, so taskkill cannot be found');
    }
    const taskkill = join(systemRoot, 'System32', 'taskkill.exe');
    try {
      await runProgram(taskkill, ['/F', '/T', '/PID', String(processId)]);
    } catch (error) {
      // taskkill fails on a process that has already ended (measured: exit code 128); that
      // process is as gone as a killed one.
      if (isProcessAlive(processId)) {
        throw error;
      }
    }
    return [processId];
  }
  const processes = [processId, ...(await descendantsOf(processId))];
  for (const id of processes) {
    killIgnoringGone(id);
  }
  return processes;
}

/**
 * The last resort for a server that would not stop: kills it with every process under it and
 * waits until all are gone, so none keeps the data folder. Only for a process this code
 * started, never for an id read from a file, which may name an unrelated process by now.
 */
export async function killTree(processId: number): Promise<void> {
  const processes = await killWithDescendants(processId);
  const deadline = Date.now() + KILL_DEADLINE_MS;
  for (;;) {
    const survivors = processes.filter((id) => isProcessAlive(id));
    if (survivors.length === 0) {
      return;
    }
    if (Date.now() > deadline) {
      throw new Error(`processes still alive after killing ${processId}: ${survivors.join(', ')}`);
    }
    await delay(KILL_POLL_MS);
  }
}
