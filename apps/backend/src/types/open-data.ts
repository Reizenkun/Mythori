import type { LocalDatabase, LocalDatabaseSetup } from '@mythori/data/database/index.ts';
import type { EventHub } from '@mythori/data/events/index.ts';
import type { RunControl } from '@mythori/data/runs/index.ts';

/** The open database and what works on it. */
export interface OpenData extends LocalDatabase {
  hub: EventHub;
  control: RunControl;
}

/** What the open data is made with. */
export interface OpenDataParts {
  open: (setup: LocalDatabaseSetup) => Promise<LocalDatabase>;
}
