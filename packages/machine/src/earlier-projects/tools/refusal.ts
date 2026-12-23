import type { EarlierReadRefusal } from '../types/earlier-read.ts';

const LISTED = 20;
const MESSAGE_CHARACTERS = 200;
const KIND_CHARACTERS = 60;
const UNREADABLE = 'a failure whose text cannot be read';

/** Ends the mapping from any depth with the answer the caller gets; it never leaves the reading. */
export class EarlierRefusal extends Error {
  readonly reason: EarlierReadRefusal;

  constructor(reason: EarlierReadRefusal, detail: string) {
    super(detail);
    this.reason = reason;
  }
}

/** A text for a message: one from the file has no limit of its own. */
export function cut(text: string, characters: number): string {
  return text.length <= characters ? text : `${text.slice(0, characters).toWellFormed()}…`;
}

/** The first of many findings, and how many more there are. */
export function listed(findings: readonly string[]): string {
  const rest = findings.length - LISTED;
  const shown = findings.slice(0, LISTED).join(', ');
  return rest > 0 ? `${shown} and ${rest} more` : shown;
}

/**
 * What failed, for a message: never blank. Anything can be thrown, and a look at it may throw
 * again, which would end the program where this is called in the listener of a thread's error.
 */
export function causeOf(error: unknown): string {
  try {
    return textOfFailure(error) ?? UNREADABLE;
  } catch {
    return UNREADABLE;
  }
}

// `errcode` is SQLite's own number; the `code` of the same error is Node's word for all of them.
function textOfFailure(error: unknown): string | null {
  const isError = error instanceof Error;
  const text: unknown = isError ? error.message : error;
  if (typeof text !== 'string' || text.trim() === '') {
    return null;
  }
  const shown = cut(text, MESSAGE_CHARACTERS);
  if (!isError) {
    return shown;
  }
  const number = (error as { errcode?: number }).errcode;
  const kind = number === undefined ? error.name : `SQLite error ${number}`;
  return `${cut(kind, KIND_CHARACTERS)}: ${shown}`;
}
