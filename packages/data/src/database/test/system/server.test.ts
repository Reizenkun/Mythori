import type * as fs from 'node:fs/promises';
import { appendFile, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isProcessAlive, killTree, reasonText } from '@mythori/system/processes/index.ts';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { createCluster } from '../../system/cluster.ts';
import { databasePlaces } from '../../system/data-folder.ts';
import { findFreePort } from '../../system/free-port.ts';
import {
  isReady,
  parsePostmasterFile,
  readPostmasterFile,
  startServer,
  startServerOnFreePort,
  stopServer,
} from '../../system/server.ts';
import { postgresPrograms } from '../../tools/postgres-programs.ts';
import type { PostgresPrograms, RunningServer } from '../../types/database.ts';
import {
  DATABASE_TEST_TIMEOUT_MS,
  removeTemporaryDataFolders,
  temporaryDataFolder,
} from '../temporary-data-folder.ts';

/**
 * Runs while a read of postmaster.pid holds its text and has not yet returned it. It may throw,
 * which the read then throws, or give other text, which the read then returns.
 */
type PostmasterReadPause = (text: string) => Promise<string | undefined>;

const postmasterRead = vi.hoisted(() => ({
  pause: null as PostmasterReadPause | null,
  // Awaited before a lock file is read; its rejection is the read's.
  hold: null as (() => Promise<unknown>) | null,
}));

// Lets a test hold a read of the lock file back, and act between the moment the file is read and
// the moment the tool sees it.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  const readFile = actual.readFile as (...args: unknown[]) => Promise<string | Buffer>;
  return {
    ...actual,
    readFile: async (...args: unknown[]): Promise<string | Buffer> => {
      const isPostmasterFile = String(args[0]).endsWith('postmaster.pid');
      if (isPostmasterFile) {
        await postmasterRead.hold?.();
      }
      const content = await readFile(...args);
      const pause = postmasterRead.pause;
      if (pause === null || !isPostmasterFile) {
        return content;
      }
      const replacement = await pause(String(content));
      return replacement ?? content;
    },
  };
});

/** One pg_ctl stop the stop ran: the wait it gave pg_ctl, and the limit it gave the run. */
interface PgCtlStop {
  waitSeconds: number;
  limitMs: number | undefined;
}

const pgCtl = vi.hoisted(() => ({ isNeverEnding: false, stops: [] as PgCtlStop[] }));

// Lets a test make pg_ctl's stop a program that never ends. Given no limit the stop then waits
// for ever, as it would with a real pg_ctl that hangs; given one, a sleeping stand-in runs under
// a short limit instead, so the test does not wait a minute for the cut-off.
vi.mock('@mythori/system/processes/index.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mythori/system/processes/index.ts')>();
  const NEVER_ENDING_SCRIPT = 'setInterval(() => {}, 1000)';
  const SHORT_LIMIT_MS = 300;
  return {
    ...actual,
    runProgram: (...runArgs: Parameters<typeof actual.runProgram>): Promise<string> => {
      const [, args, timeoutMs] = runArgs;
      const isStop = args[0] === 'stop';
      if (!pgCtl.isNeverEnding || !isStop) {
        return actual.runProgram(...runArgs);
      }
      pgCtl.stops.push({ waitSeconds: Number(args.at(-1)), limitMs: timeoutMs });
      if (timeoutMs === undefined) {
        return new Promise(() => {});
      }
      return actual.runProgram(process.execPath, ['-e', NEVER_ENDING_SCRIPT], SHORT_LIMIT_MS);
    },
  };
});

// pg_ctl counts its wait in sleeps of 100 ms, and on Windows each lasts to the next 15.6 ms tick
// of the timer. Measured: 50 of them took 5,469 ms, 1.094 times their 5 s, so a wait of 60 s runs
// to about 65.6 s. The bound is one 15.6 ms tick past each 100 ms sleep, 1.16 times.
const WORST_SLEEP_STRETCH = 1.16;

function busyError(): NodeJS.ErrnoException {
  return Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
}

/** A pause that throws on the reads it is told to, and lets the others through. */
function failingReads(shouldFail: (read: number) => boolean): PostmasterReadPause {
  let reads = 0;
  return async () => {
    reads += 1;
    if (shouldFail(reads)) {
      throw busyError();
    }
    return undefined;
  };
}

// Long enough for the exit of a killed process to reach the tool's listeners.
const EXIT_NOTICE_MS = 100;
const MS_PER_SECOND = 1000;

let programs: PostgresPrograms;
let clusterFolder: string;
const startedServers: RunningServer[] = [];

// Through the port choice that tries again: another test file running at the same time may
// take a free port before postgres binds it.
async function start(logs: string[] = []): Promise<RunningServer> {
  const server = await startServerOnFreePort({
    programs,
    clusterFolder,
    onLog: (text) => {
      logs.push(text);
    },
  });
  startedServers.push(server);
  return server;
}

function holdPort(port: number): Promise<Server> {
  return new Promise((resolve, reject) => {
    const listener = createServer();
    listener.on('error', reject);
    listener.listen({ port, host: '127.0.0.1', exclusive: true }, () => {
      resolve(listener);
    });
  });
}

beforeAll(async () => {
  programs = await postgresPrograms();
  const places = databasePlaces(await temporaryDataFolder());
  await createCluster(programs, places);
  clusterFolder = places.clusterFolder;
}, DATABASE_TEST_TIMEOUT_MS);

afterEach(async () => {
  // A test stopped by its own limit has not reached its finally.
  pgCtl.isNeverEnding = false;
  [postmasterRead.hold, postmasterRead.pause] = [null, null];
  for (const server of startedServers) {
    if (server.isRunning()) {
      await stopServer(programs, server);
    }
  }
  startedServers.length = 0;
}, DATABASE_TEST_TIMEOUT_MS);

afterAll(removeTemporaryDataFolders, DATABASE_TEST_TIMEOUT_MS);

describe('startServer and stopServer', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  test('start, then stop', async () => {
    const logs: string[] = [];
    const server = await start(logs);
    expect(server.isRunning()).toBe(true);
    expect(isProcessAlive(server.processId)).toBe(true);
    expect(await readPostmasterFile(clusterFolder)).toMatchObject({
      processId: server.processId,
      status: 'ready',
    });
    expect(logs.join('')).not.toBe('');
    expect(server.exitSeenAtMs()).toBeNull();

    const beforeStopMs = Date.now();
    await stopServer(programs, server);
    const afterStopMs = Date.now();
    expect(server.isRunning()).toBe(false);
    expect(server.exitSeenAtMs()).toBeGreaterThanOrEqual(beforeStopMs);
    expect(server.exitSeenAtMs()).toBeLessThanOrEqual(afterStopMs);
    expect(isProcessAlive(server.processId)).toBe(false);
    expect(await readPostmasterFile(clusterFolder)).toBeNull();
    await expect(server.exited).resolves.toBeUndefined();

    const nextLogs: string[] = [];
    const next = await start(nextLogs);
    const nextLog = nextLogs.join('');
    expect(nextLog).toContain('database system was shut down at');
    expect(nextLog).not.toContain('automatic recovery in progress');
    await stopServer(programs, next);
  });

  test('a server pg_ctl cannot stop is killed, and the stop says so', async () => {
    const server = await start();
    const failing = { ...programs, pgCtl: process.execPath };
    await expect(stopServer(failing, server)).rejects.toThrow('was killed');
    expect(isProcessAlive(server.processId)).toBe(false);
    await expect(server.exited).resolves.toBeUndefined();

    const restartLogs: string[] = [];
    await start(restartLogs);
    expect(restartLogs.join('')).toContain('automatic recovery in progress');
  });

  test('a second server on the same folder fails while the first runs', async () => {
    const first = await start();
    const second = start();
    await expect(second).rejects.toThrow('postmaster.pid');
    await expect(second).rejects.toThrow('before it was ready');
    expect(isProcessAlive(first.processId)).toBe(true);
  });

  test('a port held by a listening socket fails, and a free port then works', async () => {
    const port = await findFreePort();
    const holder = await holdPort(port);
    try {
      const onHeldPort = startServer({ programs, clusterFolder, port, onLog: () => {} });
      await expect(onHeldPort).rejects.toThrow('127.0.0.1');
    } finally {
      holder.close();
    }
    const server = await start();
    expect(server.isRunning()).toBe(true);
  });

  test('a postgres program that does not exist fails with not found', async () => {
    const missing = { ...programs, postgres: 'mythori-no-such-postgres' };
    const startup = startServer({ programs: missing, clusterFolder, port: 0, onLog: () => {} });
    await expect(startup).rejects.toThrow('could not start');
    await expect(startup).rejects.toThrow('not found');
  });

  test('a killed server cannot be stopped, and a new start does not take its file for ready', async () => {
    const killed = await start();
    await killTree(killed);
    await expect(killed.exited).resolves.toBeUndefined();
    await expect(stopServer(programs, killed)).rejects.toThrow('had already exited');

    const restartLogs: string[] = [];
    const restarted = await start(restartLogs);
    expect(restartLogs.join('')).toContain('automatic recovery in progress');
    const file = await readPostmasterFile(clusterFolder);
    expect(file?.processId).toBe(restarted.processId);
    expect(restarted.processId).not.toBe(killed.processId);
  });

  test('a server that ends while its lock file is read is not taken for ready', async () => {
    const startedAtMs = Date.now();
    const spawnedAtSeconds = Math.floor(startedAtMs / MS_PER_SECOND);
    let killedProcessId: number | null = null;
    postmasterRead.pause = async (text) => {
      const file = parsePostmasterFile(text);
      // Only the file of the server this test is starting: ready, and written since the spawn.
      if (file === null || !isReady(file, file.processId, spawnedAtSeconds)) {
        return undefined;
      }
      postmasterRead.pause = null;
      killedProcessId = file.processId;
      // The server this test is starting, spawned no earlier than the moment noted before. The
      // start has not yet handed out its server, so the id read from the file stands in for
      // Node's handle, in this test only.
      await killTree({
        processId: file.processId,
        spawnedAtMs: startedAtMs,
        isRunning: () => isProcessAlive(file.processId),
        exitSeenAtMs: () => (isProcessAlive(file.processId) ? null : Date.now()),
      });
      await delay(EXIT_NOTICE_MS);
      return undefined;
    };
    try {
      await expect(start()).rejects.toThrow('before it was ready');
    } finally {
      postmasterRead.pause = null;
    }
    expect(killedProcessId).not.toBeNull();
  });
});

describe('stopServer and a pg_ctl that never ends', () => {
  // A pg_ctl run without a limit never resolves, so a stop that waits for it fails this test at
  // its limit instead of hanging it. The kill at the end of the ladder may take its own 30 s.
  test("cuts pg_ctl off a little after each rung's own wait, and goes on down the ladder", {
    timeout: DATABASE_TEST_TIMEOUT_MS,
  }, async () => {
    const server = await start();
    pgCtl.stops.length = 0;
    pgCtl.isNeverEnding = true;
    let stop: Promise<void>;
    try {
      stop = stopServer(programs, server);
      await expect(stop).rejects.toThrow('was killed');
    } finally {
      pgCtl.isNeverEnding = false;
    }
    await expect(stop).rejects.toThrow('was cut off');
    expect(isProcessAlive(server.processId)).toBe(false);
    expect(pgCtl.stops).toHaveLength(2);
    // Each limit lets pg_ctl's own wait run out first, at the bound of its stretch.
    for (const pgCtlStop of pgCtl.stops) {
      const slowestOwnWaitMs = pgCtlStop.waitSeconds * MS_PER_SECOND * WORST_SLEEP_STRETCH;
      expect(pgCtlStop.limitMs).toBeGreaterThan(slowestOwnWaitMs);
    }
  });
});

describe('stopServer and its lock file', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  test('a read of the lock file that fails once does not keep the stop from its order', async () => {
    const server = await start();
    postmasterRead.pause = failingReads((read) => read === 1);
    try {
      await stopServer(programs, server);
    } finally {
      postmasterRead.pause = null;
    }
    const nextLogs: string[] = [];
    await start(nextLogs);
    expect(nextLogs.join('')).toContain('database system was shut down at');
  });

  test('a lock file that cannot be read at all is named as the reason of the kill', async () => {
    const server = await start();
    postmasterRead.pause = failingReads(() => true);
    let stop: Promise<void>;
    try {
      stop = stopServer(programs, server);
      await expect(stop).rejects.toThrow('could not be read: EBUSY');
    } finally {
      postmasterRead.pause = null;
    }
    await expect(stop).rejects.toThrow('was killed');
    expect(isProcessAlive(server.processId)).toBe(false);
  });

  test('a lock file that names another process is named as the reason of the kill', async () => {
    const server = await start();
    postmasterRead.pause = async (text) => {
      const lines = text.split('\n');
      lines[0] = String(server.processId + 1);
      return lines.join('\n');
    };
    let stop: Promise<void>;
    try {
      stop = stopServer(programs, server);
      await expect(stop).rejects.toThrow('does not name this server');
    } finally {
      postmasterRead.pause = null;
    }
    await expect(stop).rejects.toThrow('was killed');
    expect(isProcessAlive(server.processId)).toBe(false);
  });
});

const BIND_FAILURE = 'could not create any TCP/IP sockets';

/** A chooser that gives the ports in order, then free ones, and counts its calls. */
function portChooser(ports: number[]): { choose: () => Promise<number>; calls: () => number } {
  let calls = 0;
  const choose = async (): Promise<number> => {
    const port = ports[calls];
    calls += 1;
    return port ?? findFreePort();
  };
  return { choose, calls: () => calls };
}

async function startOnChosenPort(
  choose: () => Promise<number>,
  logs: string[] = [],
): Promise<RunningServer> {
  const onLog = (text: string): void => {
    logs.push(text);
  };
  const server = await startServerOnFreePort({ programs, clusterFolder, onLog }, choose);
  startedServers.push(server);
  return server;
}

describe('startServerOnFreePort', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  test('a held port is chosen again, and the server starts on a new one', async () => {
    const heldPort = await findFreePort();
    const holder = await holdPort(heldPort);
    try {
      const chooser = portChooser([heldPort]);
      const logs: string[] = [];
      const server = await startOnChosenPort(chooser.choose, logs);
      expect(server.port).not.toBe(heldPort);
      expect(chooser.calls()).toBe(2);
      expect(logs.join('')).toContain(BIND_FAILURE);
    } finally {
      holder.close();
    }
  });

  test('a port held every time fails with the bind reason after three choices', async () => {
    const heldPort = await findFreePort();
    const holder = await holdPort(heldPort);
    try {
      const chooser = portChooser([heldPort, heldPort, heldPort]);
      await expect(startOnChosenPort(chooser.choose)).rejects.toThrow(BIND_FAILURE);
      expect(chooser.calls()).toBe(3);
    } finally {
      holder.close();
    }
  });

  test('a failure for another reason is not tried again', async () => {
    await start();
    const chooser = portChooser([]);
    await expect(startOnChosenPort(chooser.choose)).rejects.toThrow('postmaster.pid');
    expect(chooser.calls()).toBe(1);
  });
});

// A standby prints every 5 s, so the limit stays under that to meet its silence.
const STANDBY_SILENCE_MS = 2_000;

/** A cluster of its own whose server runs as a standby that takes no connections: never ready. */
async function standbyClusterFolder(): Promise<string> {
  const places = databasePlaces(await temporaryDataFolder());
  await createCluster(programs, places);
  await appendFile(join(places.clusterFolder, 'postgresql.conf'), '\nhot_standby = off\n');
  await writeFile(join(places.clusterFolder, 'standby.signal'), '');
  return places.clusterFolder;
}

// How long a test waits for PostgreSQL's own start before it lets the tool's reads go on.
const OWN_START_LIMIT_MS = 60_000;

/**
 * A start as a test follows it. The tool looks for silence only after a read of the lock file has
 * returned, so its reads wait until the server's own start is over: on a busy machine that start
 * alone is silent for longer than the short limit.
 */
interface OwnStart {
  /** A start begins: the first, or the next after a port that could not be bound. */
  begin(): void;
  onLog(text: string): void;
  /** Resolves with the read's number within this start, from 1, once the start's own part is over. */
  over(): Promise<number>;
  /** How many reads of the lock file the last start made. */
  reads(): number;
  /** Why a wait was given up, or null. */
  failure(): string | null;
  /** Lets every held read go and ends the limit's timer. */
  end(): void;
}

/** The server's own start is over when it has printed the line, or that it cannot bind its port. */
function ownStartUntil(line: string): OwnStart {
  let isOver = Promise.withResolvers<void>();
  let timer: NodeJS.Timeout | undefined;
  let output = '';
  let reads = 0;
  let failure: string | null = null;
  const end = (): void => {
    clearTimeout(timer);
    isOver.resolve();
  };
  return {
    begin: () => {
      end();
      isOver = Promise.withResolvers<void>();
      output = '';
      reads = 0;
      timer = setTimeout(() => {
        failure = `the server had not printed "${line}" ${OWN_START_LIMIT_MS} ms after its start began`;
        isOver.resolve();
      }, OWN_START_LIMIT_MS);
    },
    onLog: (text) => {
      output += text;
      if (output.includes(line) || output.includes(BIND_FAILURE)) {
        end();
      }
    },
    over: () => {
      reads += 1;
      const read = reads;
      return isOver.promise.then(() => read);
    },
    reads: () => reads,
    failure: () => failure,
    end,
  };
}

async function startWithShortSilence(folder: string, ownStart: OwnStart): Promise<RunningServer> {
  const choosePort = (): Promise<number> => {
    ownStart.begin();
    return findFreePort();
  };
  return startServerOnFreePort(
    { programs, clusterFolder: folder, onLog: ownStart.onLog, startSilenceMs: STANDBY_SILENCE_MS },
    choosePort,
  );
}

/**
 * Waits for the start to settle, then takes the hold and the pause away. Throws when the hold ran
 * out, with how the start ended.
 */
async function settledUnderHold(startup: Promise<RunningServer>, ownStart: OwnStart) {
  try {
    const ending = await startup.then(() => 'a server that is ready', reasonText);
    if (ownStart.failure() !== null) {
      throw new Error(`${ownStart.failure()}; the start ended with: ${ending}`);
    }
  } finally {
    postmasterRead.hold = null;
    postmasterRead.pause = null;
    ownStart.end();
  }
}

describe('a start that stays silent', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  test('a server that is never ready and prints nothing is stopped, and the start says why', async () => {
    const folder = await standbyClusterFolder();
    const ownStart = ownStartUntil('entering standby mode');
    postmasterRead.hold = ownStart.over;
    const startedAt = performance.now();
    const startup = startWithShortSilence(folder, ownStart);
    await settledUnderHold(startup, ownStart);
    await expect(startup).rejects.toThrow(/^postgres was not ready and printed nothing for 2 s/);
    expect(performance.now() - startedAt).toBeGreaterThanOrEqual(STANDBY_SILENCE_MS);
    await expect(startup).rejects.toThrow('entering standby mode');
    expect(ownStart.reads()).toBeGreaterThan(0);
    expect(await readPostmasterFile(folder)).toBeNull();
  });

  test('a read error of the lock file that a later read put right is not named', async () => {
    const folder = await standbyClusterFolder();
    const ownStart = ownStartUntil('entering standby mode');
    postmasterRead.hold = async () => {
      if ((await ownStart.over()) === 1) {
        throw busyError();
      }
    };
    const startup = startWithShortSilence(folder, ownStart);
    await settledUnderHold(startup, ownStart);
    await expect(startup).rejects.toThrow('printed nothing for 2 s');
    await expect(startup).rejects.not.toThrow('the last read of its lock file failed');
    expect(ownStart.reads()).toBeGreaterThanOrEqual(2);
  });

  test('a lock file that no read gets through is named, and the server is killed', async () => {
    const ownStart = ownStartUntil('database system is ready to accept connections');
    postmasterRead.hold = ownStart.over;
    postmasterRead.pause = failingReads(() => true);
    const startup = startWithShortSilence(clusterFolder, ownStart);
    await settledUnderHold(startup, ownStart);
    await expect(startup).rejects.toThrow('the last read of its lock file failed: EBUSY');
    await expect(startup).rejects.toThrow('could not be read: EBUSY');
    await expect(startup).rejects.toThrow('was killed');
  });
});

const SPAWN_SECOND = 1_700_000_000;

function postmasterText(
  firstLine: string,
  status: string | null,
  lineEnd = '\n',
  startedAt = String(SPAWN_SECOND),
): string {
  const lines = [firstLine, '/data', startedAt, '5432', '', '127.0.0.1', '  1234  5678'];
  if (status !== null) {
    lines.push(status);
  }
  return lines.map((line) => `${line}${lineEnd}`).join('');
}

function readyStartedAt(secondsAfterSpawn: number): string {
  return postmasterText('123', 'ready', '\n', String(SPAWN_SECOND + secondsAfterSpawn));
}

describe('parsePostmasterFile and isReady', () => {
  test.each<[string, boolean, string | null]>([
    ['no file', false, null],
    ['empty text', false, ''],
    ['one line', false, '123'],
    ['seven lines', false, postmasterText('123', null)],
    ['eight lines, starting', false, postmasterText('123', 'starting')],
    ['ready padded with three spaces', true, postmasterText('123', 'ready   ')],
    ['the same with CRLF line ends', true, postmasterText('123', 'ready   ', '\r\n')],
    ['stopping', false, postmasterText('123', 'stopping')],
    ['standby padded with one space', false, postmasterText('123', 'standby ')],
    ['another process, 999', false, postmasterText('999', 'ready')],
    ['another process, 1234', false, postmasterText('1234', 'ready')],
    ['the process id between spaces', true, postmasterText(' 123 ', 'ready')],
    ['a negative process id', false, postmasterText('-123', 'ready')],
    ['a process id that is not a number', false, postmasterText('abc', 'ready')],
    ['a stale file of a server with this id, 3 s before the spawn', false, readyStartedAt(-3)],
    ['started 2 s before the spawn', true, readyStartedAt(-2)],
    ["started in the spawn's second", true, readyStartedAt(0)],
    ['started 1 s after the spawn', true, readyStartedAt(1)],
    ['a start time that is not a number', false, postmasterText('123', 'ready', '\n', 'abc')],
    ['fewer than three lines', false, '123\n/data\n'],
  ])('%s: ready is %s', (_name, expected, text) => {
    const file = text === null ? null : parsePostmasterFile(text);
    expect(isReady(file, 123, SPAWN_SECOND)).toBe(expected);
  });
});
