// Tells a stream of events from any other body a service sends in its place, and makes of such a
// body an error the classifier reads: an error as JSON, a page, a text, a whole answer, nothing.
// Two such bodies are not told and go to the SDK: one that holds a line that begins with `data:` or
// is `data` alone, and one that reaches the bound. The SDK reads an event only from the `data`
// lines: what the other lines say is lost, and what a `data` line says is read as an event and may
// be lost too.

import type { NoStreamAnswer } from '../types/no-stream-answer.ts';

/**
 * The size a body that is no stream of events stays under. One that reaches it with no line of
 * an event's data goes on to the SDK as it came, as before there was a guard.
 */
export const NO_STREAM_BODY_MAX_BYTES = 65_536;

const LINE_FEED = 0x0a;
const CARRIAGE_RETURN = 0x0d;
const COLON = 0x3a;
/** The name `data`. */
const DATA_NAME: readonly number[] = [0x64, 0x61, 0x74, 0x61];
/** Stands for how much of the name a line holds, when the line is another. */
const OTHER_LINE = -1;

/**
 * What may stand before the first line: the byte order mark, which the SDK's decoder drops, then
 * the same mark decoded once too often and written again, which its parser drops.
 */
const START_MARKS: readonly number[] = [0xef, 0xbb, 0xbf, 0xc3, 0xaf, 0xc2, 0xbb, 0xc2, 0xbf];
const SECOND_MARK_AT = 3;
/** How much of the marks may be read when a line begins: none, the first or both. The second may stand alone. */
const WHOLE_MARKS: readonly number[] = [0, SECOND_MARK_AT, START_MARKS.length];

/**
 * Reads a body's bytes as they come, and says from which chunk on one of its lines is the `data`
 * field of an event: it begins with `data:`, or is `data` alone. The SDK's parser reads an event
 * from such a line only, so a body that ended with none is no stream of events. A body that is
 * none and holds such a line all the same is taken for one. One pass over the bytes, no pattern.
 */
export function dataLineFinder(): (chunk: Uint8Array) => boolean {
  let isFound = false;
  let isAtStart = true;
  let marksRead = 0;
  // How many bytes of the name the line holds, when it holds nothing else.
  let nameRead = 0;

  /** Passes over a byte of the marks. Gives false for the first byte behind them, which is the line's. */
  const passMarkByte = (byte: number): boolean => {
    const isSecondAlone = marksRead === 0 && byte === START_MARKS[SECOND_MARK_AT];
    if (isSecondAlone) marksRead = SECOND_MARK_AT;
    if (byte === START_MARKS[marksRead]) {
      marksRead += 1;
      return true;
    }
    // A mark cut short is no mark: its bytes are the line's.
    if (!WHOLE_MARKS.includes(marksRead)) nameRead = OTHER_LINE;
    isAtStart = false;
    return false;
  };

  /** Reads a byte of a line. Gives true for the one that tells the line is an event's data. */
  const readLineByte = (byte: number): boolean => {
    const isWhole = nameRead === DATA_NAME.length;
    if (byte === LINE_FEED || byte === CARRIAGE_RETURN) {
      nameRead = 0;
      return isWhole;
    }
    if (isWhole && byte === COLON) return true;
    nameRead = byte === DATA_NAME[nameRead] ? nameRead + 1 : OTHER_LINE;
    return false;
  };

  return (chunk) => {
    if (isFound) return true;
    for (const byte of chunk) {
      if (isAtStart) {
        const isPassedOver = passMarkByte(byte);
        if (isPassedOver) continue;
      }
      isFound = readLineByte(byte);
      if (isFound) return true;
    }
    return false;
  };
}

/**
 * A service answered a streamed request with a good status and a body that is no stream of
 * events. The classifier and the kept body read it by the rules they have for the SDK's errors:
 * `text` is the answer, as in an error of an answer the SDK could not read, and its words are not
 * read for the class; `value.error` is what a gateway put in the answer's place, read for the
 * class; `statusCode` is the status that error names, as in an error of an answer with one.
 */
export class NoStreamAnswerError extends Error {
  /** The whole body as text, with the service's key as it came. Absent for an empty body. */
  readonly text?: string;
  /** The body's `error`, when the body is JSON that tells one. */
  readonly value?: { error: unknown };
  /**
   * The number at the told error's `code`: the status, as the classifier reads it there. By it
   * and by the message a refused request option is told and asked again without (optionRefused).
   * Absent when the body tells no error, or names no number there.
   *
   * The refusal and the length of the context are read from the error's `message`, or from the
   * error as JSON when it has none. Words in another member of an error that has a message are not
   * read: a refusal named only there is not asked again, and a request too long named only there
   * does not keep the option from being left out.
   */
  readonly statusCode?: number;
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
    this.statusCode = statusOf(body.value?.error);
    this.responseHeaders = responseHeaders;
  }
}

export function noStreamAnswer(answer: NoStreamAnswer): NoStreamAnswerError {
  const { status, headers, bytes } = answer;
  const text = new TextDecoder().decode(bytes);
  if (text.trim() === '')
    return new NoStreamAnswerError(`HTTP ${status} with an empty body`, headers);
  const told = toldError(text);
  if (told === undefined) {
    const message = `HTTP ${status} with a body that is no event stream`;
    return new NoStreamAnswerError(message, headers, { text });
  }
  // Whole: a refused option and a request too long are told by it (optionRefused), and the
  // classifier cuts every detail it makes.
  const message = `HTTP ${status} with an error: ${told.words}`;
  return new NoStreamAnswerError(message, headers, { text, value: { error: told.error } });
}

function statusOf(error: unknown): number | undefined {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'number' ? code : undefined;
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
