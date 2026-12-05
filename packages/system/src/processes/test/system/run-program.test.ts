import { constants } from 'node:os';
import { basename } from 'node:path';
import { describe, expect, test } from 'vitest';
import { lastLines, runProgram } from '../../system/run-program.ts';

// An urgent child is raised only once spawn has returned, and the child already runs by then, so
// it reads its priority again every 10 ms until it is high. Measured with the raise 500 ms late:
// a child that read it once printed 0 at 35 ms, one that read it again printed -14 at 538 ms.
const RAISE_POLL_MS = 10;
// How long the child reads before it prints what it has: a child never raised printed 0 after
// about 10 s.
const RAISE_WAIT_MS = 10_000;
// The test's own limit, past the child's whole wait.
const RAISE_TEST_TIMEOUT_MS = 2 * RAISE_WAIT_MS;

function runScript(script: string): Promise<string> {
  return runProgram(process.execPath, ['-e', script]);
}

describe('runProgram', () => {
  const nodeName = basename(process.execPath);

  test('stops a program that runs past its limit, and says it was cut off', async () => {
    const sleeping = runProgram(process.execPath, ['-e', 'setTimeout(() => {}, 10_000)'], 300);
    await expect(sleeping).rejects.toThrow('did not end within 300 ms and was cut off');
  });

  test('resolves with what the program wrote to both outputs', async () => {
    const output = await runScript(
      "process.stdout.write('to stdout\\n'); process.stderr.write('to stderr\\n')",
    );
    expect(output).toContain('to stdout');
    expect(output).toContain('to stderr');
  });

  test('rejects a failed program with its name, its exit code and its last lines', async () => {
    const run = runScript(
      "console.error('first reason'); console.error('second reason'); process.exit(3)",
    );
    await expect(run).rejects.toThrow(nodeName);
    await expect(run).rejects.toThrow(/\b3\b/);
    await expect(run).rejects.toThrow('first reason\nsecond reason');
  });

  test('says a failed program printed nothing when it did not', async () => {
    const run = runScript('process.exit(4)');
    await expect(run).rejects.toThrow(/\b4\b/);
    await expect(run).rejects.toThrow('printed nothing');
  });

  test('rejects a program that does not exist with its name and the words not found', async () => {
    const program = 'mythori-no-such-program';
    const run = runProgram(program, []);
    await expect(run).rejects.toThrow(program);
    await expect(run).rejects.toThrow('not found');
  });

  test('holds no standard input open, so a program reading it to the end finishes', async () => {
    const output = await runScript(
      "process.stdin.resume(); process.stdin.on('end', () => console.log('input ended'))",
    );
    expect(output).toContain('input ended');
  });

  test('runs an urgent program and resolves with its output', async () => {
    const script = "console.log('urgent output')";
    const output = await runProgram(process.execPath, ['-e', script], undefined, true);
    expect(output).toContain('urgent output');
  });

  test.runIf(process.platform === 'win32')(
    'runs an urgent program at high priority',
    {
      timeout: RAISE_TEST_TIMEOUT_MS,
    },
    async () => {
      const script = `
      const { constants, getPriority } = require('node:os');
      const deadline = Date.now() + ${RAISE_WAIT_MS};
      const look = () => {
        const priority = getPriority();
        if (priority === constants.priority.PRIORITY_HIGH || Date.now() >= deadline) {
          console.log(priority);
          return;
        }
        setTimeout(look, ${RAISE_POLL_MS});
      };
      look();
    `;
      const output = await runProgram(process.execPath, ['-e', script], undefined, true);
      expect(Number(output.trim())).toBe(constants.priority.PRIORITY_HIGH);
    },
  );

  test('rejects an urgent program that does not exist with the words not found', async () => {
    const run = runProgram('mythori-no-such-program', [], undefined, true);
    await expect(run).rejects.toThrow('not found');
  });

  test('stops an urgent program that runs past its limit, and says it was cut off', async () => {
    const script = 'setTimeout(() => {}, 10_000)';
    const sleeping = runProgram(process.execPath, ['-e', script], 300, true);
    await expect(sleeping).rejects.toThrow('did not end within 300 ms and was cut off');
  });
});

describe('lastLines', () => {
  test('gives the empty string for the empty string', () => {
    expect(lastLines('')).toBe('');
  });

  test('gives the empty string when every line is empty or blank', () => {
    expect(lastLines('\n  \n\t\r\n\n')).toBe('');
  });

  test('joins lines with a line feed and drops carriage returns', () => {
    expect(lastLines('first\r\nsecond\r\n')).toBe('first\nsecond');
  });

  test('keeps the last ten of twelve lines', () => {
    const lines = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`);
    expect(lastLines(lines.join('\n'))).toBe(lines.slice(2).join('\n'));
  });

  test('gives one line with no line break whole', () => {
    expect(lastLines('the only line')).toBe('the only line');
  });
});
