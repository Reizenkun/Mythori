import { openLocalDatabase } from '@mythori/data/database/index.ts';
import { removeOldEvents } from '@mythori/data/events/index.ts';
import { startLoop } from '@mythori/data/queue/index.ts';
import {
  checkDataFolder,
  lookAtFolder,
  readRecord,
  recordChoice,
} from '@mythori/machine/src/data-folder/index.ts';
import { type DataFollower, followData } from '@mythori/machine/src/data-link/index.ts';
import { MACHINE_CONTRACT } from '@mythori/shared/contract/machine-link.ts';
import manifest from '../package.json' with { type: 'json' };
import { buildApp, escapedErrorAnswer } from './app.ts';
import { startLocalData } from './location/tools/local-data.ts';
import type { LocalData } from './location/types/location.ts';
import { writeJournal } from './system/journal.ts';
import { LOOPBACK_HOST, listenLoopback } from './system/listen.ts';
import { readLaunchLine } from './tools/launch-line.ts';
import { linkJournal } from './tools/link-journal.ts';
import { dataOpener } from './tools/open-data/open-data.ts';
import { portLine } from './tools/port-line.ts';
import { watchProcessFaults } from './tools/process-faults.ts';
import { exitAfterLastLine, runStop, stopSteps } from './tools/stop.ts';
import { whenStopAsked } from './tools/stop-line.ts';
import type { ListeningServer, LocalAddress } from './types/launch.ts';

/** What a start leaves running, for the stop to close. */
interface StartedBackend {
  server: ListeningServer;
  data: LocalData;
  /** The user machine's link to data: the stop ends it first. */
  follower: DataFollower;
  /** Resolves when the stop is asked. */
  stopAsked: Promise<void>;
}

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

async function start(): Promise<StartedBackend> {
  const stop = Promise.withResolvers<void>();
  // The stop line's reader is attached in the turn in which the launch line is taken: attached
  // after the wait, or after the start, it could miss that standard input ended or failed.
  const launch = await readLaunchLine(process.stdin, () => {
    void whenStopAsked(process.stdin, writeJournal).then(stop.resolve);
  });
  const local: LocalAddress = { token: launch.token, windowOrigin: launch.windowOrigin, port: 0 };
  // Awaited before the listen, so that no request is answered before the record of the data
  // folder is read; a database the record names goes on opening after the port line.
  const data = await startLocalData({
    serviceFolder: launch.serviceFolder,
    programFolder: launch.programFolder,
    journal: writeJournal,
    open: dataOpener({
      open: openLocalDatabase,
      removeOldEvents,
      startLoop,
      // The program has no kind of job yet: a run that is started ends at the loop's next pass.
      kinds: [],
      // Nobody sets a role's own number of calls at once yet: each role has the loop's default.
      limits: async () => ({}),
      // Nobody tells yet which roles wait for their model: the loop is told that none does.
      waiting: async () => [],
      journal: writeJournal,
    }),
    folders: { readRecord, lookAtFolder, checkDataFolder, recordChoice },
  });
  const backing = { data, masterKey: launch.masterKey };
  const server = await listenLoopback(buildApp(local, backing), escapedErrorAnswer(local));
  local.port = server.port;
  process.stderr.write(`backend: listening on ${LOOPBACK_HOST}:${server.port}\n`);
  process.stdout.write(portLine(server.port));
  // The user machine lives in this process too, and reaches data as it would from another machine:
  // by requests. The stop ends its follower before it closes the listener.
  const follower = followData({
    address: { baseUrl: `http://${LOOPBACK_HOST}:${server.port}`, token: launch.token },
    hello: {
      programVersion: manifest.version,
      system: process.platform,
      contract: MACHINE_CONTRACT,
    },
    onState: linkJournal(writeJournal),
  });
  return { server, data, follower, stopAsked: stop.promise };
}

function failToStart(error: unknown): void {
  const reason = error instanceof Error ? error.message : String(error);
  // The exit waits until standard error has taken the line, or the shell's log could lose why.
  process.stderr.write(`backend: cannot start: ${reason}\n`, () => {
    process.exit(1);
  });
}

async function stopWhenAsked({ server, data, follower, stopAsked }: StartedBackend): Promise<void> {
  await stopAsked;
  writeJournal('backend: stop asked\n');
  // Before the listener closes: a follower still at work would take that close for a break,
  // journal it and try again.
  follower.stop();
  const end = await runStop(stopSteps(server, data), writeJournal);
  exitAfterLastLine(end, process.stderr, (code) => process.exit(code));
}

async function run(): Promise<void> {
  let backend: StartedBackend;
  try {
    backend = await start();
  } catch (error) {
    failToStart(error);
    return;
  }
  await stopWhenAsked(backend);
}

await run();
