// A process tree that grows while it is being killed: starts a child every 10 ms until it is
// killed itself, and writes each child's id, one to a line, to the file it is given. Each
// child lives about 20 s, detached, with no outputs, and is not waited for. Off Windows the
// child carries the mark it is given in its command line, so a test can tell it from any other
// process that got its id.
import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { windowsSystemProgram } from '../../tools/run-program.ts';

const CHILD_EVERY_MS = 10;
const CHILD_LIFE_SECONDS = '20';

const idsFile = process.argv[2];
const mark = process.argv[3];
if (idsFile === undefined || mark === undefined) {
  throw new Error('start-children needs the file to write the ids of its children to, and a mark');
}
const isWindows = process.platform === 'win32';
const program = isWindows ? windowsSystemProgram('PING.EXE') : 'sleep';
const args = isWindows
  ? ['-n', CHILD_LIFE_SECONDS, '127.0.0.1']
  : [`${CHILD_LIFE_SECONDS}.${mark}`];

function startChild(file: string): void {
  const child = spawn(program, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  if (child.pid !== undefined) {
    appendFileSync(file, `${child.pid}\n`);
  }
}

setInterval(() => {
  startChild(idsFile);
}, CHILD_EVERY_MS);
