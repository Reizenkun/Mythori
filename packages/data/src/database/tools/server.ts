import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import type {
  PostgresPrograms,
  PostmasterFile,
  RunningServer,
  ServerStart,
} from '../types/database.ts';
import { exitError, runProgram, startError } from './run-program.ts';

/** How much of PostgreSQL's last output a failed start keeps for its error. */
const LOG_TAIL_CHARS = 8_000;
const READY_POLL_MS = 10;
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

/** A spawned server before it is ready: its process, how it ended, if it did, and its output. */
interface ServerProcess {
  child: ChildProcessByStdio<null, Readable, Readable>;
  spawnedAtSeconds: number;
  exited: Promise<void>;
  outputsEnded: Promise<void>;
  isRunning(): boolean;
  ending(): string | null;
  startFailure(): Error | null;
  tail(): string;
}

/** A line that holds a whole number written plainly, or null. */
function plainWholeNumber(line: string | undefined): number | null {
  const trimmed = (line ?? '').trim();
  const value = Number(trimmed);
  const isPlainNumber = String(value) === trimmed;
  if (!isPlainNumber || !Number.isInteger(value)) {
    return null;
  }
  return value;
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
  const spawnedAtSeconds = Math.floor(Date.now() / 1000);
  const child = spawn(start.programs.postgres, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let isRunning = true;
  let ending: string | null = null;
  let startFailure: Error | null = null;
  let tail = '';
  const collect = (chunk: string): void => {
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
    spawnedAtSeconds,
    exited,
    outputsEnded,
    isRunning: () => isRunning,
    ending: () => ending,
    startFailure: () => startFailure,
    tail: () => tail,
  };
}

async function readWhileStarting(clusterFolder: string): Promise<PostmasterFile | null> {
  try {
    return await readPostmasterFile(clusterFolder);
  } catch {
    // The server may be rewriting the file at this moment; measured, 92 reads during starts
    // met no such error.
    return null;
  }
}

// No deadline: recovery after a crash takes as long as its journal needs, and a deadline
// would kill a database that is recovering.
async function waitUntilReady(start: ServerStart, server: ServerProcess): Promise<number> {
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
    const file = await readWhileStarting(start.clusterFolder);
    // A server that ended during the read is not ready, whatever the file said before; the next
    // turn reports how it ended.
    const hasEndedSince = server.startFailure() !== null || server.ending() !== null;
    if (hasEndedSince) {
      continue;
    }
    if (processId !== undefined && isReady(file, processId, server.spawnedAtSeconds)) {
      return processId;
    }
    await delay(READY_POLL_MS);
  }
}

/** Starts the server as a child process and resolves when it accepts connections. */
export async function startServer(start: ServerStart): Promise<RunningServer> {
  const server = spawnServer(start);
  const processId = await waitUntilReady(start, server);
  return {
    processId,
    port: start.port,
    clusterFolder: start.clusterFolder,
    exited: server.exited,
    isRunning: server.isRunning,
  };
}

/** Stops the server in PostgreSQL's orderly way, so the next start needs no recovery. */
export async function stopServer(programs: PostgresPrograms, server: RunningServer): Promise<void> {
  // pg_ctl acts on whatever server holds the folder now, which could be another one.
  if (!server.isRunning()) {
    throw new Error(`the database server (process ${server.processId}) had already exited`);
  }
  await runProgram(programs.pgCtl, ['stop', '-D', server.clusterFolder, '-m', 'fast', '-w']);
  await server.exited;
}
