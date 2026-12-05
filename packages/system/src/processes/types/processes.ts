import type { ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';

/** A program started by startProgram; the only thing stopTree accepts. */
export interface StartedProgram {
  /** The id of the program's own process; elsewhere than on Windows also the id of the process group it leads. */
  readonly processId: number;
  /** Node's handle: stdout and stderr to read (an unread pipe stops the program once it is full) and the 'exit' event. */
  readonly child: ChildProcessByStdio<null, Readable, Readable>;
}
