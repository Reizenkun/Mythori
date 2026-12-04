import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, describe, expect, test } from 'vitest';
import { isProcessAlive } from '../system/process-alive.ts';
import { exitCode } from './program-output.ts';
import { startTree, TREE_PROGRAM, TREE_TEST_TIMEOUT_MS } from './start-tree.ts';
import { startForTest, stopStartedPrograms } from './started-programs.ts';

const TREE_LEVELS = 3;
// Long enough for an end of the root to reach its descendants, if it reached them at all.
const AFTER_ROOT_ENDED_MS = 300;

afterEach(stopStartedPrograms);

describe('the tree program', () => {
  test('ends with code 1 when its number of levels is not a whole number', async () => {
    const program = await startForTest(process.execPath, [TREE_PROGRAM, 'x']);
    expect(await exitCode(program.child)).toBe(1);
  });

  test(
    'reports the ids of its three processes from the root down, all alive',
    async () => {
      const { program, processIds } = await startTree(TREE_LEVELS);
      expect(processIds).toHaveLength(TREE_LEVELS);
      expect(new Set(processIds).size).toBe(TREE_LEVELS);
      expect(processIds[0]).toBe(program.processId);
      for (const processId of processIds) {
        expect(isProcessAlive(processId)).toBe(true);
      }
    },
    TREE_TEST_TIMEOUT_MS,
  );

  test(
    'keeps the child and the grandchild alive when only the root process is killed',
    async () => {
      const { program, processIds } = await startTree(TREE_LEVELS);
      const descendants = processIds.slice(1);
      process.kill(program.processId, 'SIGKILL');
      await exitCode(program.child);
      await delay(AFTER_ROOT_ENDED_MS);
      try {
        for (const processId of descendants) {
          expect(isProcessAlive(processId)).toBe(true);
        }
      } finally {
        // The only kill by a remembered id in the tests, in the same turn as the look that saw
        // the process alive. The cleanup's stop does nothing here: the root has ended.
        for (const processId of descendants) {
          if (isProcessAlive(processId)) {
            process.kill(processId, 'SIGKILL');
          }
        }
      }
    },
    TREE_TEST_TIMEOUT_MS,
  );
});
