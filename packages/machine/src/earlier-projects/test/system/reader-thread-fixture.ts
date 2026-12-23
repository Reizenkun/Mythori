import { parentPort, workerData } from 'node:worker_threads';

// A thread that a test starts in the place of the reader: it says that it runs, and then does
// what its mode names.

const IDLE_TICK_MS = 1000;
// Longer than the test waits for the thread's end, so a thread that ended by itself is told apart.
const BLOCKED_MS = 60_000;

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
  case 'blocked':
    // Synchronous, as a query is, and without work for the processor.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, BLOCKED_MS);
    break;
  case 'answer_and_idle':
    parentPort?.postMessage({ kind: 'read' });
    setInterval(() => undefined, IDLE_TICK_MS);
    break;
  case 'idle':
    setInterval(() => undefined, IDLE_TICK_MS);
    break;
}
