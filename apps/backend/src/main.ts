import { openLocalDatabase } from '@mythori/data/database/index.ts';
import {
  checkDataFolder,
  lookAtFolder,
  readRecord,
  recordChoice,
} from '@mythori/machine/src/data-folder/index.ts';
import { followData } from '@mythori/machine/src/data-link/index.ts';
import { MACHINE_CONTRACT } from '@mythori/shared/contract/machine-link.ts';
import manifest from '../package.json' with { type: 'json' };
import { buildApp, escapedErrorAnswer } from './app.ts';
import { startLocalData } from './location/tools/local-data.ts';
import { writeJournal } from './system/journal.ts';
import { LOOPBACK_HOST, listenLoopback } from './system/listen.ts';
import { readLaunchLine } from './tools/launch-line.ts';
import { linkJournal } from './tools/link-journal.ts';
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
  // Awaited before the listen, so that no request is answered before the record of the data
  // folder is read; a database the record names goes on opening after the port line.
  const data = await startLocalData({
    serviceFolder: launch.serviceFolder,
    programFolder: launch.programFolder,
    journal: writeJournal,
    open: openLocalDatabase,
    folders: { readRecord, lookAtFolder, checkDataFolder, recordChoice },
  });
  const backing = { data, masterKey: launch.masterKey };
  const server = await listenLoopback(buildApp(local, backing), escapedErrorAnswer(local));
  local.port = server.port;
  process.stderr.write(`backend: listening on ${LOOPBACK_HOST}:${server.port}\n`);
  process.stdout.write(portLine(server.port));
  // The user machine lives in this process too, and reaches data as it would from another machine:
  // by requests. Its follower is not kept: the program has no stop of its own, and ends with it.
  followData({
    address: { baseUrl: `http://${LOOPBACK_HOST}:${server.port}`, token: launch.token },
    hello: {
      programVersion: manifest.version,
      system: process.platform,
      contract: MACHINE_CONTRACT,
    },
    onState: linkJournal(writeJournal),
  });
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
