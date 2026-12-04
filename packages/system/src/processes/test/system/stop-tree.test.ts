import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { isProcessAlive } from '../../system/process-alive.ts';
import { hasProgramEnded } from '../../system/program-exit.ts';
import { stopTree } from '../../system/stop-tree.ts';
import { exitCode } from '../program-output.ts';
import { startTree, TREE_TEST_TIMEOUT_MS } from '../start-tree.ts';
import { startForTest, startIdleProgram, stopStartedPrograms } from '../started-programs.ts';

// On Windows the stop waits for the program's own process only; the descendants the same
// taskkill ended may take a moment longer to be gone. Elsewhere the whole group was waited for.
const DESCENDANTS_GONE_WAIT_MS = process.platform === 'win32' ? 2_000 : 0;
const DESCENDANTS_POLL_MS = 20;
const IS_WINDOWS = process.platform === 'win32';

// Counts the programs the stop starts, taskkill among them; every start still runs.
vi.mock('node:child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:child_process')>();
  return { ...original, spawn: vi.fn(original.spawn) };
});

// While set, the stop's look at the process group finds it alive, so a stop stays in its wait
// after Node has seen the program's own process end.
const groupLook = vi.hoisted(() => ({ isHeldAlive: false }));

vi.mock('../../system/process-alive.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../system/process-alive.ts')>();
  return {
    ...original,
    isGroupAlive: (groupId: number): boolean =>
      groupLook.isHeldAlive || original.isGroupAlive(groupId),
  };
});

function taskkillRuns(): number {
  const programs = vi.mocked(spawn).mock.calls.map((call) => String(call[0]));
  return programs.filter((program) => program.endsWith('taskkill.exe')).length;
}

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

beforeEach(() => {
  vi.mocked(spawn).mockClear();
});

afterEach(async () => {
  groupLook.isHeldAlive = false;
  await stopStartedPrograms();
});

describe('stopTree', () => {
  test(
    'stops a tree of three processes whole and leaves a bystander alive',
    async () => {
      const { program, processIds } = await startTree(3);
      const bystander = await startIdleProgram();
      await stopTree(program);
      expect(isProcessAlive(program.processId)).toBe(false);
      expect(hasProgramEnded(program.child)).toBe(true);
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
    expect(hasProgramEnded(program.child)).toBe(true);
    expect(isProcessAlive(process.pid)).toBe(true);
  });

  test('resolves for a program whose exit has come', async () => {
    const program = await startForTest(process.execPath, ['-e', '']);
    await exitCode(program.child);
    await expect(stopTree(program)).resolves.toBeUndefined();
  });

  test('resolves for a program killed a moment before', async () => {
    const program = await startIdleProgram();
    process.kill(program.processId, 'SIGKILL');
    await expect(stopTree(program)).resolves.toBeUndefined();
  });

  test('resolves for two stops of one program at once and for a third after them', async () => {
    const program = await startIdleProgram();
    const first = stopTree(program);
    const second = stopTree(program);
    expect(second).toBe(first);
    await Promise.all([first, second]);
    await expect(stopTree(program)).resolves.toBeUndefined();
    expect(isProcessAlive(program.processId)).toBe(false);
  });

  test.runIf(!IS_WINDOWS)(
    'gives a second stop the first one while that one still waits for the group',
    async () => {
      const program = await startIdleProgram();
      groupLook.isHeldAlive = true;
      const first = stopTree(program);
      await exitCode(program.child);
      const second = stopTree(program);
      expect(second).toBe(first);
      groupLook.isHeldAlive = false;
      await expect(first).resolves.toBeUndefined();
    },
  );

  test.runIf(IS_WINDOWS)('runs no taskkill for a program killed a moment before', async () => {
    const program = await startIdleProgram();
    process.kill(program.processId, 'SIGKILL');
    await stopTree(program);
    expect(taskkillRuns()).toBe(0);
  });

  test.runIf(IS_WINDOWS)(
    'runs taskkill once for two stops of one program at once and a third after them',
    async () => {
      const program = await startIdleProgram();
      await Promise.all([stopTree(program), stopTree(program)]);
      await stopTree(program);
      expect(taskkillRuns()).toBe(1);
    },
  );
});
