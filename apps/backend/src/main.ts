import { buildApp, escapedErrorAnswer } from './app.ts';
import { LOOPBACK_HOST, listenLoopback } from './system/listen.ts';
import { readLaunchLine } from './tools/launch-line.ts';
import { portLine } from './tools/port-line.ts';
import { watchProcessFaults } from './tools/process-faults.ts';
import type { LocalAddress } from './types/launch.ts';

// Installed before the entry's own code runs; the imports above are already evaluated, and a fault
// in them is Node's to report. Node's own report of a fault nothing caught prints every field of
// the error, a failed query's parameters among them, and exits with 1, the code of a backend that
// cannot start.
watchProcessFaults({
  source: process,
  journal: process.stderr,
  exit: (code) => process.exit(code),
});

// Standard output carries the port line and nothing else, because the shell reads the port from
// it; everything said for people goes to standard error, which the shell writes to its log.

async function start(): Promise<void> {
  const launch = await readLaunchLine(process.stdin);
  const local: LocalAddress = { token: launch.token, windowOrigin: launch.windowOrigin, port: 0 };
  const server = await listenLoopback(buildApp(local), escapedErrorAnswer(local));
  local.port = server.port;
  process.stderr.write(`backend: listening on ${LOOPBACK_HOST}:${server.port}\n`);
  process.stdout.write(portLine(server.port));
}

function failToStart(error: unknown): void {
  const reason = error instanceof Error ? error.message : String(error);
  // The exit waits until standard error has taken the line, or the shell's log could lose why.
  process.stderr.write(`backend: cannot start: ${reason}\n`, () => {
    process.exit(1);
  });
}

try {
  await start();
} catch (error) {
  failToStart(error);
}
