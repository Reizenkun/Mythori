import type { Database, LocalDatabase, LocalDatabaseSetup } from '@mythori/data/database/index.ts';
import type { EventHub } from '@mythori/data/events/index.ts';
import type { JobKind, Loop, LoopSetup } from '@mythori/data/queue/index.ts';
import type { RunControl } from '@mythori/data/runs/index.ts';
import type { JournalWrite } from '@mythori/data/unexpected-error/index.ts';

/**
 * The open database and what works on it, the queue's loop among it: its close stops the loop
 * before it closes the database. A close that no call of stopLoop() came before rejects, once the
 * database is closed, when the loop was passed by or ended with jobs in hand.
 */
export interface OpenData extends LocalDatabase {
  hub: EventHub;
  control: RunControl;
  /**
   * Asks the queue's loop to stop and waits for its end. The same promise for every call; it
   * rejects, naming them, when the loop ended with jobs still in hand.
   */
  stopLoop(): Promise<void>;
}

/** What the open data is made with. */
export interface OpenDataParts {
  open: (setup: LocalDatabaseSetup) => Promise<LocalDatabase>;
  /** Removes the events too old to be kept; called once for each database opened. */
  removeOldEvents: (db: Database) => Promise<void>;
  startLoop: (setup: LoopSetup) => Loop;
  /**
   * Makes the kinds of job the loop works. Called once in each open, before its loop starts: the
   * loop may claim a job a killed program left before the open returns, so a kind is made with the
   * database and the hub it works on.
   */
  kinds: (open: { db: Database; hub: EventHub }) => readonly JobKind[];
  limits: LoopSetup['limits'];
  /**
   * Takes the loop's faults, a removal of old events that failed, and what went wrong as the loop
   * and the database were closed.
   */
  journal: JournalWrite;
}
