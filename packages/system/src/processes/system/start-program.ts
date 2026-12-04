import { type ChildProcessByStdio, spawn } from 'node:child_process';
import type { Readable } from 'node:stream';
import type { StartedProgram } from '../types/processes.ts';

/** Starts a program with its two outputs piped; resolves once its process exists. */
export function startProgram(program: string, args: readonly string[]): Promise<StartedProgram> {
  return new Promise((resolve, reject) => {
    const fail = (error: Error): void => {
      reject(new Error(`could not start ${program}: ${error.message}`, { cause: error }));
    };
    let child: ChildProcessByStdio<null, Readable, Readable>;
    try {
      child = spawn(program, [...args], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        // Elsewhere than on Windows the program leads a process group of its own: the group
        // is what a stop signals, so it reaches every process the program started.
        detached: process.platform !== 'win32',
      });
    } catch (error) {
      fail(error as Error);
      return;
    }
    child.once('error', fail);
    child.once('spawn', () => {
      // An error after the start is the caller's: a listener left here would swallow it.
      child.off('error', fail);
      // Node knows the process id by the time it reports the start.
      resolve({ processId: child.pid as number, child });
    });
  });
}
