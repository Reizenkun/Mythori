import { afterEach, describe, expect, test } from 'vitest';
import { isProcessAlive } from '../../tools/process-alive.ts';
import { stopTree } from '../../tools/stop-tree.ts';
import { exitCode } from '../program-output.ts';
import { startForTest, startIdleProgram, stopStartedPrograms } from '../started-programs.ts';

afterEach(stopStartedPrograms);

describe('stopTree', () => {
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
