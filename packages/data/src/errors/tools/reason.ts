import { DrizzleQueryError } from 'drizzle-orm/errors';

/** What stands in for a thrown value whose text cannot be read. */
export const UNREADABLE_REASON = 'an error whose text cannot be read';

/** The longest reason in characters, before the cut mark: it goes to messages, logs and columns. */
const REASON_LIMIT = 2000;
const CUT_MARK = '... (cut)';
/** How deep inner reasons and causes are read, counted together. */
const DEPTH_LIMIT = 8;
/** How many inner reasons are read in all: an aggregate can hold itself many times over. */
const INNER_LIMIT = 100;

const NO_MESSAGE = 'an error with no message';
const NO_TEXT = 'a thrown string with no text';
const THROWN_OBJECT = 'a thrown object';
const THROWN_FUNCTION = 'a thrown function';
const QUERY_FAILED = 'a database query failed';

/** What a reading has used up and dropped so far. */
interface Reading {
  /** How many inner reasons may still be read. */
  left: number;
  isAnyLeftOut: boolean;
  isAnyCut: boolean;
}

/**
 * A reason, or null where the count ran out before an aggregate gave anything: such an aggregate
 * gives no part, and the whole text says that more was left out.
 */
type Part = string | null;

/**
 * The reason of a failure as text for a message, a log or a column. Never throws, never blank,
 * at most REASON_LIMIT characters and the cut mark, with no null character and no lone surrogate.
 */
export function reasonOf(error: unknown): string {
  const reading: Reading = { left: INNER_LIMIT, isAnyLeftOut: false, isAnyCut: false };
  // Null comes back only from a reading the count cut short, and here the count starts full.
  const reason = readReason(error, 0, reading) ?? NO_MESSAGE;
  const whole = reading.isAnyLeftOut ? `${reason}; and more` : reason;
  const shown = kept(whole, reading);
  const marked = reading.isAnyCut ? `${shown}${CUT_MARK}` : shown;
  // A text column of PostgreSQL keeps no null character, and a lone surrogate has no UTF-8 form.
  return marked.replaceAll('\u0000', '\uFFFD').toWellFormed();
}

function readReason(value: unknown, depth: number, reading: Reading): Part {
  try {
    if (value instanceof DrizzleQueryError) {
      return readFailedQuery(value, depth, reading);
    }
    if (value instanceof Error) {
      return readError(value, depth, reading);
    }
    if (typeof value === 'string') {
      return isBlank(value) ? NO_TEXT : kept(value, reading);
    }
    if (typeof value === 'object' && value !== null) {
      return readObject(value, THROWN_OBJECT, reading);
    }
    if (typeof value === 'function') {
      return readObject(value, THROWN_FUNCTION, reading);
    }
    // A number, a bigint, a boolean, a symbol, null or undefined: a text of its own, never blank.
    return kept(String(value), reading);
  } catch {
    return UNREADABLE_REASON;
  }
}

/** A failed query's own message holds its statement and the values given to it: never read. */
function readFailedQuery(error: DrizzleQueryError, depth: number, reading: Reading): Part {
  const cause: unknown = error.cause;
  if (cause === undefined || depth === DEPTH_LIMIT) {
    return QUERY_FAILED;
  }
  return readReason(cause, depth + 1, reading);
}

function readError(error: Error, depth: number, reading: Reading): Part {
  const message = textMessageOf(error);
  if (message !== null) {
    return kept(message, reading);
  }
  // A name with several addresses, such as localhost, fails as an AggregateError whose own
  // message is empty: its reasons are inside.
  if (error instanceof AggregateError) {
    return readAggregate(error, depth, reading);
  }
  return readBlankError(error, depth, reading);
}

function readAggregate(error: AggregateError, depth: number, reading: Reading): Part {
  const inner: unknown = error.errors;
  if (depth === DEPTH_LIMIT || !Array.isArray(inner)) {
    return UNREADABLE_REASON;
  }
  const parts: string[] = [];
  for (const each of inner) {
    if (reading.left === 0) {
      reading.isAnyLeftOut = true;
      break;
    }
    reading.left -= 1;
    const part = readReason(each, depth + 1, reading);
    if (part !== null) {
      parts.push(part);
    }
  }
  if (parts.length > 0) {
    return parts.join('; ');
  }
  // Each inner value gives a part unless the count ran out in it.
  const isLeftOut = inner.length > 0;
  return isLeftOut ? null : readBlankError(error, depth, reading);
}

function readBlankError(error: Error, depth: number, reading: Reading): Part {
  const cause: unknown = error.cause;
  const canReadCause = cause !== undefined && depth < DEPTH_LIMIT;
  if (canReadCause) {
    return readReason(cause, depth + 1, reading);
  }
  const name: unknown = error.name;
  const isNamed = typeof name === 'string' && !isBlank(name) && name !== 'Error';
  return isNamed ? `${NO_MESSAGE} (${kept(name, reading)})` : NO_MESSAGE;
}

/**
 * The text of an object or a function comes from its own code, which can throw, lie or give
 * blanks: only a message of text is read, and otherwise the given kind.
 */
function readObject(value: object, kind: string, reading: Reading): string {
  const message = textMessageOf(value);
  return message === null ? kind : kept(message, reading);
}

/**
 * The value's message when it is text that is not blank, else null. A message of another kind is
 * no message: its text would come from its own code, as an object's does.
 */
function textMessageOf(value: object): string | null {
  const message: unknown = Reflect.get(value, 'message');
  const isText = typeof message === 'string' && !isBlank(message);
  return isText ? message : null;
}

function isBlank(text: string): boolean {
  return text.trim() === '';
}

/** The text cut to the limit; the reading remembers that something was cut. */
function kept(text: string, reading: Reading): string {
  if (text.length <= REASON_LIMIT) {
    return text;
  }
  reading.isAnyCut = true;
  return text.slice(0, REASON_LIMIT);
}
