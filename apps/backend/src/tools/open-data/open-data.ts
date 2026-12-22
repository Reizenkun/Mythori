import type { LocalDatabaseSetup } from '@mythori/data/database/index.ts';
import { createEventStore, EventHub } from '@mythori/data/events/index.ts';
import { createRunControl } from '@mythori/data/runs/index.ts';
import type { OpenData, OpenDataParts } from '../../types/open-data.ts';

/**
 * Opens a database together with what works on it. One hub serves the whole program: an event
 * published on another hub would reach no stream of this one.
 */
export function dataOpener(parts: OpenDataParts): (setup: LocalDatabaseSetup) => Promise<OpenData> {
  return async (setup) => {
    const database = await parts.open(setup);
    const { db, account } = database;
    const hub = new EventHub(createEventStore(db));
    const control = createRunControl({ db, hub });
    return { db, account, close: () => database.close(), hub, control };
  };
}
