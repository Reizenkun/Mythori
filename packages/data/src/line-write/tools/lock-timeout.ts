/** PostgreSQL's code for a lock that could not be had within the time allowed. */
const LOCK_NOT_AVAILABLE = '55P03';
/** How many causes down the code is looked for: drizzle gives the driver's error as a cause. */
const CAUSE_DEPTH_LIMIT = 5;

/**
 * Whether the error says that a wait for a lock ran out. Never throws: an error that cannot be
 * read is not one that says so.
 */
export function isLockTimeout(error: unknown): boolean {
  let value = error;
  try {
    for (let depth = 0; depth <= CAUSE_DEPTH_LIMIT; depth += 1) {
      if (typeof value !== 'object' || value === null) {
        return false;
      }
      if (Reflect.get(value, 'code') === LOCK_NOT_AVAILABLE) {
        return true;
      }
      value = Reflect.get(value, 'cause');
    }
  } catch {
    return false;
  }
  return false;
}
