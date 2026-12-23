import type { EarlierReadRefusal } from '../types/earlier-read.ts';

const LISTED = 20;
const MESSAGE_CHARACTERS = 200;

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
 * What failed, for a message. `errcode` is SQLite's own number; the `code` of the same error is
 * Node's word for all of them.
 */
export function causeOf(error: unknown): string {
  if (!(error instanceof Error)) {
    return cut(String(error), MESSAGE_CHARACTERS);
  }
  const number = (error as { errcode?: number }).errcode;
  const kind = number === undefined ? error.name : `SQLite error ${number}`;
  return `${kind}: ${cut(error.message, MESSAGE_CHARACTERS)}`;
}
