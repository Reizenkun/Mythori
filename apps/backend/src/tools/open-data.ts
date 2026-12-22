import type { LocalDatabaseSetup } from '@mythori/data/database/index.ts';
import { createEventStore, EventHub } from '@mythori/data/events/index.ts';
import type { OpenData, OpenDataParts } from '../types/open-data.ts';

/**
 * Opens a database together with what works on it. One hub serves the whole program: an event
 * published on another hub would reach no stream of this one.
 */
export function dataOpener(parts: OpenDataParts): (setup: LocalDatabaseSetup) => Promise<OpenData> {
  return async (setup) => {
    const database = await parts.open(setup);
    return {
      db: database.db,
      account: database.account,
      close: () => database.close(),
      hub: new EventHub(createEventStore(database.db)),
    };
  };
}
