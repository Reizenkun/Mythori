import { spawn } from 'node:child_process';
import { constants, setPriority } from 'node:os';
import { basename, join } from 'node:path';

/** How many lines of a failed program's output its error carries: the reason is at the end. */
export const REASON_LINES = 10;

/** The path of a program that lies under System32; an error when SystemRoot is not set. */
export function windowsSystemProgram(relativePath: string): string {
  const systemRoot = process.env.SystemRoot;
  if (systemRoot === undefined) {
    throw new Error(`SystemRoot is not set, so ${relativePath} cannot be found`);
  }
  return join(systemRoot, 'System32', relativePath);
}

/** The last non-blank lines of a program's output, without carriage returns. */
export function lastLines(text: string): string {
  const lines: string[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trimEnd();
    if (trimmed !== '') {
      lines.push(trimmed);
    }
  }
  return lines.slice(-REASON_LINES).join('\n');
}

export function startError(program: string, error: NodeJS.ErrnoException): Error {
  const isMissing = error.code === 'ENOENT';
  const reason = isMissing ? 'not found' : error.message;
  return new Error(`could not start ${program}: ${reason}`, { cause: error });
}

export function exitError(program: string, ending: string, output: string): Error {
  const reason = lastLines(output);
  const name = basename(program);
  if (reason === '') {
    return new Error(`${name} ${ending} and printed nothing`);
  }
  return new Error(`${name} ${ending}:\n${reason}`);
}

export function reasonText(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

/**
 * Raises a started program to high priority. A refused raise is no error: the program runs on at
 * the priority it was given, only slower on a busy machine; an ordinary user on Linux is refused.
 */
function raisePriority(processId: number): void {
  try {
    setPriority(processId, constants.priority.PRIORITY_HIGH);
  } catch {
    // The program keeps the priority it was given.
  }
}

/**
 * Runs a program to its end; resolves with its output, rejects with the reason it failed. With
 * a limit, a program still running after it is cut off, and rejects saying so. An urgent program
 * runs at high priority, so that busy processors do not hold it back.
 */
export function runProgram(
  program: string,
  args: readonly string[],
  timeoutMs?: number,
  isUrgent = false,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      timeout: timeoutMs,
    });
    // A program that did not start has no id; the error below says why.
    const processId = child.pid;
    if (isUrgent && processId !== undefined) {
      raisePriority(processId);
    }
    let output = '';
    const collect = (chunk: string): void => {
      output += chunk;
    };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('error', (error) => {
      reject(startError(program, error));
    });
    child.on('close', (code, signal) => {
      if (code === 0) {
        resolve(output);
        return;
      }
      // Only the limit kills the child: nothing else here holds it.
      const isCutOff = timeoutMs !== undefined && child.killed;
      if (isCutOff) {
        reject(exitError(program, `did not end within ${timeoutMs} ms and was cut off`, output));
        return;
      }
      const ending = code === null ? `was stopped by ${signal}` : `exited with code ${code}`;
      reject(exitError(program, ending, output));
    });
  });
}
