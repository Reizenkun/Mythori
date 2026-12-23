import { parentPort, workerData } from 'node:worker_threads';

// A thread that a test starts in the place of the reader: it says that it runs, and then does
// what its mode names.

const IDLE_TICK_MS = 1000;

parentPort?.postMessage({ started: true });

switch (workerData as string) {
  case 'throw':
    throw new RangeError('refused on purpose');
  case 'exit':
    process.exit(3);
    break;
  case 'odd_message':
    parentPort?.postMessage({ kind: 'another' });
    break;
  case 'idle':
    setInterval(() => undefined, IDLE_TICK_MS);
    break;
}
