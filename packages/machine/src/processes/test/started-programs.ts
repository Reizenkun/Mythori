import { startProgram } from '../tools/start-program.ts';
import { stopTree } from '../tools/stop-tree.ts';
import type { StartedProgram } from '../types/processes.ts';

const startedPrograms: StartedProgram[] = [];

/** Starts a program and keeps it, so that stopStartedPrograms stops it after the test. */
export async function startForTest(
  program: string,
  args: readonly string[],
): Promise<StartedProgram> {
  const started = await startProgram(program, args);
  startedPrograms.push(started);
  return started;
}

/** One process that waits and ends by itself, so a test that fails to stop it leaves nothing for long. */
export function startIdleProgram(): Promise<StartedProgram> {
  return startForTest(process.execPath, ['-e', 'setTimeout(() => {}, 30_000)']);
}

/** For afterEach: stops every program the test started, with every process it started. */
export async function stopStartedPrograms(): Promise<void> {
  for (const program of startedPrograms.splice(0)) {
    await stopTree(program);
  }
}
