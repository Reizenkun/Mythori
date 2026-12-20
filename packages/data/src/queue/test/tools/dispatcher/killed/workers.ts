import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import type { Database } from '../../../../../database/index.ts';
import { reasonOf } from '../../../../../errors/index.ts';
import type { WorkerSetup } from '../../../../types/loop-worker.ts';

/** The workers the kill test starts, one after the other: the first, and one after each kill. */
export const WORKERS = ['worker-1', 'worker-2', 'worker-3', 'worker-4'] as const;

/** How long a worker may take to lead: Node's start from the sources, the database's opening, the lead. */
export const WORKER_LEAD_WAIT_MS = 60_000;

/** How long a worker may take to close after its kill: SIGKILL cannot be ignored. */
export const WORKER_EXIT_WAIT_MS = 30_000;

/** How long a worker may take to close after it was told to stop. */
export const WORKER_STOP_WAIT_MS = 60_000;

/** How long the sessions of a killed worker may take to end at the server. */
export const SESSIONS_GONE_WAIT_MS = 30_000;

const PROGRAM_PATH = fileURLToPath(new URL('./loop-worker.ts', import.meta.url));

// How often a poll reads.
const POLL_MS = 20;

// How much of a worker's stderr a message shows: its end.
const KEPT_CHARS = 8000;

const HIDDEN = '<hidden>';
const FAULT_PREFIX = 'fault ';

/** How a worker's process ended; with the error when it could not be spawned. */
interface Closed {
  code: number | null;
  signal: NodeJS.Signals | null;
  error?: Error;
}

/** A worker the helper started, with what it has printed so far. */
interface WorkerRun {
  name: string;
  child: ChildProcessWithoutNullStreams;
  /** What is hidden in whatever the helper gives out of the worker's output, in this order. */
  secrets: string[];
  /** Its stdout's lines, as printed. */
  lines: string[];
  /** Its stderr, whole, as printed. */
  stderr: string;
  /** What the child and its stdin reported as errors. */
  errors: Error[];
  /** Resolves when it has said `leading`. */
  led: PromiseWithResolvers<void>;
  /** Null until it has closed, or could not be spawned. */
  end: Closed | null;
  /** Resolves once it has closed, or could not be spawned; never rejects. */
  closed: Promise<Closed>;
}

/** Marks a wait that ran out. */
const LATE = Symbol('late');

// The workers started that have not closed.
const live = new Set<WorkerRun>();

/** The text with each secret of the worker hidden. */
function hidden(run: WorkerRun, text: string): string {
  let shown = text;
  for (const secret of run.secrets) {
    shown = shown.replaceAll(secret, HIDDEN);
  }
  return shown;
}

/** The end of the worker's stderr, its secrets hidden: hidden first, then cut. */
function stderrOf(run: WorkerRun): string {
  return hidden(run, run.stderr).slice(-KEPT_CHARS);
}

/**
 * What a message about the worker shows: its errors, its faults, which name the cause of most
 * failures, and its stderr. The faults are hidden first, then cut to their end, as the stderr.
 */
function told(run: WorkerRun): string {
  const errors = run.errors.map((error) => `\nerror: ${hidden(run, error.message)}`).join('');
  const faults = faultsOf(run).join('\n').slice(-KEPT_CHARS);
  const faultsTold = faults === '' ? '' : `\nfaults:\n${faults}`;
  return `${errors}${faultsTold}\nstderr:\n${stderrOf(run)}`;
}

/** How the worker ended, in words. */
function endOf(closed: Closed): string {
  return `code ${closed.code}, signal ${closed.signal}`;
}

/**
 * The promise's value, LATE when the time runs out first; rejects with the signal's reason when it
 * aborts first, and with the promise's error. Its timer and its listener are cleared either way.
 */
async function raced<T>(
  promise: Promise<T>,
  ms: number,
  signal?: AbortSignal,
): Promise<{ value: T } | typeof LATE> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const late = new Promise<typeof LATE>((resolve) => {
    timer = setTimeout(() => resolve(LATE), ms);
  });
  const abortion = new Promise<never>((_resolve, reject) => {
    if (signal === undefined) {
      return;
    }
    onAbort = () => reject(signal.reason);
    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
  try {
    return await Promise.race([promise.then((value) => ({ value })), late, abortion]);
  } finally {
    clearTimeout(timer);
    if (onAbort !== undefined) {
      signal?.removeEventListener('abort', onAbort);
    }
  }
}

/** The promise's value; rejects with the text late gives when the time runs out first. */
async function limited<T>(promise: Promise<T>, ms: number, late: () => string): Promise<T> {
  const outcome = await raced(promise, ms);
  if (outcome === LATE) {
    throw new Error(late());
  }
  return outcome.value;
}

/**
 * The address of the test database for a worker: its sessions carry the worker's name.
 * PostgreSQL cuts an application name at 63 bytes, and a cut name would match nothing: keep the
 * names short.
 */
export function connectionStringOf(db: Database, worker: string): string {
  // drizzle keeps the pool it was opened on as $client; the part's Database type leaves it out.
  const { options } = (db as Database & { $client: Pool }).$client;
  const { host, port, user, password, database } = options;
  if (host !== '127.0.0.1' || port === undefined || typeof password !== 'string') {
    throw new Error('the test database is not a server on 127.0.0.1 with a password');
  }
  const address = new URL('postgres://127.0.0.1/');
  address.username = user ?? '';
  address.password = password;
  address.port = String(port);
  address.pathname = database ?? '';
  address.searchParams.set('application_name', worker);
  return address.href;
}

/** The secrets of the setup to hide: the address first, then the password, plain and as encoded. */
function secretsOf(setup: WorkerSetup): string[] {
  const address = new URL(setup.connectionString);
  const secrets = [setup.connectionString, decodeURIComponent(address.password), address.password];
  return secrets.filter((secret) => secret !== '');
}

/** Reads the worker's output: stdout by lines, stderr whole. */
function listen(run: WorkerRun): void {
  const { child } = run;
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    run.stderr += chunk;
  });
  createInterface({ input: child.stdout }).on('line', (line) => {
    run.lines.push(line);
    if (line === 'leading') {
      run.led.resolve();
    }
  });
}

/**
 * The environment of this process without a PG* variable: pg fills a key the address leaves out
 * from its variable, and the test's own pool sets each such key so that it reads none of them.
 * Windows reads the names in any case.
 */
function withoutPostgresVariables(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('PG')),
  );
}

/**
 * Starts a worker with the setup, which reaches it on stdin alone. Kill it, stop it, or leave it
 * to killWorkers.
 */
export function startWorker(setup: WorkerSetup) {
  // Before the spawn: a worker is never left running untracked by a throw here.
  const secrets = secretsOf(setup);
  const child = spawn(process.execPath, [PROGRAM_PATH], {
    stdio: 'pipe',
    windowsHide: true,
    env: withoutPostgresVariables(),
  });
  const ended = Promise.withResolvers<Closed>();
  const run: WorkerRun = {
    name: setup.worker,
    child,
    secrets,
    lines: [],
    stderr: '',
    errors: [],
    led: Promise.withResolvers<void>(),
    end: null,
    closed: ended.promise,
  };
  live.add(run);
  const settle = (closed: Closed): void => {
    if (run.end !== null) {
      return;
    }
    run.end = closed;
    live.delete(run);
    ended.resolve(closed);
  };
  child.on('error', (error) => {
    run.errors.push(error);
    // No process id: the spawn failed, and no close may follow.
    if (child.pid === undefined) {
      settle({ code: null, signal: null, error });
    }
  });
  child.once('close', (code, signal) => settle({ code, signal }));
  // A failed spawn may have no streams: its error, a tick later, settles the run.
  if (child.pid === undefined) {
    return run;
  }
  // Kept, not thrown: the wait that follows fails by its cause, the worker's end.
  child.stdin.on('error', (error) => {
    run.errors.push(error);
  });
  listen(run);
  child.stdin.write(`${JSON.stringify(setup)}\n`);
  return run;
}

/**
 * Calls read every POLL_MS until it gives a value other than null, and gives that value. Each
 * reading and each rest is raced against the time left and the signal. Rejects at the limit, with
 * what it waited for; on the signal, with its reason; and with a reading's own error.
 */
export async function polled<T>(more: {
  read(): Promise<T | null>;
  what: string;
  limitMs: number;
  signal?: AbortSignal;
  last?(): string;
}): Promise<T> {
  // Copied at the call: a caller that changes its object while the poll waits does not change it.
  const { read, what, limitMs, signal, last } = more;
  const deadline = performance.now() + limitMs;
  const lateText = (isReadingOut: boolean): string => {
    const out = isReadingOut ? ': a reading had not answered' : '';
    const lastSeen = last === undefined ? '' : `; ${last()}`;
    return `${what} did not come within ${limitMs} ms${out}${lastSeen}`;
  };
  for (;;) {
    signal?.throwIfAborted();
    const reading = read();
    // A reading left out at the limit or the signal is not heard again.
    reading.catch(() => {});
    const outcome = await raced(reading, Math.max(deadline - performance.now(), 0), signal);
    if (outcome === LATE) {
      throw new Error(lateText(true));
    }
    if (outcome.value !== null) {
      return outcome.value;
    }
    const left = deadline - performance.now();
    if (left <= 0) {
      throw new Error(lateText(false));
    }
    // The rest is a race with nothing: it ends at its time, or at the signal.
    await raced(new Promise<never>(() => {}), Math.min(POLL_MS, left), signal);
  }
}

/**
 * The wait, with a signal that aborts when the worker closes meanwhile; the wait then rejects
 * with the worker's end. A worker already closed rejects at once. A wait that fails by itself, at
 * its limit or by a reading, rejects with what the worker has told so far added to its message.
 */
export async function whileAlive<T>(
  run: WorkerRun,
  what: string,
  wait: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const endedText = (closed: Closed): string =>
    `worker ${run.name} ended (${endOf(closed)}) while the test waited for ${what}${told(run)}`;
  if (run.end !== null) {
    throw new Error(endedText(run.end));
  }
  const abort = new AbortController();
  let isWaiting = true;
  let endedError: Error | null = null;
  const closedMeanwhile = new Promise<never>((_resolve, reject) => {
    void run.closed.then((closed) => {
      if (!isWaiting) {
        return;
      }
      endedError = new Error(endedText(closed));
      abort.abort(endedError);
      reject(endedError);
    });
  });
  try {
    return await Promise.race([wait(abort.signal), closedMeanwhile]);
  } catch (error) {
    // The worker's end already tells it.
    if (error === endedError) {
      throw error;
    }
    throw new Error(`${reasonOf(error)}${told(run)}`, { cause: error });
  } finally {
    isWaiting = false;
  }
}

/** Waits until the worker says it leads. */
export function leading(run: WorkerRun): Promise<void> {
  return whileAlive(run, 'its lead', async (signal) => {
    const outcome = await raced(run.led.promise, WORKER_LEAD_WAIT_MS, signal);
    if (outcome === LATE) {
      const late = `worker ${run.name} did not lead within ${WORKER_LEAD_WAIT_MS} ms`;
      // whileAlive adds what the worker has told.
      throw new Error(late);
    }
  });
}

/** Kills the worker and waits for it to close. Rejects when it had closed before the kill. */
export async function kill(run: WorkerRun): Promise<void> {
  // kill gives false when the process has already ended, though its close may still come.
  if (run.end !== null || !run.child.kill('SIGKILL')) {
    const end = run.end === null ? 'its process had ended' : endOf(run.end);
    throw new Error(`worker ${run.name} had ended before its kill (${end})${told(run)}`);
  }
  await limited(
    run.closed,
    WORKER_EXIT_WAIT_MS,
    () => `worker ${run.name} had not closed ${WORKER_EXIT_WAIT_MS} ms after its kill`,
  );
}

/** How many sessions of the worker's name the test database has. */
export async function sessionsOf(db: Database, worker: string): Promise<number> {
  const result = await db.execute<{ sessions: string }>(
    sql`select count(*) as sessions from pg_stat_activity where application_name = ${worker} and datname = current_database()`,
  );
  // node-postgres gives a bigint as text.
  return Number(result.rows[0]?.sessions);
}

/** Waits until the test database has no session of the worker's name. */
export async function sessionsGone(db: Database, worker: string): Promise<void> {
  let seen: number | null = null;
  await polled({
    read: async () => {
      seen = await sessionsOf(db, worker);
      return seen === 0 ? true : null;
    },
    what: `the end of the sessions of worker ${worker}`,
    limitMs: SESSIONS_GONE_WAIT_MS,
    last: () => `${seen} sessions were still seen`,
  });
}

/**
 * Tells the worker to stop and gives its exit code once it has closed. Past the stop's limit it
 * kills the worker, waits for its close, and rejects, naming which limit passed.
 */
export async function stopped(run: WorkerRun): Promise<number | null> {
  if (run.end !== null) {
    throw new Error(`worker ${run.name} had ended before its stop (${endOf(run.end)})${told(run)}`);
  }
  run.child.stdin.write('stop\n');
  const outcome = await raced(run.closed, WORKER_STOP_WAIT_MS);
  if (outcome !== LATE) {
    return outcome.value.code;
  }
  const late = `worker ${run.name} had not closed ${WORKER_STOP_WAIT_MS} ms after its stop`;
  run.child.kill('SIGKILL');
  await limited(
    run.closed,
    WORKER_EXIT_WAIT_MS,
    () => `${late}, nor ${WORKER_EXIT_WAIT_MS} ms after its kill${told(run)}`,
  );
  throw new Error(`${late}, and was killed${told(run)}`);
}

/**
 * For afterEach: kills every worker the helper started that has not closed, and waits for each to
 * close. Throws, naming the workers that did not.
 */
export async function killWorkers(): Promise<void> {
  const runs = [...live];
  for (const run of runs) {
    run.child.kill('SIGKILL');
  }
  const closes = await Promise.allSettled(
    runs.map((run) => limited(run.closed, WORKER_EXIT_WAIT_MS, () => run.name)),
  );
  const unclosed = runs.filter((_run, index) => closes[index]?.status === 'rejected');
  if (unclosed.length > 0) {
    const names = unclosed.map((run) => run.name).join(', ');
    throw new Error(`workers ${names} had not closed ${WORKER_EXIT_WAIT_MS} ms after their kill`);
  }
}

/** What the worker printed, its secrets hidden: its stdout's lines and the end of its stderr. */
export function outputOf(run: WorkerRun): { lines: string[]; stderr: string } {
  return { lines: run.lines.map((line) => hidden(run, line)), stderr: stderrOf(run) };
}

/** The faults the worker printed, its secrets hidden. */
export function faultsOf(run: WorkerRun): string[] {
  return outputOf(run).lines.filter((line) => line.startsWith(FAULT_PREFIX));
}
