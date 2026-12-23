import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { format } from 'node:util';
import { openLocalDatabase } from '@mythori/data/database/index.ts';
import { removeOldEvents } from '@mythori/data/events/index.ts';
import { masterKeyFromText } from '@mythori/data/keys/index.ts';
import type { JobKind } from '@mythori/data/queue/index.ts';
import { startLoop } from '@mythori/data/queue/index.ts';
import type { JournalWrite } from '@mythori/data/unexpected-error/index.ts';
import {
  checkDataFolder,
  lookAtFolder,
  RUNTIME_FOLDER,
  readRecord,
  recordChoice,
} from '@mythori/machine/src/data-folder/index.ts';
import { buildApp, escapedErrorAnswer } from '../../src/app.ts';
import { startLocalData } from '../../src/location/tools/local-data.ts';
import { LOOPBACK_HOST, listenLoopback } from '../../src/system/listen.ts';
import { jobKinds } from '../../src/tools/open-data/job-kinds.ts';
import { dataOpener } from '../../src/tools/open-data/open-data.ts';
import type { LocalAddress } from '../../src/types/launch.ts';
import type { OpenData } from '../../src/types/open-data.ts';
import type { OutputCapture, RealProgram } from './types/real-program.ts';

/** The launch token of the program: a request without it is refused. */
export const TOKEN = 'c'.repeat(64);

/**
 * Stands on both sides of the random characters of the temporary folder's name. No made-up key
 * may hold it: stays-out.test.ts refuses one that does.
 */
export const FENCE = '_';

/** The fixed part of the temporary folder's name. */
export const ROOT_NAME = `mythori-key-proof${FENCE}`;

/** The key the program keeps the services' keys under. */
export const MASTER_KEY = '7'.repeat(64);

const WINDOW_ORIGIN = 'http://tauri.localhost';
const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const;

/** What a test leaves on the machine until it is cleaned up. */
interface Traces {
  root: string | null;
  closers: (() => Promise<void>)[];
}

export function createTraces(): Traces {
  return { root: null, closers: [] };
}

/**
 * Closes every closer in its order, whatever each ends as, then removes the root. Throws the
 * first failure after all were tried.
 */
export async function closeTraces(traces: Traces): Promise<void> {
  const failures: unknown[] = [];
  const attempt = async (step: () => Promise<void>): Promise<void> => {
    try {
      await step();
    } catch (error) {
      failures.push(error);
    }
  };
  // Read as it stands at each turn: a journey past its limit may still note a closer.
  for (const close of traces.closers) {
    await attempt(close);
  }
  const { root } = traces;
  if (root !== null) {
    await attempt(() =>
      rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
    );
  }
  if (failures.length > 0) {
    throw failures[0];
  }
}

/**
 * Starts the real holder of the local data over a temporary root of its own, with no data folder
 * chosen yet, and the app in front of it on a loopback port. The queue's loop works the program's
 * own kinds of job and those given. Every folder and closer is noted in the traces as soon as it exists.
 */
export async function startRealProgram(
  traces: Traces,
  kinds: readonly JobKind[],
): Promise<RealProgram> {
  // Copied before the first wait: the caller's list may change while the folders are made.
  const worked = [...kinds];
  // The program repeats its folder's path in answers, in the journal and in the database's files,
  // and mkdtemp adds six letters or digits to the name. With a fence on both sides of them, a
  // piece of a key that held some of them would hold a fence too. One stretch escapes this: in the
  // JSON form of a Windows path the separator is two characters, so the six and `\\` make 8 with
  // no fence. No made-up key has such a piece.
  const made = await mkdtemp(join(tmpdir(), ROOT_NAME));
  traces.root = made;
  const root = join(made, FENCE);
  const programFolder = join(root, 'program');
  const serviceFolder = join(root, 'service');
  await mkdir(join(programFolder, RUNTIME_FOLDER), { recursive: true });
  await mkdir(serviceFolder);
  const journal: string[] = [];
  const write: JournalWrite = (text) => {
    journal.push(text);
  };
  const masterKey = masterKeyFromText(MASTER_KEY);
  const ownKinds = jobKinds(masterKey, write);
  const data = await startLocalData({
    serviceFolder,
    programFolder,
    journal: write,
    open: dataOpener({
      open: openLocalDatabase,
      removeOldEvents,
      startLoop,
      kinds: (opened) => [...ownKinds(opened), ...worked],
      limits: async () => ({}),
      journal: write,
    }),
    folders: { readRecord, lookAtFolder, checkDataFolder, recordChoice },
  });
  traces.closers.push(() => data.close());
  const local: LocalAddress = { token: TOKEN, windowOrigin: WINDOW_ORIGIN, port: 0 };
  const app = buildApp(local, { data, masterKey }, write);
  const server = await listenLoopback(app, escapedErrorAnswer(local, write));
  traces.closers.push(() => server.close());
  local.port = server.port;
  return { base: `http://${LOOPBACK_HOST}:${server.port}`, app, server, data, journal, root };
}

/** The program's open database and what works on it. Throws when none is open. */
export function openDataOf({ data }: RealProgram): OpenData {
  const database = data.database();
  if (database === null) {
    throw new Error('the database is not open');
  }
  return database;
}

/**
 * Records what goes to the process's two streams, which still get it, and to the console, whose
 * methods are replaced: the test runner's own console never reaches the streams.
 */
export function captureOutput(): OutputCapture {
  const pieces: string[] = [];
  const restores = [
    captureStream(process.stdout, pieces),
    captureStream(process.stderr, pieces),
    ...CONSOLE_METHODS.map((method) => captureConsole(method, pieces)),
  ];
  return {
    text: () => pieces.join(''),
    restore: () => {
      for (const restore of restores) {
        restore();
      }
    },
  };
}

function captureStream(stream: NodeJS.WriteStream, pieces: string[]): () => void {
  const original = stream.write;
  const recording = (chunk: string | Uint8Array, ...rest: unknown[]): boolean => {
    pieces.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
    return Reflect.apply(original, stream, [chunk, ...rest]);
  };
  stream.write = recording;
  return () => {
    stream.write = original;
  };
}

function captureConsole(method: (typeof CONSOLE_METHODS)[number], pieces: string[]): () => void {
  const original = console[method];
  console[method] = (...values: unknown[]) => {
    pieces.push(`${format(...values)}\n`);
  };
  return () => {
    console[method] = original;
  };
}
