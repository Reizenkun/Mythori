import { randomUUID } from 'node:crypto';
import type { Database, LocalDatabase, LocalDatabaseSetup } from '@mythori/data/database/index.ts';
import { reasonOf } from '@mythori/data/errors/index.ts';
import { createEventStore, EventHub } from '@mythori/data/events/index.ts';
import { roleWaits } from '@mythori/data/model-calls/index.ts';
import type { Loop, LoopSetup } from '@mythori/data/queue/index.ts';
import { createQueue, createRegistry } from '@mythori/data/queue/index.ts';
import { createRunControl } from '@mythori/data/runs/index.ts';
import type { JournalWrite } from '@mythori/data/unexpected-error/index.ts';
import type { OpenData, OpenDataParts } from '../../types/open-data.ts';
import { recordBody } from '../journal-text.ts';
import { loopFaultJournal } from './loop-faults.ts';

/**
 * How long the queue's loop may take to stop before the database is closed without it. A work that
 * does not hear its abort is given up by the loop after 10 s, inside this limit.
 */
export const LOOP_STOP_LIMIT_MS = 20_000;

/** The stop of one loop. */
interface LoopStop {
  /**
   * Asks the loop to stop, once. The same promise for every call: resolved when the loop ended
   * with no job in hand, rejected with those still in hand when it ended with any.
   */
  ask(): Promise<void>;
  /**
   * Asks, unless it is asked, and waits until LOOP_STOP_LIMIT_MS after the ask: whether the loop
   * ended. Never rejects, and makes no promise that can.
   */
  endsInTime(): Promise<boolean>;
  /** Whether ask() was ever called: its caller is told how the loop ended. */
  hasAsker(): boolean;
}

/**
 * Opens a database together with what works on it, and starts the queue's loop there. One hub
 * serves the whole program: an event published on another hub would reach no stream of this one.
 * The hub and the loop wait for the removal of old events; one not answered in time may still land
 * after, and a stream then sends a reset to a client that missed them. The parts are read here,
 * once, and the kinds of job are made in each open; a kind with no name, or a name two kinds share,
 * fails the open, and its database is closed.
 */
export function dataOpener(parts: OpenDataParts): (setup: LocalDatabaseSetup) => Promise<OpenData> {
  const { open, removeOldEvents, startLoop, kinds, limits, journal } = parts;
  const tell = unthrowing(journal);
  // One name for one start of the program: the jobs it claims carry it.
  const worker = `backend-${randomUUID()}`;
  return async (setup) => {
    const database = await open(setup);
    // Each open counts its loop's faults apart: its close writes the counts still held. It is given
    // the journal as it is: a line the journal did not take must not count as written.
    const faults = loopFaultJournal(journal, Date.now);
    try {
      const { db, account } = database;
      await clearOldEvents(removeOldEvents, db, tell);
      const hub = new EventHub(createEventStore(db));
      const control = createRunControl({ db, hub });
      const queue = createQueue(db);
      const registry = createRegistry(kinds({ db, hub }));
      const onFault = faults.sink;
      // The time is read at each call: a role that waits at one claim may be free at the next.
      const waiting: LoopSetup['waiting'] = (workspaceId) => roleWaits(db, workspaceId, new Date());
      // No timing is given. The loop's own drain limit is longer than LOOP_STOP_LIMIT_MS, so the loop
      // goes on waiting for its jobs for as long as the backend waits for the loop; the jobs still in
      // hand then are named here. A shorter drain limit would end that wait early, and the loop's
      // waits after a lost lead and a failed cycle with it.
      const loop = startLoop({ queue, control, registry, hub, limits, waiting, worker, onFault });
      const loopStop = stopOf(loop, tell);
      let closing: Promise<void> | null = null;
      const close = (): Promise<void> => {
        closing ??= closeInOrder({ database, loop, loopStop, faults, tell });
        return closing;
      };
      return { db, account, hub, control, stopLoop: loopStop.ask, close };
    } catch (error) {
      await closeUnstarted(database, tell);
      throw error;
    }
  };
}

/** A journal whose own failure is dropped: a line it does not take keeps nothing from closing. */
function unthrowing(journal: JournalWrite): JournalWrite {
  return (text) => {
    try {
      journal(text);
    } catch {
      // The line is lost: the journal is the only place to tell it.
    }
  };
}

/** Removes the old events. Never rejects: a failure is told, and keeps nothing from opening. */
async function clearOldEvents(
  remove: OpenDataParts['removeOldEvents'],
  db: Database,
  tell: JournalWrite,
): Promise<void> {
  try {
    await remove(db);
  } catch (error) {
    tell(`backend: the removal of old events failed: ${recordBody(reasonOf(error))}\n`);
  }
}

/** "2 jobs still in hand: 7, 9" */
function jobsLeft(ids: readonly number[]): string {
  return `${ids.length} jobs still in hand: ${ids.join(', ')}`;
}

function stopOf(loop: Loop, tell: JournalWrite): LoopStop {
  // The loop's own end, which never rejects, and what a caller of ask() is told of it.
  let ending: Promise<void> | null = null;
  let told: Promise<void> | null = null;
  let askedAt = 0;
  let hasEnded = false;
  const stopOnce = async (): Promise<void> => {
    askedAt = performance.now();
    try {
      await loop.stop();
    } catch (error) {
      tell(`backend: the queue's loop failed to stop: ${recordBody(reasonOf(error))}\n`);
    }
    hasEnded = true;
  };
  const end = (): Promise<void> => {
    ending ??= stopOnce();
    return ending;
  };
  const endInOrder = async (): Promise<void> => {
    await end();
    const left = loop.inHand();
    if (left.length > 0) {
      throw new Error(`it stopped with ${jobsLeft(left)}`);
    }
  };
  const ask = (): Promise<void> => {
    told ??= endInOrder();
    return told;
  };
  const endsInTime = async (): Promise<boolean> => {
    // Not ask(): with no caller of its own, what it gives would be a rejection nobody handles.
    const ended = end();
    // A loop that ended long after it was asked has ended all the same.
    if (hasEnded) {
      return true;
    }
    const leftMs = LOOP_STOP_LIMIT_MS - (performance.now() - askedAt);
    return leftMs > 0 && (await endsWithin(ended, leftMs));
  };
  return { ask, endsInTime, hasAsker: () => told !== null };
}

/** Whether the promise, which never rejects, resolves within the limit. */
async function endsWithin(ended: Promise<void>, limitMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ranOut = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), limitMs);
  });
  try {
    return await Promise.race([ended.then(() => true), ranOut]);
  } finally {
    clearTimeout(timer);
  }
}

/** What is wrong with a loop the database is about to be closed under; null when nothing is. */
function faultOf(hasEnded: boolean, left: readonly number[]): string | null {
  if (hasEnded) {
    return left.length === 0 ? null : `the queue's loop stopped with ${jobsLeft(left)}`;
  }
  const late = `the queue's loop had not stopped ${LOOP_STOP_LIMIT_MS} ms after it was asked`;
  return left.length === 0 ? late : `${late}, with ${jobsLeft(left)}`;
}

/**
 * Stops the loop before the database it works on is closed. A loop that does not stop in time is
 * passed by, and one that ended with jobs in hand is closed under: the jobs are named first, and a
 * close that no stop came before then rejects once the database is closed.
 */
async function closeInOrder(open: {
  database: LocalDatabase;
  loop: Loop;
  loopStop: LoopStop;
  faults: { flush(): void };
  tell: JournalWrite;
}): Promise<void> {
  const { database, loop, loopStop, faults, tell } = open;
  const hasEnded = await loopStop.endsInTime();
  const fault = faultOf(hasEnded, loop.inHand());
  if (fault !== null) {
    tell(`backend: ${fault}; the database is closed ${hasEnded ? 'under them' : 'without it'}\n`);
  }
  faults.flush();
  await database.close();
  if (fault !== null && !loopStop.hasAsker()) {
    throw new Error(fault);
  }
}

/** Closes a database whose loop did not start. Never rejects: the loop's own error is what is told. */
async function closeUnstarted(database: LocalDatabase, tell: JournalWrite): Promise<void> {
  try {
    await database.close();
  } catch (error) {
    const reason = recordBody(reasonOf(error));
    tell(
      `backend: the database could not be closed after the queue's loop did not start: ${reason}\n`,
    );
  }
}
