// A process tree that grows while it is being killed: starts a child every 10 ms, up to the most
// children it is given, and writes each child's id, one to a line, to the file it is given. It
// ends by itself when the life it is given is over, unless it is killed first. Each child lives
// about 20 s, detached, with no outputs, and is not waited for. Off Windows the child carries the
// mark it is given in its command line, so a test can tell it from any other process that got
// its id.
import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { windowsSystemProgram } from '../../system/run-program.ts';

const CHILD_EVERY_MS = 10;
const CHILD_LIFE_SECONDS = '20';

/** The argument at `index` as a positive whole number; `what` names it in the error. */
function positiveInteger(index: number, what: string): number {
  const text = process.argv[index];
  const value = Number(text);
  const isPositiveInteger = Number.isSafeInteger(value) && value > 0;
  if (!isPositiveInteger) {
    throw new Error(`start-children needs ${what}, a positive whole number, not ${text}`);
  }
  return value;
}

const idsFile = process.argv[2];
const mark = process.argv[3];
if (idsFile === undefined || mark === undefined) {
  throw new Error('start-children needs the file to write the ids of its children to, and a mark');
}
const mostChildren = positiveInteger(4, 'the most children it starts');
const lifeMs = positiveInteger(5, 'its life in ms');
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

// Keeps the root alive after its last child, and ends it.
setTimeout(() => process.exit(0), lifeMs);

let startAttempts = 0;
const starting = setInterval(() => {
  startAttempts += 1;
  startChild(idsFile);
  if (startAttempts >= mostChildren) {
    clearInterval(starting);
  }
}, CHILD_EVERY_MS);
