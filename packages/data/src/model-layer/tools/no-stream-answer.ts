// Tells a stream of events from any other body a service sends in its place, and makes of such a
// body an error the classifier reads: an error as JSON, a page, a text, a whole answer, nothing.

import type { BodyStart, NoStreamAnswer } from '../types/no-stream-answer.ts';

/** How far the start of a body is read to tell a stream of events from anything else. */
export const STREAM_START_MAX_BYTES = 4_096;
/** The most of a body that is no stream that is read; the rest is cancelled. */
export const NO_STREAM_BODY_MAX_BYTES = 65_536;

const MESSAGE_MAX_CHARACTERS = 300;

const BYTE_ORDER_MARK: readonly number[] = [0xef, 0xbb, 0xbf];
const LINE_FEED = 0x0a;
const CARRIAGE_RETURN = 0x0d;

/** The fields of a stream of events, and what may follow a name: its value, or the end of the line. */
const FIELD_NAMES: readonly string[] = ['data', 'event', 'id', 'retry'];
const NAME_ENDS: readonly string[] = [':', '\r', '\n'];
const LONGEST_NAME = Math.max(...FIELD_NAMES.map((name) => name.length));

/** What the body's first STREAM_START_MAX_BYTES bytes are. One pass over the bytes, no pattern. */
export function bodyStart(bytes: Uint8Array): BodyStart {
  const start = bytes.subarray(0, STREAM_START_MAX_BYTES);
  const beginsAsMark = start.length > 0 && BYTE_ORDER_MARK.every((b, i) => (start[i] ?? b) === b);
  if (beginsAsMark && start.length < BYTE_ORDER_MARK.length) return 'partial';
  let at = beginsAsMark ? BYTE_ORDER_MARK.length : 0;
  while (start[at] === LINE_FEED || start[at] === CARRIAGE_RETURN) at += 1;
  if (at === start.length) return 'blank';
  // One character a byte: a name is told by its bytes, whatever the bytes after it are.
  const first = String.fromCharCode(...start.subarray(at, at + LONGEST_NAME + 1));
  if (first.startsWith(':')) return 'stream';
  // Only a body that ends here is no longer than a name.
  if (FIELD_NAMES.some((name) => name.startsWith(first))) return 'partial';
  const name = FIELD_NAMES.find((field) => first.startsWith(field));
  return name !== undefined && NAME_ENDS.includes(first.charAt(name.length)) ? 'stream' : 'other';
}

/**
 * A service answered a streamed request with a good status and a body that is no stream of
 * events. It is shaped as the SDK's errors of an answer it could not read, so the classifier and
 * the kept body read it by the rules they have: `text` is the answer, whose words are not read
 * for the class; `value.error` is what a gateway put in the answer's place, read for the class,
 * with a number at its `code` as the status.
 */
export class NoStreamAnswerError extends Error {
  /** The body as text, as far as it was read, with the service's key as it came. Absent for an empty body. */
  readonly text?: string;
  /** The body's `error`, when the body is JSON that tells one. */
  readonly value?: { error: unknown };
  readonly responseHeaders: Record<string, string>;

  constructor(
    message: string,
    responseHeaders: Record<string, string>,
    body: { text?: string; value?: { error: unknown } } = {},
  ) {
    super(message);
    this.name = 'NoStreamAnswerError';
    this.text = body.text;
    this.value = body.value;
    this.responseHeaders = responseHeaders;
  }
}

export function noStreamAnswer(answer: NoStreamAnswer): NoStreamAnswerError {
  const { status, headers, bytes } = answer;
  if (bodyStart(bytes) === 'blank')
    return new NoStreamAnswerError(`HTTP ${status} with an empty body`, headers);
  const text = new TextDecoder().decode(bytes);
  const told = toldError(text);
  if (told === undefined) {
    const message = `HTTP ${status} with a body that is no event stream`;
    return new NoStreamAnswerError(message, headers, { text });
  }
  const message = `HTTP ${status} with an error: ${told.words}`.slice(0, MESSAGE_MAX_CHARACTERS);
  return new NoStreamAnswerError(message, headers, { text, value: { error: told.error } });
}

/** The `error` of a body that is JSON and tells one, and its words. Never throws. */
function toldError(text: string): { error: unknown; words: string } | undefined {
  try {
    const error = (JSON.parse(text) as { error?: unknown } | null)?.error;
    const words = wordsOf(error);
    return words === undefined ? undefined : { error, words };
  } catch {
    // No JSON, or an error nested too deep to be written as JSON, as the classifier writes it.
    return undefined;
  }
}

/** What an `error` says; undefined for one that says nothing. Throws on one that JSON cannot write. */
function wordsOf(error: unknown): string | undefined {
  if (typeof error === 'string') return error.trim() || undefined;
  const isObject = typeof error === 'object' && error !== null && !Array.isArray(error);
  if (!isObject || Object.keys(error).length === 0) return undefined;
  const written = JSON.stringify(error);
  const message = (error as { message?: unknown }).message;
  return typeof message === 'string' && message.trim() !== '' ? message : written;
}
