import { DrizzleQueryError } from 'drizzle-orm/errors';
import type { ProcessFault, UnexpectedFailure } from '../types/unexpected-error.ts';

// A message may hold a whole document or a query of thousands of lines: past this length a
// piece of the record is cut, so one failure cannot flood the journal.
const MAX_PIECE_LENGTH = 4_000;

// A chain of causes may loop back on itself: following it stops after this many.
const MAX_CAUSES = 5;

// An aggregate may hold thousands of errors: only this many are written, then their count.
const MAX_INNER_ERRORS = 5;

// In a stack the message starts right after the error's name and code, so the message is looked
// for only this far in, which keeps the search linear. An error whose name is longer shows no
// stack.
const MAX_NAME_LENGTH = 200;

// V8 writes each frame of a stack on a line of its own, after four spaces.
const FRAMES_START = '\n    at ';

const NO_STACK_LINE = '  (no stack shown)';
const UNREADABLE_LINE = "  (the error's text could not be read)";

export function journalText(failure: UnexpectedFailure): string {
  return recordOf([headerOf(failure), ...bodyOf(failure.error)]);
}

/** The record written when an error's own text cannot be read. */
export function unreadableErrorText(failure: UnexpectedFailure): string {
  return recordOf([headerOf(failure), UNREADABLE_LINE]);
}

/** The journal record of a fault that ends the process. Never throws. */
export function processFaultRecord(fault: ProcessFault): string {
  const header = `backend: ended by an ${fault.kind} at ${fault.at.toISOString()}`;
  try {
    return recordOf([header, ...bodyOf(fault.error)]);
  } catch {
    return recordOf([header, UNREADABLE_LINE]);
  }
}

/** What failed, its causes and its frames: the same lines for a request and for the process. */
function bodyOf(error: unknown): string[] {
  const lines = [`  ${whatOf(error)}`];
  for (const cause of causesOf(error)) {
    lines.push(`  caused by: ${whatOf(cause)}`);
  }
  lines.push(framesOf(error) ?? NO_STACK_LINE);
  return lines;
}

function recordOf(lines: string[]): string {
  return `${lines.join('\n')}\n`;
}

function headerOf({ at, method, path }: UnexpectedFailure): string {
  return `backend: unexpected error at ${at.toISOString()} on ${pieceOf(method)} ${pieceOf(path)}`;
}

function whatOf(error: unknown): string {
  if (error instanceof DrizzleQueryError) {
    // Its message lists the query's parameters, and a parameter may be a service key's cipher.
    return `failed database query: ${pieceOf(error.query)} (parameters left out)`;
  }
  if (isUnnamedAggregate(error)) {
    // A name with several addresses fails as an aggregate whose own message is empty: its
    // errors are inside, each written by the same rules, a failed query's parameters left out.
    return `${labelOf(error)}: ${pieceOf(innerErrorsOf(error))}`;
  }
  if (error instanceof Error) {
    return `${labelOf(error)}: ${pieceOf(error.message)}`;
  }
  if (typeof error === 'string') {
    return `a thrown string: ${pieceOf(error)}`;
  }
  // Any other value may hold anything, a key among it: only its kind is written.
  const kind = error === null ? 'null' : typeof error;
  return `a thrown ${kind}`;
}

function isUnnamedAggregate(error: unknown): error is AggregateError {
  return error instanceof AggregateError && error.message === '';
}

function innerErrorsOf(error: AggregateError): string {
  const inner: unknown[] = error.errors;
  const written = inner.slice(0, MAX_INNER_ERRORS).map((each) => innerErrorOf(each));
  const leftOut = inner.length - written.length;
  if (leftOut > 0) {
    written.push(`... (${leftOut} more)`);
  }
  return written.join('; ');
}

function innerErrorOf(error: unknown): string {
  if (isUnnamedAggregate(error)) {
    // Not opened: aggregates inside aggregates could go as deep as they like.
    return `${labelOf(error)} of ${error.errors.length} errors`;
  }
  return whatOf(error);
}

function labelOf(error: Error): string {
  const name = pieceOf(error.name);
  const code = 'code' in error ? error.code : undefined;
  if (typeof code !== 'string') {
    return name;
  }
  return `${name} [${pieceOf(code)}]`;
}

function causesOf(error: unknown): unknown[] {
  const causes: unknown[] = [];
  let current = error;
  while (causes.length < MAX_CAUSES) {
    if (!(current instanceof Error) || current.cause === undefined) {
      break;
    }
    current = current.cause;
    causes.push(current);
  }
  return causes;
}

/**
 * The frames of the error's stack, without the text above them. The stack is formatted once,
 * with the message as it was then; a message changed later no longer marks where the frames
 * begin, and the frames are then left out rather than guessed at.
 */
function framesOf(error: unknown): string | undefined {
  if (!(error instanceof Error)) {
    return undefined;
  }
  const stack: unknown = error.stack;
  if (typeof stack !== 'string') {
    return undefined;
  }
  const tail = tailAfter(stack, anchorOf(error));
  if (tail === undefined || !tail.startsWith(FRAMES_START)) {
    return undefined;
  }
  // The leading line break is the record's own.
  return pieceOf(tail.slice(1));
}

function anchorOf(error: Error): string {
  if (error instanceof DrizzleQueryError) {
    // Rebuilt from its fields, as drizzle builds the message: a message cut after the stack was
    // formatted, of a query holding a line that reads like a frame, would leave the parameters
    // in what follows it.
    return `Failed query: ${error.query}\nparams: ${error.params}`;
  }
  return String(error.message);
}

function tailAfter(stack: string, anchor: string): string | undefined {
  if (anchor === '') {
    const firstLineEnd = stack.indexOf('\n');
    return firstLineEnd === -1 ? undefined : stack.slice(firstLineEnd);
  }
  const searched = stack.slice(0, MAX_NAME_LENGTH + anchor.length);
  const anchorStart = searched.indexOf(anchor);
  if (anchorStart === -1) {
    return undefined;
  }
  return stack.slice(anchorStart + anchor.length);
}

function pieceOf(value: unknown): string {
  const text = String(value);
  if (text.length <= MAX_PIECE_LENGTH) {
    return text;
  }
  const leftOut = text.length - MAX_PIECE_LENGTH;
  return `${text.slice(0, MAX_PIECE_LENGTH)}... (${leftOut} more characters)`;
}
