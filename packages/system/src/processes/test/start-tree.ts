import { fileURLToPath } from 'node:url';
import type { StartedProgram } from '../types/processes.ts';
import { firstLine } from './program-output.ts';
import { startForTest } from './started-programs.ts';

// A tree starts its Node processes one after another, and a stop may wait for its deadline:
// vitest's default of 5 s leaves no margin.
export const TREE_TEST_TIMEOUT_MS = 30_000;

export const TREE_PROGRAM = fileURLToPath(new URL('./tree-program.ts', import.meta.url));

/** Starts a tree of processes, each the parent of the next; the ids run from the root down. */
export async function startTree(
  levels: number,
): Promise<{ program: StartedProgram; processIds: number[] }> {
  const program = await startForTest(process.execPath, [TREE_PROGRAM, String(levels)]);
  const line = await firstLine(program.child.stdout);
  const processIds = line.split(' ').map(Number);
  return { program, processIds };
}
