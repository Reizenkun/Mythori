import type { ChildProcess } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { ProcessRow, TreeRoot } from '../types/database.ts';
import type { StartedRoot } from '../types/kill-tree-rounds.ts';
import {
  childrenOfRounds,
  endRounds,
  hasEnded,
  recordedIds,
  startChildren,
  survivorsOf,
  sweepElsewhere,
  waitForChildren,
  withCleanup,
} from './kill-tree-rounds.ts';
import {
  DATABASE_TEST_TIMEOUT_MS,
  removeTemporaryDataFolders,
  temporaryDataFolder,
} from './temporary-data-folder.ts';

// Fourteen digits, put into a child's command line, so its survival is told by who started it:
// no other process is likely to carry the same number in its own.
const MARK_FROM = 10 ** 13;
const MARK_TO = 10 ** 14;
// Twenty of the fixture's starts, one every 10 ms: a fixture that did not stop at its cap starts
// more meanwhile.
const PAST_CAP_MS = 200;
// How long a root a test kills itself may take until Node has seen its exit, looked at every
// 10 ms: as long as the cleanup gives a root, for a loaded machine.
const ROOT_END_LIMIT_MS = 10_000;
const ROOT_END_POLL_MS = 10;

// The users of the stand-in /proc: this process's, the one in effect while the stand-in is set,
// and another's.
const OWN_USER = 1_000;
const OTHER_USER = 1_001;
// Above any process id either system hands out: no entry of the stand-in /proc names a real
// process, so a scan that took one for a round's would send its SIGKILL to none.
const STAND_IN_PROCESS = '2147483644';

/** What reading a stand-in process's command line gives: its text, a failure with a code, or never an answer. */
type CommandLineAnswer = { text: string } | { failsWith: string } | 'never';

/** A process of the stand-in /proc: its user, and what reading its command line gives. */
interface ProcEntry {
  uid: number;
  commandLine: CommandLineAnswer;
}

/** The stand-in /proc: its processes by name, `self` among them, and whether listing it fails. */
interface ProcTable {
  entries: ReadonlyMap<string, ProcEntry>;
  isListingFailing: boolean;
}

/**
 * How many of the next readings of the process table fail, whether each taskkill never ends, and
 * the stand-in /proc when one is set.
 */
const standIn = vi.hoisted(() => ({
  readsToFail: 0,
  isTaskkillNeverEnding: false,
  proc: null as ProcTable | null,
}));

// Lets a test make the next readings of the process table fail, as a PowerShell on a loaded
// machine would, and a taskkill never end, so that the limit it was given cuts it off.
vi.mock('../tools/run-program.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../tools/run-program.ts')>();
  const NEVER_ENDING_SCRIPT = 'setInterval(() => {}, 1000)';
  return {
    ...actual,
    runProgram: async (...args: Parameters<typeof actual.runProgram>): Promise<string> => {
      const [program, , timeoutMs] = args;
      const isTableRead = program.endsWith('powershell.exe');
      if (isTableRead && standIn.readsToFail > 0) {
        standIn.readsToFail -= 1;
        throw new Error('powershell.exe did not answer, on purpose');
      }
      const isTaskkill = program.endsWith('taskkill.exe');
      if (isTaskkill && standIn.isTaskkillNeverEnding) {
        return actual.runProgram(process.execPath, ['-e', NEVER_ENDING_SCRIPT], timeoutMs);
      }
      return actual.runProgram(...args);
    },
  };
});

// Lets a test answer for /proc from a table while one is set, as a system with other users'
// processes would: its listing, a process's user and its command line. Every other call goes to
// the real module.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const failure = (code: string, call: string) =>
    Object.assign(new Error(`${code}: ${call}, on purpose`), { code });
  return {
    ...actual,
    readdir: async (...args: Parameters<typeof actual.readdir>) => {
      const table = standIn.proc;
      if (table === null || args[0] !== '/proc') {
        return actual.readdir(...args);
      }
      if (table.isListingFailing) {
        throw failure('EACCES', "scandir '/proc'");
      }
      return [...table.entries.keys()];
    },
    stat: async (...args: Parameters<typeof actual.stat>) => {
      const [path] = args;
      const table = standIn.proc;
      const name = typeof path === 'string' ? /^\/proc\/([^/]+)$/.exec(path)?.[1] : undefined;
      if (table === null || name === undefined) {
        return actual.stat(...args);
      }
      const entry = table.entries.get(name);
      if (entry === undefined) {
        throw failure('ENOENT', `stat '${String(path)}'`);
      }
      return { uid: entry.uid };
    },
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      const [path] = args;
      const table = standIn.proc;
      const name =
        typeof path === 'string' ? /^\/proc\/([^/]+)\/cmdline$/.exec(path)?.[1] : undefined;
      if (table === null || name === undefined) {
        return actual.readFile(...args);
      }
      const answer = table.entries.get(name)?.commandLine;
      if (answer === undefined) {
        throw failure('ENOENT', `open '${String(path)}'`);
      }
      if (answer === 'never') {
        return new Promise<never>(() => {});
      }
      if ('failsWith' in answer) {
        throw failure(answer.failsWith, `open '${String(path)}'`);
      }
      return answer.text;
    },
  };
});

/** The stand-in /proc with `entries`, and `self` as /proc lists it: a name the scan passes over. */
function procTable(entries: Record<string, ProcEntry>, isListingFailing = false): ProcTable {
  const all = new Map<string, ProcEntry>(Object.entries(entries));
  all.set('self', { uid: OWN_USER, commandLine: { text: '' } });
  return { entries: all, isListingFailing };
}

/** A round whose root has ended, for a scan to look for: nothing in the stand-in /proc is its. */
function endedRound(): StartedRoot {
  return {
    child: { kill: () => true, exitCode: 0, signalCode: null } as ChildProcess,
    startedAtMs: Date.now(),
    goneAtMs: Date.now(),
    file: 'the ids of no round',
    mark: String(randomInt(MARK_FROM, MARK_TO)),
  };
}

/** The root a test hands to killTree: its own child, held through Node's handle. */
function rootOf(child: ChildProcess, spawnedAtMs: number): TreeRoot {
  if (child.pid === undefined) {
    throw new Error('the process did not start');
  }
  let exitSeenAtMs = hasEnded(child) ? Date.now() : null;
  child.once('exit', () => {
    exitSeenAtMs = Date.now();
  });
  return {
    processId: child.pid,
    spawnedAtMs,
    isRunning: () => !hasEnded(child),
    exitSeenAtMs: () => exitSeenAtMs,
  };
}

afterEach(removeTemporaryDataFolders);

test('the fixture stops at the most children it is given', {
  timeout: DATABASE_TEST_TIMEOUT_MS,
}, async () => {
  const folder = await temporaryDataFolder();
  const file = join(folder, 'children');
  const mark = String(randomInt(MARK_FROM, MARK_TO));
  const started = startChildren(file, mark, { mostChildren: 5, lifeMs: 60_000 });
  await withCleanup(
    async () => {
      await vi.waitFor(async () => expect(await recordedIds(file)).toHaveLength(5), {
        timeout: 30_000,
        interval: 20,
      });
      await delay(PAST_CAP_MS);
      expect(await recordedIds(file)).toHaveLength(5);
      expect(hasEnded(started.child), 'the root still runs').toBe(false);
    },
    () => endRounds([started]),
  );
});

test('the fixture ends by itself when its life is over', {
  timeout: DATABASE_TEST_TIMEOUT_MS,
}, async () => {
  const folder = await temporaryDataFolder();
  const file = join(folder, 'children');
  const mark = String(randomInt(MARK_FROM, MARK_TO));
  const started = startChildren(file, mark, { mostChildren: 1, lifeMs: 300 });
  await withCleanup(
    async () => {
      await vi.waitFor(() => expect(hasEnded(started.child)).toBe(true), {
        timeout: 30_000,
        interval: 20,
      });
      expect(started.child.exitCode).toBe(0);
    },
    () => endRounds([started]),
  );
});

describe('endRounds, the cleanup of the rounds', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  test("the cleanup ends a round's root and what it started", async () => {
    const folder = await temporaryDataFolder();
    const file = join(folder, 'children');
    const mark = String(randomInt(MARK_FROM, MARK_TO));
    const started = startChildren(file, mark);
    await withCleanup(
      async () => {
        await waitForChildren(file, started.child);
        const rootId = rootOf(started.child, started.startedAtMs).processId;
        await endRounds([started]);
        expect(hasEnded(started.child), 'the root has ended').toBe(true);
        const survivors = await survivorsOf({
          rootId,
          startedAtMs: started.startedAtMs,
          goneAtMs: started.goneAtMs ?? Date.now(),
          file,
          mark,
        });
        expect(survivors).toEqual([]);
      },
      () => endRounds([started]),
    );
  });

  test('the cleanup sweeps the rounds whose roots ended when another root does not end', async () => {
    const folder = await temporaryDataFolder();
    const file = join(folder, 'children');
    const mark = String(randomInt(MARK_FROM, MARK_TO));
    const started = startChildren(file, mark);
    // A root that a kill does not end.
    const stuck: StartedRoot = {
      child: { kill: () => true, exitCode: null, signalCode: null } as ChildProcess,
      startedAtMs: Date.now(),
      goneAtMs: null,
      file: join(folder, 'stuck'),
      mark: String(randomInt(MARK_FROM, MARK_TO)),
    };
    await withCleanup(
      async () => {
        await waitForChildren(file, started.child);
        const rootId = rootOf(started.child, started.startedAtMs).processId;
        // The real root is seen ended before the call, so its 200 ms concern only the stuck one.
        started.child.kill('SIGKILL');
        await vi.waitFor(
          () => expect(hasEnded(started.child), 'the real root has ended').toBe(true),
          { timeout: ROOT_END_LIMIT_MS, interval: ROOT_END_POLL_MS },
        );
        await expect(endRounds([stuck, started], undefined, 200)).rejects.toThrow(
          'did not end within 200 ms',
        );
        const survivors = await survivorsOf({
          rootId,
          startedAtMs: started.startedAtMs,
          goneAtMs: started.goneAtMs ?? Date.now(),
          file,
          mark,
        });
        expect(survivors).toEqual([]);
      },
      () => endRounds([started]),
    );
  });

  test("the cleanup's reading counts a root's children when the root's own row is still in the table", () => {
    const rootId = 4_000;
    const startedAtMs = 1_700_000_000_000;
    const round: StartedRoot = {
      child: { pid: rootId } as ChildProcess,
      startedAtMs,
      goneAtMs: startedAtMs + 1_000,
      file: '',
      mark: '',
    };
    const rows: ProcessRow[] = [
      { id: rootId, parent: 1, createdMs: startedAtMs + 5 },
      { id: 4_001, parent: rootId, createdMs: startedAtMs + 10 },
      { id: 4_002, parent: rootId, createdMs: startedAtMs + 20 },
    ];
    expect(childrenOfRounds(rows, [round])).toEqual([4_001, 4_002]);
  });

  test.runIf(process.platform === 'win32')(
    'the cleanup names what its last reading found alive when it cannot kill it',
    async () => {
      const folder = await temporaryDataFolder();
      const file = join(folder, 'children');
      const started = startChildren(file, String(randomInt(MARK_FROM, MARK_TO)));
      await withCleanup(
        async () => {
          await waitForChildren(file, started.child);
          standIn.isTaskkillNeverEnding = true;
          const cleanup = endRounds([started], 10_000);
          await expect(cleanup).rejects.toThrow(/the last reading found alive: \d+/);
          await expect(cleanup).rejects.toHaveProperty(
            'cause.message',
            expect.stringMatching(/did not end within \d+ ms and was cut off/),
          );
        },
        async () => {
          standIn.isTaskkillNeverEnding = false;
          await endRounds([started]);
        },
      );
    },
  );

  test.runIf(process.platform !== 'win32')(
    'the cleanup says so when its time is up before the children are proven gone',
    async () => {
      const folder = await temporaryDataFolder();
      const file = join(folder, 'children');
      const started = startChildren(file, String(randomInt(MARK_FROM, MARK_TO)));
      await withCleanup(
        async () => {
          await waitForChildren(file, started.child);
          await expect(endRounds([started], 0)).rejects.toThrow(
            'not proven gone after 0 ms; no reading succeeded',
          );
          expect(hasEnded(started.child), 'the root has ended').toBe(true);
        },
        () => endRounds([started]),
      );
    },
  );

  test.runIf(process.platform === 'win32')(
    'the cleanup goes on after a reading of the process table that failed',
    async () => {
      const folder = await temporaryDataFolder();
      const file = join(folder, 'children');
      const mark = String(randomInt(MARK_FROM, MARK_TO));
      const started = startChildren(file, mark);
      await withCleanup(
        async () => {
          await waitForChildren(file, started.child);
          const rootId = rootOf(started.child, started.startedAtMs).processId;
          standIn.readsToFail = 1;
          await endRounds([started]);
          expect(standIn.readsToFail, 'the failing reading ran').toBe(0);
          const survivors = await survivorsOf({
            rootId,
            startedAtMs: started.startedAtMs,
            goneAtMs: started.goneAtMs ?? Date.now(),
            file,
            mark,
          });
          expect(survivors).toEqual([]);
        },
        async () => {
          standIn.readsToFail = 0;
          await endRounds([started]);
        },
      );
    },
  );

  test.runIf(process.platform === 'win32')(
    'the cleanup says so when no reading succeeds in its time',
    async () => {
      const folder = await temporaryDataFolder();
      const file = join(folder, 'children');
      const started = startChildren(file, String(randomInt(MARK_FROM, MARK_TO)));
      await withCleanup(
        async () => {
          await waitForChildren(file, started.child);
          standIn.readsToFail = Number.POSITIVE_INFINITY;
          const cleanup = endRounds([started], 1_000);
          await expect(cleanup).rejects.toThrow('not proven gone after 1000 ms');
          await expect(cleanup).rejects.toHaveProperty(
            'cause.message',
            expect.stringContaining('the process table could not be read'),
          );
          expect(hasEnded(started.child), 'the root has ended').toBe(true);
        },
        async () => {
          standIn.readsToFail = 0;
          await endRounds([started]);
        },
      );
    },
  );
});

describe('the scan of /proc off Windows, read from a stand-in', () => {
  // Gives back `process.geteuid` as it was before the stand-in's user took its place.
  let restoreUser: (() => void) | null = null;
  /**
   * Sets the stand-in /proc, with its own user as the one in effect: the scan asks
   * `process.geteuid()`, which Node on Windows does not have and a real user would answer.
   */
  const useProc = (table: ProcTable) => {
    const before = Object.getOwnPropertyDescriptor(process, 'geteuid');
    Object.defineProperty(process, 'geteuid', {
      value: () => OWN_USER,
      configurable: true,
      writable: true,
    });
    restoreUser = () => {
      if (before === undefined) {
        Reflect.deleteProperty(process, 'geteuid');
        return;
      }
      Object.defineProperty(process, 'geteuid', before);
    };
    standIn.proc = table;
  };
  const clearProc = async () => {
    standIn.proc = null;
    restoreUser?.();
    restoreUser = null;
  };

  test("the scan passes over another user's process it cannot read", async () => {
    await withCleanup(async () => {
      useProc(
        procTable({
          [STAND_IN_PROCESS]: { uid: OTHER_USER, commandLine: { failsWith: 'EACCES' } },
        }),
      );
      await expect(sweepElsewhere([endedRound()], 500)).resolves.toBeUndefined();
    }, clearProc);
  });

  test('the scan keeps a failure to read a process of its own user', async () => {
    await withCleanup(async () => {
      useProc(
        procTable({
          [STAND_IN_PROCESS]: { uid: OWN_USER, commandLine: { failsWith: 'EACCES' } },
        }),
      );
      const sweep = sweepElsewhere([endedRound()], 300);
      await expect(sweep).rejects.toThrow('no reading succeeded');
      await expect(sweep).rejects.toHaveProperty('cause.code', 'EACCES');
    }, clearProc);
  });

  test("the scan of a process that never answers ends with the sweep's time", {
    timeout: 10_000,
  }, async () => {
    await withCleanup(async () => {
      useProc(procTable({ [STAND_IN_PROCESS]: { uid: OWN_USER, commandLine: 'never' } }));
      await expect(sweepElsewhere([endedRound()], 500)).rejects.toHaveProperty(
        'cause.message',
        expect.stringMatching(/the scan of \/proc did not end within/),
      );
    }, clearProc);
  });

  test('the cleanup reads nothing when no root has ended', async () => {
    await withCleanup(
      async () => {
        standIn.readsToFail = Number.POSITIVE_INFINITY;
        useProc(procTable({}, true));
        await expect(endRounds([], 300)).resolves.toBeUndefined();
      },
      async () => {
        standIn.readsToFail = 0;
        await clearProc();
      },
    );
  });
});

describe('withCleanup, a test with its cleanup', () => {
  const failed = new Error('the kill left a child', {
    cause: new Error('taskkill.exe failed', { cause: 'access is denied' }),
  });
  const cleanupFailed = new Error('the children are not proven gone', {
    cause: new Error('the process table could not be read'),
  });

  test('resolves when the test and its cleanup both pass, the cleanup after the test', async () => {
    const ran: string[] = [];
    await withCleanup(
      async () => {
        ran.push('test');
      },
      async () => {
        ran.push('cleanup');
      },
    );
    expect(ran).toEqual(['test', 'cleanup']);
  });

  test("rejects with the test's own error when only the test fails, and still cleans up", async () => {
    let hasCleanedUp = false;
    const run = withCleanup(
      async () => {
        throw failed;
      },
      async () => {
        hasCleanedUp = true;
      },
    );
    await expect(run).rejects.toBe(failed);
    expect(hasCleanedUp).toBe(true);
  });

  test("rejects with the cleanup's own error when only the cleanup fails", async () => {
    const run = withCleanup(
      async () => {},
      async () => {
        throw cleanupFailed;
      },
    );
    await expect(run).rejects.toBe(cleanupFailed);
  });

  test("says both reasons when both fail, with the test's error as the cause", async () => {
    const run = withCleanup(
      async () => {
        throw failed;
      },
      async () => {
        throw cleanupFailed;
      },
    );
    const failure = await run.then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(Error);
    expect(failure instanceof Error && failure.message).toBe(
      'the kill left a child: taskkill.exe failed: access is denied. The cleanup failed too: ' +
        'the children are not proven gone: the process table could not be read',
    );
    expect(failure instanceof Error && failure.cause).toBe(failed);
  });
});
