import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import type { OpenDatabase } from '../../../../../database/index.ts';
import { openServerDatabase } from '../../../../../database/index.ts';
import { reasonOf } from '../../../../../errors/index.ts';
import type { EventStore } from '../../../../../events/index.ts';
import { EventHub } from '../../../../../events/index.ts';
import { createRunControl } from '../../../../../runs/index.ts';
import { createQueue } from '../../../../store/queue.ts';
import { startLoop } from '../../../../tools/dispatcher/loop.ts';
import { createRegistry } from '../../../../tools/registry.ts';
import type { Loop } from '../../../../types/dispatcher.ts';
import type { WorkerSetup } from '../../../../types/loop-worker.ts';
import { stubKind } from './write-stub.ts';

// A worker of the kill test, run by Node from its source: it reads its setup from the first line
// of stdin, leads the queue with the stand-in kind, and stops when it reads `stop`. Its stdout
// holds only the lines the test reads: `leading`, `stopped` and `fault <json>`; what went wrong
// goes to stderr. A parent that dies closes its stdin, and the worker exits at once, unless it
// has read a stop: then it goes on stopping, for up to STOP_HARD_LIMIT_MS.

// How often the worker looks whether it leads, and how long it looks, counted from when its
// database is open and its loop started. The test's own wait for the lead, 60 s, counts from the
// spawn: the worker's reason comes first only when Node's start and the database's opening took
// less than the other 30 s.
const LEAD_POLL_MS = 20;
const LEAD_POLL_LIMIT_MS = 30_000;

// How long a stop may take from when it is read: the start, when the stop came during it; the
// loop's stop, which the loop bounds at 20,000 + 10,000 + 10,000 ms; and the database's close,
// which gives up its wait for the connections after 2,000 ms.
const STOP_HARD_LIMIT_MS = 50_000;

const STDIN_ENDED = 1;
const FAILED = 2;
const NOT_LEADING = 3;

// A fixed text: the line itself, or the parser's message, which quotes it, holds the password.
const SETUP_UNREADABLE = 'the setup line could not be read';

/** What the start made, for the stop. */
interface Started {
  database: OpenDatabase;
  loop: Loop;
}

let isSetupRead = false;
let isStopRead = false;
let isExiting = false;
let starting: Promise<Started> | null = null;

/** Writes the text, then ends the process with the code in that write's callback. The first exit wins. */
function exitAfter(stream: NodeJS.WriteStream, text: string, code: number): void {
  if (isExiting) {
    return;
  }
  isExiting = true;
  stream.write(`${text}\n`, () => process.exit(code));
}

/** The setup the line holds, or null when it is not one. */
function setupOf(line: string): WorkerSetup | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return null;
  }
  const { connectionString, worker, atOnce } = parsed as Record<string, unknown>;
  if (typeof connectionString !== 'string' || typeof worker !== 'string') {
    return null;
  }
  return typeof atOnce === 'number' ? { connectionString, worker, atOnce } : null;
}

/** A store of events that only counts them: the worker reads none back. */
function countingStore(): EventStore {
  let count = 0;
  const readNothing = (): never => {
    throw new Error('the worker reads no events back');
  };
  return {
    insert: async () => {
      count += 1;
      return { id: count, createdAt: Date.now() };
    },
    page: readNothing,
    bounds: readNothing,
  };
}

/** Opens the database and starts the loop that leads the queue with the stand-in kind. */
async function start(setup: WorkerSetup): Promise<Started> {
  const database = await openServerDatabase(setup.connectionString, (text) => {
    process.stderr.write(text);
  });
  const queue = createQueue(database.db);
  const hub = new EventHub(countingStore());
  const control = createRunControl({ db: database.db, hub });
  const registry = createRegistry([stubKind((job) => 60 + (job.id % 8) * 20)]);
  const loop = startLoop({
    queue,
    control,
    registry,
    hub,
    limits: async () => ({ junior: setup.atOnce }),
    waiting: async () => [],
    worker: setup.worker,
    onFault: (fault) => {
      const { where, message, jobId } = fault;
      process.stdout.write(`fault ${JSON.stringify({ where, message, jobId })}\n`);
    },
    timing: { leadRetryMs: 100, lookAgainMs: 200, drainLimitMs: 20_000 },
  });
  return { database, loop };
}

/** Says `leading` once the loop leads; ends the worker when it does not lead in time. */
async function untilLeading(loop: Loop): Promise<void> {
  const deadline = performance.now() + LEAD_POLL_LIMIT_MS;
  while (!loop.isLeading()) {
    if (isStopRead) {
      return;
    }
    if (performance.now() >= deadline) {
      exitAfter(
        process.stderr,
        `the worker did not lead within ${LEAD_POLL_LIMIT_MS} ms`,
        NOT_LEADING,
      );
      return;
    }
    await delay(LEAD_POLL_MS);
  }
  if (!isStopRead) {
    process.stdout.write('leading\n');
  }
}

/** Starts the worker; a start that fails ends it with the reason. */
function begin(setup: WorkerSetup): Promise<Started> {
  const started = start(setup);
  started.then(
    ({ loop }) => untilLeading(loop),
    (error: unknown) => {
      exitAfter(process.stderr, `the worker could not start: ${reasonOf(error)}`, FAILED);
    },
  );
  return started;
}

/**
 * Stops the worker once its start has ended: the loop, then the database. It says `stopped` and
 * exits 0, or ends with the reason when the stop failed or did not end in time.
 */
function stop(started: Promise<Started>): void {
  isStopRead = true;
  let awaited = 'the start';
  const hardLimit = setTimeout(() => {
    const late = `the stop had not ended ${STOP_HARD_LIMIT_MS} ms after it was read: it awaited ${awaited}`;
    exitAfter(process.stderr, late, FAILED);
  }, STOP_HARD_LIMIT_MS);
  const stopping = async (): Promise<void> => {
    const { database, loop } = await started;
    awaited = "the loop's stop";
    await loop.stop();
    awaited = "the database's close";
    await database.close();
  };
  stopping().then(
    () => {
      clearTimeout(hardLimit);
      exitAfter(process.stdout, 'stopped', 0);
    },
    (error: unknown) => {
      clearTimeout(hardLimit);
      exitAfter(process.stderr, `the stop failed: ${reasonOf(error)}`, FAILED);
    },
  );
}

const lines = createInterface({ input: process.stdin });
lines.on('close', () => {
  if (!isStopRead) {
    process.exit(STDIN_ENDED);
  }
});
lines.on('line', (line) => {
  if (!isSetupRead) {
    isSetupRead = true;
    const setup = setupOf(line);
    if (setup === null) {
      exitAfter(process.stderr, SETUP_UNREADABLE, FAILED);
      return;
    }
    starting = begin(setup);
    return;
  }
  if (line === 'stop' && !isStopRead && starting !== null) {
    stop(starting);
  }
});
