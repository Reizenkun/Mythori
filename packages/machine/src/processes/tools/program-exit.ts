import type { ChildProcess } from 'node:child_process';

/** Whether Node has seen the program's own process end. Node learns it a moment after the process is gone. */
export function hasProgramEnded(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}
