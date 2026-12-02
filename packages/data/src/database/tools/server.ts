import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import type {
  PostgresPrograms,
  PostmasterFile,
  RunningServer,
  ServerSetup,
  ServerStart,
} from '../types/database.ts';
import { findFreePort } from './free-port.ts';
import { KILL_DEADLINE_MS, killTree, plainWholeNumber } from './kill-tree.ts';
import { exitError, runProgram, startError } from './run-program.ts';

/** How much of PostgreSQL's last output a failed start keeps for its error. */
const LOG_TAIL_CHARS = 8_000;
const READY_POLL_MS = 10;
// A start gives up on silence, not on its total time: crash recovery may need longer than any
// fixed limit, and killing it makes the next start begin the same recovery again. A recovering
// PostgreSQL reports its progress every 10 s, so a server silent for a minute has hung.
const START_SILENCE_MS = 60_000;
const MS_PER_SECOND = 1000;
const PORT_ATTEMPTS = 3;
// With one listen address PostgreSQL ends every failure to open its socket with this FATAL
// line: a port in use, a port the system refuses, an address it cannot resolve. Our clusters
// are made with --locale=C, so the line is English; a cluster with messages in another
// language gets no retry and fails with its reason.
const BIND_FAILURE_MARK = 'could not create any TCP/IP sockets';
// Measured on Windows: the outputs of a server that exited ended 0 ms after its exit.
const OUTPUT_DRAIN_MS = 500;
const POSTMASTER_FILE = 'postmaster.pid';
const START_TIME_LINE_INDEX = 2;
const STATUS_LINE_INDEX = 7;
const READY_STATUS = 'ready';
// pg_ctl's own rule for waiting on a start: a file older than the spawn is a server that had
// the same process id before. Two seconds allow for the server's clock and ours to differ;
// measured on Windows, the file's start minus the second before the spawn was 0 or 1.
const START_TIME_SLOP_SECONDS = 2;
// pg_ctl's own default wait (DEFAULT_WAIT 60 in pg_ctl.c): an orderly stop is given up only where
// a plain `pg_ctl stop -m fast -w` would itself have reported failure. pg_ctl counts this wait as
// sleeps, not by the clock, so it lasts longer than its seconds; see PG_CTL_SLEEP_STRETCH.
const STOP_FAST_SECONDS = 60;
// PostgreSQL itself kills children that ignore an immediate stop after 5 s
// (SIGKILL_CHILDREN_AFTER_SECS), so a wait of 5 s was on the edge.
const STOP_IMMEDIATE_SECONDS = 10;
// pg_ctl waits as sleeps of 100 ms, each with a look at postmaster.pid, and on Windows a sleep
// lasts to the next 15.6 ms tick of the timer: measured, 50 of them took 5,469 ms, so a wait of
// 60 s runs to about 65.6 s, 1.16 times its seconds. The limit stretches the wait by more, so
// that pg_ctl's own verdict on a slow stop comes before the limit does.
const PG_CTL_SLEEP_STRETCH = 1.2;
// Above the stretched wait, for pg_ctl's start and its work between sleeps. A pg_ctl that hangs
// before its wait begins (a file it cannot open, a child that does not end) is cut off then, as
// a failed rung.
const PG_CTL_MARGIN_MS = 5_000;
// A read of the lock file can fail for a moment while the server rewrites it; one failure must
// not decide that the server cannot be stopped in order.
const LOCK_READ_ATTEMPTS = 5;
const LOCK_READ_RETRY_MS = 100;
const STOPPED_IN_ORDER = 'was stopped in order';
const ENDED_ON_ITS_OWN = 'ended on its own';
const STOP_RUNGS = [
  { mode: 'fast', seconds: STOP_FAST_SECONDS, ending: STOPPED_IN_ORDER },
  { mode: 'immediate', seconds: STOP_IMMEDIATE_SECONDS, ending: 'was stopped at once' },
] as const;

/** The limit of a pg_ctl stop that waits this many seconds by its own count. */
function pgCtlLimitMs(waitSeconds: number): number {
  return Math.ceil(waitSeconds * MS_PER_SECOND * PG_CTL_SLEEP_STRETCH) + PG_CTL_MARGIN_MS;
}

/** The longest a start or a stop waits by itself before it gives up and says why. */
export const SERVER_PATIENCE_MS =
  START_SILENCE_MS +
  pgCtlLimitMs(STOP_FAST_SECONDS) +
  pgCtlLimitMs(STOP_IMMEDIATE_SECONDS) +
  KILL_DEADLINE_MS;

/** Whom the lock file names: this server, another one or none, or it could not be read. */
type LockHolder =
  | { kind: 'this server' }
  | { kind: 'another or none' }
  | { kind: 'unreadable'; error: unknown };

/** How a stop brought the server down, and why the orderly stop did not, if it did not. */
interface ServerStop {
  ending: string;
  reason: unknown;
}

/** A spawned server before it is ready: its process, how it ended, if it did, and its output. */
interface ServerProcess {
  child: ChildProcessByStdio<null, Readable, Readable>;
  /** Date.now() just before the spawn. */
  spawnedAtMs: number;
  exited: Promise<void>;
  outputsEnded: Promise<void>;
  isRunning(): boolean;
  exitSeenAtMs(): number | null;
  ending(): string | null;
  startFailure(): Error | null;
  tail(): string;
  /** When the server last printed, by performance.now(); the spawn counts as its first output. */
  lastOutputAt(): number;
}

/** What postmaster.pid says, or null when its first line is not a process id. */
export function parsePostmasterFile(text: string): PostmasterFile | null {
  const lines = text.split('\n');
  const processId = plainWholeNumber(lines[0]);
  if (processId === null || processId <= 0) {
    return null;
  }
  const startedAtSeconds = plainWholeNumber(lines[START_TIME_LINE_INDEX]);
  const status = (lines[STATUS_LINE_INDEX] ?? '').trim();
  return { processId, startedAtSeconds, status };
}

/** The cluster's postmaster.pid, or null when there is none. */
export async function readPostmasterFile(clusterFolder: string): Promise<PostmasterFile | null> {
  let text: string;
  try {
    text = await readFile(join(clusterFolder, POSTMASTER_FILE), 'utf8');
  } catch (error) {
    const isMissing = (error as NodeJS.ErrnoException).code === 'ENOENT';
    if (isMissing) {
      return null;
    }
    throw error;
  }
  return parsePostmasterFile(text);
}

/** Whether the file says the server with this process id, started since the spawn, accepts connections. */
export function isReady(
  file: PostmasterFile | null,
  processId: number,
  spawnedAtSeconds: number,
): boolean {
  if (file === null || file.startedAtSeconds === null) {
    return false;
  }
  const isOurProcess = file.processId === processId;
  const isSinceSpawn = file.startedAtSeconds >= spawnedAtSeconds - START_TIME_SLOP_SECONDS;
  return isOurProcess && isSinceSpawn && file.status === READY_STATUS;
}

function spawnServer(start: ServerStart): ServerProcess {
  const args = ['-D', start.clusterFolder, '-p', String(start.port)];
  args.push('-c', 'listen_addresses=127.0.0.1', '-c', 'unix_socket_directories=');
  const spawnedAtMs = Date.now();
  let lastOutputAt = performance.now();
  const child = spawn(start.programs.postgres, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let isRunning = true;
  let exitSeenAtMs: number | null = null;
  let ending: string | null = null;
  let startFailure: Error | null = null;
  let tail = '';
  const collect = (chunk: string): void => {
    lastOutputAt = performance.now();
    start.onLog(chunk);
    tail = (tail + chunk).slice(-LOG_TAIL_CHARS);
  };
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  child.on('error', (error) => {
    isRunning = false;
    startFailure = startError(start.programs.postgres, error);
  });
  const exited = new Promise<void>((resolve) => {
    child.on('exit', (code, signal) => {
      isRunning = false;
      exitSeenAtMs = Date.now();
      ending = code === null ? `was stopped by ${signal}` : `exited with code ${code}`;
      resolve();
    });
  });
  const outputsEnded = new Promise<void>((resolve) => {
    child.on('close', () => {
      resolve();
    });
  });
  return {
    child,
    spawnedAtMs,
    exited,
    outputsEnded,
    isRunning: () => isRunning,
    exitSeenAtMs: () => exitSeenAtMs,
    ending: () => ending,
    startFailure: () => startFailure,
    tail: () => tail,
    lastOutputAt: () => lastOutputAt,
  };
}

function runningServer(
  start: ServerStart,
  server: ServerProcess,
  processId: number,
): RunningServer {
  return {
    processId,
    port: start.port,
    clusterFolder: start.clusterFolder,
    spawnedAtMs: server.spawnedAtMs,
    exited: server.exited,
    isRunning: server.isRunning,
    exitSeenAtMs: server.exitSeenAtMs,
  };
}

/** Brings down a server that stayed silent, and says why the start gave up on it. */
async function silenceError(
  start: ServerStart,
  server: ServerProcess,
  processId: number,
  lastReadError: unknown,
): Promise<Error> {
  const silenceMs = start.startSilenceMs ?? START_SILENCE_MS;
  const parts = [`postgres was not ready and printed nothing for ${silenceMs / MS_PER_SECOND} s`];
  try {
    const stop = await bringDown(start.programs, runningServer(start, server, processId));
    parts.push(`it ${stop.ending}`);
    if (stop.reason !== null) {
      parts.push(`the orderly stop failed: ${reasonText(stop.reason)}`);
    }
  } catch (error) {
    // The silence, the read error and the output stay: they say why it was brought down.
    parts.push(`it could not be brought down: ${reasonText(error)}`);
  }
  if (lastReadError !== null) {
    parts.push(`the last read of its lock file failed: ${reasonText(lastReadError)}`);
  }
  const output = server.tail();
  const ending = output === '' ? '; it printed nothing' : `; what it printed:\n${output}`;
  return new Error(`${parts.join('; ')}${ending}`);
}

async function waitUntilReady(start: ServerStart, server: ServerProcess): Promise<number> {
  const silenceMs = start.startSilenceMs ?? START_SILENCE_MS;
  let lastReadError: unknown = null;
  for (;;) {
    const failure = server.startFailure();
    if (failure !== null) {
      throw failure;
    }
    const ending = server.ending();
    if (ending !== null) {
      await Promise.race([server.outputsEnded, delay(OUTPUT_DRAIN_MS)]);
      throw exitError(start.programs.postgres, `${ending} before it was ready`, server.tail());
    }
    const processId = server.child.pid;
    let file: PostmasterFile | null = null;
    try {
      file = await readPostmasterFile(start.clusterFolder);
      // A read that got through puts right the one that failed before; only a failure that
      // lasts says something about the start.
      lastReadError = null;
    } catch (error) {
      // The server may be rewriting the file at this moment; measured, 92 reads during starts
      // met no such error. It is kept for the error of a start that gives up.
      lastReadError = error;
    }
    // A server that ended during the read is neither ready, whatever the file said before, nor
    // silent; the next turn reports how it ended.
    const hasEndedSince = server.startFailure() !== null || server.ending() !== null;
    if (hasEndedSince) {
      continue;
    }
    const spawnedAtSeconds = Math.floor(server.spawnedAtMs / MS_PER_SECOND);
    if (processId !== undefined && isReady(file, processId, spawnedAtSeconds)) {
      return processId;
    }
    const isSilent = performance.now() - server.lastOutputAt() > silenceMs;
    if (processId !== undefined && isSilent) {
      throw await silenceError(start, server, processId, lastReadError);
    }
    await delay(READY_POLL_MS);
  }
}

/** Starts the server as a child process and resolves when it accepts connections. */
export async function startServer(start: ServerStart): Promise<RunningServer> {
  const server = spawnServer(start);
  const processId = await waitUntilReady(start, server);
  return runningServer(start, server, processId);
}

function isBindFailure(error: unknown): boolean {
  return error instanceof Error && error.message.includes(BIND_FAILURE_MARK);
}

/**
 * Starts the server on a port chosen for it. Another process can take a free port before
 * postgres binds it, so a start that cannot bind its port is tried again on a new one.
 */
export async function startServerOnFreePort(
  setup: ServerSetup,
  choosePort: () => Promise<number> = findFreePort,
): Promise<RunningServer> {
  for (let attempt = 1; ; attempt++) {
    const port = await choosePort();
    try {
      return await startServer({ ...setup, port });
    } catch (error) {
      // A start that could not bind has exited by itself: nothing is left to stop.
      const isLastAttempt = attempt >= PORT_ATTEMPTS;
      if (isLastAttempt || !isBindFailure(error)) {
        throw error;
      }
    }
  }
}

/** Whom the lock file names, read again a few times when a read fails. */
async function lockHolder(server: RunningServer): Promise<LockHolder> {
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= LOCK_READ_ATTEMPTS; attempt++) {
    try {
      const file = await readPostmasterFile(server.clusterFolder);
      const isThisServer = file !== null && file.processId === server.processId;
      return isThisServer ? { kind: 'this server' } : { kind: 'another or none' };
    } catch (error) {
      lastError = error;
    }
    const isLastAttempt = attempt === LOCK_READ_ATTEMPTS;
    if (!isLastAttempt) {
      await delay(LOCK_READ_RETRY_MS);
    }
  }
  return { kind: 'unreadable', error: lastError };
}

/** Why pg_ctl may not act on the folder, or null when its lock file names this server. */
function lockRefusal(holder: LockHolder, clusterFolder: string): Error | null {
  if (holder.kind === 'another or none') {
    return new Error(`the lock file of ${clusterFolder} does not name this server`);
  }
  if (holder.kind === 'unreadable') {
    return new Error(
      `the lock file of ${clusterFolder} could not be read: ${reasonText(holder.error)}`,
      { cause: holder.error },
    );
  }
  return null;
}

function reasonText(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

// The middle rung, an orderly stop that fails and a stop at once that works, is reached by no
// test: it needs a server that ignores one signal and obeys the other.
async function bringDown(programs: PostgresPrograms, server: RunningServer): Promise<ServerStop> {
  let reason: unknown = null;
  for (const rung of STOP_RUNGS) {
    if (!server.isRunning()) {
      return { ending: ENDED_ON_ITS_OWN, reason };
    }
    // pg_ctl acts on whatever server holds the folder, which could be another one.
    const holder = await lockHolder(server);
    if (!server.isRunning()) {
      return { ending: ENDED_ON_ITS_OWN, reason };
    }
    const refusal = lockRefusal(holder, server.clusterFolder);
    if (refusal !== null) {
      reason ??= refusal;
      break;
    }
    const args = ['stop', '-D', server.clusterFolder, '-m', rung.mode, '-w', '-t'];
    const limitMs = pgCtlLimitMs(rung.seconds);
    try {
      await runProgram(programs.pgCtl, [...args, String(rung.seconds)], limitMs);
      await server.exited;
      return { ending: rung.ending, reason };
    } catch (error) {
      reason ??= error;
    }
  }
  if (!server.isRunning()) {
    return { ending: ENDED_ON_ITS_OWN, reason };
  }
  await killTree(server);
  await server.exited;
  return { ending: 'was killed', reason };
}

/**
 * Stops the server in PostgreSQL's orderly way, so the next start needs no recovery. When that
 * fails it stops the server at once, then kills it, and rejects saying so.
 */
export async function stopServer(programs: PostgresPrograms, server: RunningServer): Promise<void> {
  // pg_ctl acts on whatever server holds the folder now, which could be another one.
  if (!server.isRunning()) {
    throw new Error(`the database server (process ${server.processId}) had already exited`);
  }
  const stop = await bringDown(programs, server);
  if (stop.ending === STOPPED_IN_ORDER) {
    return;
  }
  const failure =
    stop.reason === null ? '' : `; the orderly stop failed: ${reasonText(stop.reason)}`;
  const outcome =
    stop.ending === ENDED_ON_ITS_OWN
      ? 'ended while it was being stopped; it is not known whether the next start will recover'
      : `${stop.ending}, so the next start will recover`;
  throw new Error(`the database server (process ${server.processId}) ${outcome}${failure}`, {
    cause: stop.reason,
  });
}
