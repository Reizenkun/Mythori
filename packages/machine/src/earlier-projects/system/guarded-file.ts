import { constants, DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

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
]);

/**
 * Opens the copy for reading, gives it to `read` and closes it. SQLite asks the list above about
 * every table a statement touches, through a view too, and refuses the statement before it runs.
 */
export function readGuarded<T>(copyPath: string, read: (database: DatabaseSync) => T): T {
  const database = new DatabaseSync(addressOf(copyPath), { readOnly: true });
  try {
    database.setAuthorizer(verdictOn);
    return read(database);
  } finally {
    database.close();
  }
}

// Immutable: the file keeps its write-ahead mode, and an ordinary reader of such a file makes a
// journal and a shared-memory file beside it.
function addressOf(copyPath: string): URL {
  const address = pathToFileURL(copyPath);
  address.searchParams.set('mode', 'ro');
  address.searchParams.set('immutable', '1');
  return address;
}

function verdictOn(action: number, table: string | null): number {
  if (action === constants.SQLITE_SELECT || action === constants.SQLITE_FUNCTION) {
    return constants.SQLITE_OK;
  }
  const isAllowedRead =
    action === constants.SQLITE_READ && table !== null && ALLOWED_TABLES.has(table);
  return isAllowedRead ? constants.SQLITE_OK : constants.SQLITE_DENY;
}
