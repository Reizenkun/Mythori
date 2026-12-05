import { afterEach, describe, expect, test } from 'vitest';
import { isGroupAlive, isProcessAlive } from '../../system/process-alive.ts';
import { exitCode } from '../program-output.ts';
import { startForTest, startIdleProgram, stopStartedPrograms } from '../started-programs.ts';

const HAS_PROCESS_GROUPS = process.platform !== 'win32';

afterEach(stopStartedPrograms);

describe('isProcessAlive', () => {
  test('finds this process alive', () => {
    expect(isProcessAlive(process.pid)).toBe(true);
  });

  test('finds a started program alive', async () => {
    const program = await startIdleProgram();
    expect(isProcessAlive(program.processId)).toBe(true);
  });

  test('finds a program whose exit came not alive', async () => {
    const program = await startForTest(process.execPath, ['-e', '']);
    await exitCode(program.child);
    expect(isProcessAlive(program.processId)).toBe(false);
  });
});

describe('isGroupAlive', () => {
  test.runIf(HAS_PROCESS_GROUPS)('finds the group of a running program alive', async () => {
    const program = await startIdleProgram();
    expect(isGroupAlive(program.processId)).toBe(true);
  });

  test.runIf(HAS_PROCESS_GROUPS)('finds the group of an ended program not alive', async () => {
    const program = await startForTest(process.execPath, ['-e', '']);
    await exitCode(program.child);
    expect(isGroupAlive(program.processId)).toBe(false);
  });
});
