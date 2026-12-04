import { afterEach, describe, expect, test } from 'vitest';
import { startProgram } from '../../system/start-program.ts';
import { exitCode, firstLine } from '../program-output.ts';
import { startForTest, startIdleProgram, stopStartedPrograms } from '../started-programs.ts';

afterEach(stopStartedPrograms);

describe('startProgram', () => {
  test('gives the id of the program it started and lets its output be read', async () => {
    const program = await startForTest(process.execPath, ['-e', 'console.log(process.pid)']);
    expect(await firstLine(program.child.stdout)).toBe(String(program.processId));
    expect(await exitCode(program.child)).toBe(0);
  });

  test('rejects a program that does not exist, naming it', async () => {
    const name = 'mythori-no-such-program';
    const start = startProgram(name, []);
    await expect(start).rejects.toThrow('could not start');
    await expect(start).rejects.toThrow(name);
  });

  test('rejects an argument the system cannot pass', async () => {
    await expect(startProgram(process.execPath, ['a\0b'])).rejects.toThrow('could not start');
  });

  test('leaves the errors that come after the start to the caller', async () => {
    const program = await startIdleProgram();
    expect(program.child.listenerCount('error')).toBe(0);
  });
});
