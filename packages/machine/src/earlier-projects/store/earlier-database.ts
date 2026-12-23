import { constants, DatabaseSync } from 'node:sqlite';
import type { EarlierOpen } from '../types/earlier.ts';
import { EARLIER_QUERIES } from './read-rows.ts';

// The only tables a query may read. The file also holds a table of model services with their
// keys: it is not here, so neither a query nor a view that reaches it is ever run.
const ALLOWED_TABLES: ReadonlySet<string> = new Set([
  'app_projects',
  'app_adapter_versions',
  'app_scenes',
  'app_scene_edges',
  'app_lines',
  'app_line_revisions',
  'app_jobs',
  'app_job_attempts',
  'app_suggestions',
  'app_run_events',
  'app_step_profiles',
  'app_translation_memory',
  'app_merge_groups',
  'app_window_profiles',
  'app_characters',
  'app_glossary',
  'app_address',
  // SQLite's own: the entries of a JSON text that a query gives it.
  'json_each',
]);

const NODE_WITH_DESERIALIZE = '24.16';

// Two bytes of the head tell how the file is written and read: both are 2 for a write-ahead
// journal, both 1 for a rollback journal.
const WRITE_VERSION_INDEX = 18;
const READ_VERSION_INDEX = 19;
const WRITE_AHEAD = 2;
const ROLLBACK = 1;

// SQLite's own numbers: a missing table or column, a damaged file, a file that is no database.
const OTHER_FORMAT_NUMBERS: ReadonlySet<unknown> = new Set([1, 11, 26]);

/**
 * Opens the bytes of the file as a database in memory, where every query of this part can be
 * asked and nothing else: SQLite asks the list above about every table a statement touches,
 * through a view too, and refuses the statement before it runs. Two bytes of the head may be
 * changed in the memory given. The caller closes the database.
 */
export function openEarlier(bytes: Uint8Array): EarlierOpen {
  if (typeof DatabaseSync.prototype.deserialize !== 'function') {
    return {
      kind: 'refused',
      reason: 'cannot_know',
      detail: `this Node.js (${process.version}) cannot read a database from memory: run it with ${NODE_WITH_DESERIALIZE} or later`,
    };
  }
  const isModeKnown = leaveWriteAheadMode(bytes);
  if (!isModeKnown) {
    return otherFormat('its head names neither of the two journals');
  }
  const database = new DatabaseSync(':memory:');
  try {
    // Otherwise a large sort goes through temporary files, with texts of the lines in them.
    database.exec('pragma temp_store = memory');
    database.deserialize(bytes);
    database.setAuthorizer(verdictOn);
    // A query is held against the tables when it is prepared: a missing one is told here.
    for (const query of EARLIER_QUERIES) {
      database.prepare(query);
    }
    return { kind: 'opened', database };
  } catch (error) {
    database.close();
    return refusalOf(error);
  }
}

/**
 * Makes a write-ahead file one with a rollback journal: SQLite opens no other from memory. It is
 * sound because the bytes were read when no change waited in a journal, and the two kinds differ
 * in nothing else. False when the file is of neither kind: SQLite reads some of those too, by
 * rules this part does not know.
 */
function leaveWriteAheadMode(bytes: Uint8Array): boolean {
  const writeVersion = bytes[WRITE_VERSION_INDEX];
  const readVersion = bytes[READ_VERSION_INDEX];
  if (writeVersion !== readVersion) {
    return false;
  }
  if (writeVersion === WRITE_AHEAD) {
    bytes[WRITE_VERSION_INDEX] = ROLLBACK;
    bytes[READ_VERSION_INDEX] = ROLLBACK;
    return true;
  }
  return writeVersion === ROLLBACK;
}

function verdictOn(action: number, table: string | null): number {
  if (action === constants.SQLITE_SELECT || action === constants.SQLITE_FUNCTION) {
    return constants.SQLITE_OK;
  }
  const isAllowedRead =
    action === constants.SQLITE_READ && table !== null && ALLOWED_TABLES.has(table);
  return isAllowedRead ? constants.SQLITE_OK : constants.SQLITE_DENY;
}

function otherFormat(cause: string): EarlierOpen {
  return {
    kind: 'refused',
    reason: 'not_this_format',
    detail: `the file is not a whole database of the program's earlier generation (${cause}): check the path`,
  };
}

// Only statements were prepared, so SQLite's words name tables and columns and never a value.
// `errcode` is SQLite's own number; the `code` of the same error is Node's word for all of them.
function refusalOf(error: unknown): EarlierOpen {
  const number = (error as { errcode?: number }).errcode;
  const text = error instanceof Error ? error.message : String(error);
  const cause = number === undefined ? text : `SQLite error ${number}: ${text}`;
  if (OTHER_FORMAT_NUMBERS.has(number)) {
    return otherFormat(cause);
  }
  return {
    kind: 'refused',
    reason: 'read_failed',
    detail: `the file was read, but it could not be opened as a database (${cause})`,
  };
}
