import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, describe, expect, test } from 'vitest';
import { isProcessAlive } from '../../tools/process-alive.ts';
import { stopTree } from '../../tools/stop-tree.ts';
import { exitCode } from '../program-output.ts';
import { startTree, TREE_TEST_TIMEOUT_MS } from '../start-tree.ts';
import { startForTest, startIdleProgram, stopStartedPrograms } from '../started-programs.ts';

// On Windows the stop waits for the program's own process only; the descendants the same
// taskkill ended may take a moment longer to be gone. Elsewhere the whole group was waited for.
const DESCENDANTS_GONE_WAIT_MS = process.platform === 'win32' ? 2_000 : 0;
const DESCENDANTS_POLL_MS = 20;

async function isGoneWithin(processId: number, waitMs: number): Promise<boolean> {
  const startedAt = performance.now();
  while (isProcessAlive(processId)) {
    const waitedMs = performance.now() - startedAt;
    if (waitedMs >= waitMs) {
      return false;
    }
    await delay(DESCENDANTS_POLL_MS);
  }
  return true;
}

afterEach(stopStartedPrograms);

describe('stopTree', () => {
  test(
    'stops a tree of three processes whole and leaves a bystander alive',
    async () => {
      const { program, processIds } = await startTree(3);
      const bystander = await startIdleProgram();
      await stopTree(program);
      expect(isProcessAlive(program.processId)).toBe(false);
      for (const processId of processIds.slice(1)) {
        expect(await isGoneWithin(processId, DESCENDANTS_GONE_WAIT_MS)).toBe(true);
      }
      expect(isProcessAlive(bystander.processId)).toBe(true);
      expect(isProcessAlive(process.pid)).toBe(true);
    },
    TREE_TEST_TIMEOUT_MS,
  );

  test('stops a running program and nothing else', async () => {
    const program = await startIdleProgram();
    await stopTree(program);
    expect(isProcessAlive(program.processId)).toBe(false);
    expect(isProcessAlive(process.pid)).toBe(true);
  });

  test('resolves for a program whose exit has come', async () => {
    const program = await startForTest(process.execPath, ['-e', '']);
    await exitCode(program.child);
    await expect(stopTree(program)).resolves.toBeUndefined();
  });

  test('resolves for a program killed a moment before', async () => {
    const program = await startIdleProgram();
    // Node has not seen the exit yet, so the id is still this program's.
    process.kill(program.processId, 'SIGKILL');
    await expect(stopTree(program)).resolves.toBeUndefined();
  });

  test('resolves for two stops of one program at once and for a third after them', async () => {
    const program = await startIdleProgram();
    await Promise.all([stopTree(program), stopTree(program)]);
    await expect(stopTree(program)).resolves.toBeUndefined();
    expect(isProcessAlive(program.processId)).toBe(false);
  });
});
