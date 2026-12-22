import { isInScope } from '../tools/stream.ts';
import type { EventBounds, EventScope, EventStore, HubEvent, NewEvent } from '../types/events.ts';

export const DAY_MS = 24 * 60 * 60 * 1000;

type StoredRow = HubEvent & { id: number };

interface HeldInsert {
  row: StoredRow;
  resolve: (answer: { id: number; createdAt: number }) => void;
  reject: (error: Error) => void;
}

/**
 * An event store over an array. While `isHolding` is true, an insert takes its id at the call,
 * as a database sequence does, but its row shows and its answer comes only when the test
 * releases it. While `isHoldingPages` is true, a page is chosen at the call, as a query sees
 * the table as it was when it started, and comes back only when the test releases it.
 */
export class MemoryEventStore implements EventStore {
  readonly rows: StoredRow[] = [];
  isHolding = false;
  isHoldingPages = false;
  readonly #held: HeldInsert[] = [];
  readonly #heldPages: (() => void)[] = [];
  #lastId = 0;

  get heldCount(): number {
    return this.#held.length;
  }

  get heldPageCount(): number {
    return this.#heldPages.length;
  }

  insert(event: NewEvent): Promise<{ id: number; createdAt: number }> {
    this.#lastId += 1;
    const row: StoredRow = { ...event, id: this.#lastId, createdAt: Date.now() };
    if (!this.isHolding) {
      this.rows.push(row);
      return Promise.resolve({ id: row.id, createdAt: row.createdAt });
    }
    return new Promise((resolve, reject) => {
      this.#held.push({ row, resolve, reject });
    });
  }

  /** Answers the newest held insert: a database may answer two inserts at once in either order. */
  releaseNewest(): void {
    const { row, resolve } = this.#takeNewest();
    this.rows.push(row);
    resolve({ id: row.id, createdAt: row.createdAt });
  }

  /** Fails the newest held insert; its id stays used, as a sequence's does. */
  failNewest(error: Error): void {
    const { reject } = this.#takeNewest();
    reject(error);
  }

  /** Answers the oldest held page. */
  releasePage(): void {
    const release = this.#heldPages.shift();
    if (release === undefined) {
      throw new Error('No page is held.');
    }
    release();
  }

  async page(scope: EventScope, afterId: number, limit: number): Promise<HubEvent[]> {
    const matching = this.rows.filter((row) => row.id > afterId && isInScope(row, scope));
    matching.sort((first, second) => first.id - second.id);
    const page = matching.slice(0, limit);
    if (this.isHoldingPages) {
      await new Promise<void>((resolve) => {
        this.#heldPages.push(resolve);
      });
    }
    return page;
  }

  async bounds(): Promise<EventBounds | null> {
    if (this.rows.length === 0) {
      return null;
    }
    const ids = this.rows.map((row) => row.id);
    return { oldest: Math.min(...ids), newest: Math.max(...ids) };
  }

  /**
   * Removes the rows below the first one younger than `keepDays` days; when every row is older,
   * all but the newest. So it removes a run of the lowest ids and never empties the table. Gives
   * how many rows it removed.
   */
  async prune(keepDays: number): Promise<number> {
    const youngFrom = Date.now() - keepDays * DAY_MS;
    const byId = [...this.rows].sort((first, second) => first.id - second.id);
    const firstYoung = byId.find((row) => row.createdAt >= youngFrom);
    const firstKept = firstYoung ?? byId.at(-1);
    if (firstKept === undefined) {
      return 0;
    }
    return this.#removeWhere((row) => row.id < firstKept.id);
  }

  /** Removes every row up to `lastRemovedId`, as pruning would remove the old ones. */
  removeUpTo(lastRemovedId: number): void {
    this.#removeWhere((row) => row.id <= lastRemovedId);
  }

  #takeNewest(): HeldInsert {
    const held = this.#held.pop();
    if (held === undefined) {
      throw new Error('No insert is held.');
    }
    return held;
  }

  #removeWhere(isRemoved: (row: StoredRow) => boolean): number {
    const kept = this.rows.filter((row) => !isRemoved(row));
    const removedCount = this.rows.length - kept.length;
    this.rows.splice(0, this.rows.length, ...kept);
    return removedCount;
  }
}
