// A tree of processes for the tests: `node tree-program.ts <levels>`. Each level starts the
// next, the last prints its own id, and every level above prints its own id before the line
// it received, so the root prints the ids of the whole tree from the root down.
import { spawn } from 'node:child_process';
import { firstLine } from './program-output.ts';

// Every process ends by itself, so a test that fails to stop the tree leaves nothing for long.
const LIFETIME_MS = 30_000;

const levels = Number(process.argv[2]);
// Any other value would never reach the last level, and each level would start the next
// without end.
const isWholeLevelCount = Number.isInteger(levels) && levels >= 1;
if (!isWholeLevelCount) {
  console.error(`the number of levels must be a whole number of 1 or more: ${process.argv[2]}`);
  process.exit(1);
}
setTimeout(() => {
  process.exit(0);
}, LIFETIME_MS);

if (levels <= 1) {
  console.log(String(process.pid));
} else {
  const child = spawn(process.execPath, [import.meta.filename, String(levels - 1)], {
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
    // Without this the tests could not see what a stop does. Measured on Windows: Node ends
    // its own children that are not detached when it ends, so killing the root alone left all
    // three dead; detached children outlive their parent, and taskkill still finds them.
    // Elsewhere a detached child would leave the process group.
    detached: process.platform === 'win32',
  });
  const line = await firstLine(child.stdout);
  console.log(`${process.pid} ${line}`);
}
