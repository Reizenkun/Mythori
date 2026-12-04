import { afterEach, describe, expect, test } from 'vitest';
import { hasProgramEnded } from '../../system/program-exit.ts';
import { exitCode } from '../program-output.ts';
import { startForTest, startIdleProgram, stopStartedPrograms } from '../started-programs.ts';

afterEach(stopStartedPrograms);

describe('hasProgramEnded', () => {
  test('says no for a running program', async () => {
    const program = await startIdleProgram();
    expect(hasProgramEnded(program.child)).toBe(false);
  });

  test('says yes for a program whose exit came', async () => {
    const program = await startForTest(process.execPath, ['-e', '']);
    await exitCode(program.child);
    expect(hasProgramEnded(program.child)).toBe(true);
  });

  test('says yes for a program ended by a kill, once its exit came', async () => {
    const program = await startIdleProgram();
    process.kill(program.processId, 'SIGKILL');
    await exitCode(program.child);
    expect(hasProgramEnded(program.child)).toBe(true);
  });
});
