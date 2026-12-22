import { randomUUID } from 'node:crypto';
import type { LocalDatabase, LocalDatabaseSetup } from '@mythori/data/database/index.ts';
import { reasonOf } from '@mythori/data/errors/index.ts';
import { createEventStore, EventHub } from '@mythori/data/events/index.ts';
import type { Loop } from '@mythori/data/queue/index.ts';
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

/**
 * How long the loop waits at a stop for its jobs in hand before it names in the journal those
 * still out. Longer than the 10 s after which a work that ignores its abort is given up, and 5 s
 * inside LOOP_STOP_LIMIT_MS, the most the release of the lead takes after it: the names are
 * written before the loop is passed by.
 */
const LOOP_DRAIN_LIMIT_MS = 15_000;

/** The stop of one loop. */
interface LoopStop {
  /** Asks the loop to stop, once, and resolves at its end. Never rejects. */
  ask(): Promise<void>;
  /** Asks, unless it is asked, and waits until LOOP_STOP_LIMIT_MS after the ask: whether it ended. */
  endsInTime(): Promise<boolean>;
}

/**
 * Opens a database together with what works on it, and starts the queue's loop there. One hub
 * serves the whole program: an event published on another hub would reach no stream of this one.
 * The parts are read here, once; a kind with no name, or a name two kinds share, throws here,
 * before any database is opened.
 */
export function dataOpener(parts: OpenDataParts): (setup: LocalDatabaseSetup) => Promise<OpenData> {
  const { open, startLoop, limits, waiting, journal } = parts;
  const tell = unthrowing(journal);
  const registry = createRegistry(parts.kinds);
  // One name for one start of the program: the jobs it claims carry it.
  const worker = `backend-${randomUUID()}`;
  return async (setup) => {
    const database = await open(setup);
    // Each open counts its loop's faults apart: its close writes the counts still held. It is given
    // the journal as it is: a line the journal did not take must not count as written.
    const faults = loopFaultJournal(journal, Date.now);
    try {
      const { db, account } = database;
      const hub = new EventHub(createEventStore(db));
      const control = createRunControl({ db, hub });
      const queue = createQueue(db);
      const onFault = faults.sink;
      const loop = startLoop({
        queue,
        control,
        registry,
        hub,
        limits,
        waiting,
        worker,
        onFault,
        timing: { drainLimitMs: LOOP_DRAIN_LIMIT_MS },
      });
      const loopStop = stopOf(loop, tell);
      let closing: Promise<void> | null = null;
      const close = (): Promise<void> => {
        closing ??= closeInOrder({ database, loopStop, faults, tell });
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

function stopOf(loop: Loop, tell: JournalWrite): LoopStop {
  let ending: Promise<void> | null = null;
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
  const ask = (): Promise<void> => {
    ending ??= stopOnce();
    return ending;
  };
  const endsInTime = async (): Promise<boolean> => {
    const ended = ask();
    // A loop that ended long after it was asked has ended all the same.
    if (hasEnded) {
      return true;
    }
    const leftMs = LOOP_STOP_LIMIT_MS - (performance.now() - askedAt);
    return leftMs > 0 && (await endsWithin(ended, leftMs));
  };
  return { ask, endsInTime };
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

/**
 * Stops the loop before the database it works on is closed. A loop that does not stop in time is
 * passed by: it still holds connections, and the database's close tells of them.
 */
async function closeInOrder(open: {
  database: LocalDatabase;
  loopStop: LoopStop;
  faults: { flush(): void };
  tell: JournalWrite;
}): Promise<void> {
  const { database, loopStop, faults, tell } = open;
  if (!(await loopStop.endsInTime())) {
    tell(
      `backend: the queue's loop had not stopped ${LOOP_STOP_LIMIT_MS} ms after it was asked; ` +
        'the database is closed without it\n',
    );
  }
  faults.flush();
  await database.close();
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
