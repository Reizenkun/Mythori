/** The SQLSTATE of a row that leaves a required column empty. */
export const NOT_NULL_VIOLATION = '23502';
/** The SQLSTATE of a row a CHECK constraint refused. */
export const CHECK_VIOLATION = '23514';
/** The SQLSTATE of a row whose key another row already holds. */
export const UNIQUE_VIOLATION = '23505';
/** The SQLSTATE of a row that names a row that is not there, or of a delete of a row others name. */
export const FOREIGN_KEY_VIOLATION = '23503';

function codeOf(error: unknown): unknown {
  // drizzle wraps the driver's error: the database's code is on the cause.
  const cause = error instanceof Error ? error.cause : undefined;
  if (typeof cause !== 'object' || cause === null || !('code' in cause)) {
    return undefined;
  }
  return cause.code;
}

/**
 * The SQLSTATE the database refused a statement with, or 'ok' when it took it. An error the
 * database did not give is thrown on: it is no answer about the table.
 */
export async function sqlState(statement: PromiseLike<unknown>): Promise<string> {
  try {
    await statement;
    return 'ok';
  } catch (error) {
    const code = codeOf(error);
    if (typeof code !== 'string') {
      throw error;
    }
    return code;
  }
}
