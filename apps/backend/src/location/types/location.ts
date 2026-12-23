import type { LocalDatabaseSetup } from '@mythori/data/database/index.ts';
import type { MasterKey } from '@mythori/data/keys/index.ts';
import type { JournalWrite } from '@mythori/data/unexpected-error/index.ts';
import type {
  checkDataFolder,
  FolderProblem,
  lookAtFolder,
  readRecord,
  recordChoice,
} from '@mythori/machine/src/data-folder/index.ts';
import type { LocationAnswer } from '@mythori/shared/types/location.ts';
import type { OpenData } from '../../types/open-data.ts';

/** What the holder of the local data starts from. */
export interface LocalDataSetup {
  /** The shell's own folder, which holds the record of the chosen data folder. */
  serviceFolder: string;
  /** The folder the program is installed in; the data folder it offers lies inside it. */
  programFolder: string;
  journal: JournalWrite;
  open: (setup: LocalDatabaseSetup) => Promise<OpenData>;
  /** The machine's work on the data folder: the record, the look at a folder and the check. */
  folders: {
    readRecord: typeof readRecord;
    lookAtFolder: typeof lookAtFolder;
    checkDataFolder: typeof checkDataFolder;
    recordChoice: typeof recordChoice;
  };
}

/**
 * What became of a chosen folder: its database opens; no choice is asked now; the check refused
 * it; or it passed, but its record could not be written.
 */
export type ChooseOutcome =
  | { kind: 'opening'; folder: string }
  | { kind: 'not_asked' }
  | { kind: 'refused'; problem: FolderProblem }
  | { kind: 'not_recorded'; cause: string };

/** The data folder of this machine and the database in it, from the first start on. */
export interface LocalData {
  location(): LocationAnswer;
  /** The open database; null until it is ready and after close(). */
  database(): OpenData | null;
  choose(folder: string): Promise<ChooseOutcome>;
  /**
   * Stops the queue's loop of the open database, which stays open, and waits for its end; with no
   * database open it resolves at once. It rejects when that loop ended with jobs still in hand.
   */
  stopLoop(): Promise<void>;
  /** Closes the database for good: no choice is taken after it. */
  close(): Promise<void>;
}

/** What the app's routes stand on: the local data and the key of the service keys. */
export interface AppBacking {
  data: LocalData;
  masterKey: MasterKey;
}
