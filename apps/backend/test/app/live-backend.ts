import type { EventHub, EventListener } from '@mythori/data/events/index.ts';
import { removeOldEvents } from '@mythori/data/events/index.ts';
import type { Loop, LoopSetup } from '@mythori/data/queue/index.ts';
import { startLoop } from '@mythori/data/queue/index.ts';
import type { TestDatabase } from '@mythori/data/test-database/index.ts';
import { LAUNCH_TOKEN_HEADER } from '@mythori/shared/tools/launch-token.ts';
import { buildApp, escapedErrorAnswer } from '../../src/app.ts';
import { LOOPBACK_HOST, listenLoopback } from '../../src/system/listen.ts';
import { dataOpener } from '../../src/tools/open-data/open-data.ts';
import type { LocalAddress } from '../../src/types/launch.ts';
import type { OpenData, OpenDataParts } from '../../src/types/open-data.ts';
import { readyBacking } from '../location/fake-data.ts';

/**
 * How long a test waits for one thing to come over the socket: under the load of a full run a
 * step that takes milliseconds on a quiet machine takes seconds.
 */
export const FRAME_WAIT_MS = 30_000;
/** Longer than four such waits, so that a wait that ran out says what it waited for. */
export const SOCKET_TEST_TIMEOUT_MS = 4 * FRAME_WAIT_MS + 10_000;

const TOKEN = 'd'.repeat(64);
const WINDOW_ORIGIN = 'http://tauri.localhost';

/** What the queue's loop of a live backend works, and how many of it at once. */
interface LoopParts {
  /** No kind when left out. */
  kinds?: OpenDataParts['kinds'];
  /** The loop's defaults when left out. */
  limits?: LoopSetup['limits'];
}

/** The app on a real port over a test database, with the queue's loop running. */
interface LiveBackend {
  baseUrl: string;
  /** The launch token's header, which every request needs. */
  headers: Record<string, string>;
  data: OpenData;
  /** Every text the app and the loop wrote to their journal. */
  journal: string[];
  /** How many listeners of the hub are not removed yet. */
  listeners(): number;
  /** The queue's loop the open data started. */
  loop(): Loop | undefined;
  /**
   * Closes the listener, then stops the loop; a second call gives the first one's promise. The
   * database is the test file's to close.
   */
  close(): Promise<void>;
}

/** Wraps the hub's subscribe and gives a function that counts the listeners not yet removed. */
function countListeners(hub: EventHub): () => number {
  const listening = new Set<EventListener>();
  const subscribe = hub.subscribe.bind(hub);
  hub.subscribe = (listener) => {
    const unsubscribe = subscribe(listener);
    listening.add(listener);
    return () => {
      listening.delete(listener);
      unsubscribe();
    };
  };
  return () => listening.size;
}

/** Serves the test database as the program serves its own, on a free port of the loopback address. */
export async function liveBackend(
  database: TestDatabase,
  { kinds = () => [], limits = async () => ({}) }: LoopParts = {},
): Promise<LiveBackend> {
  const { db, userId, workspaceId, dataFolder } = database;
  const journal: string[] = [];
  const write = (text: string): void => {
    journal.push(text);
  };
  // Its close leaves the test database open: the file's next backend stands on it.
  const opened = { db, account: { userId, workspaceId }, close: async () => undefined };
  let loop: Loop | undefined;
  const open = dataOpener({
    open: async () => opened,
    removeOldEvents,
    startLoop: (setup) => {
      loop = startLoop(setup);
      return loop;
    },
    kinds,
    limits,
    journal: write,
  });
  const data = await open({ dataFolder, onLog: () => undefined });
  const listeners = countListeners(data.hub);
  const local: LocalAddress = { token: TOKEN, windowOrigin: WINDOW_ORIGIN, port: 0 };
  const app = buildApp(local, readyBacking(data), write);
  const server = await listenLoopback(app, escapedErrorAnswer(local, write));
  local.port = server.port;
  const closeAll = async (): Promise<void> => {
    try {
      await server.close();
    } finally {
      await data.close();
    }
  };
  let closing: Promise<void> | null = null;
  return {
    baseUrl: `http://${LOOPBACK_HOST}:${server.port}`,
    headers: { [LAUNCH_TOKEN_HEADER]: TOKEN },
    data,
    journal,
    listeners,
    loop: () => loop,
    close: () => {
      closing ??= closeAll();
      return closing;
    },
  };
}
