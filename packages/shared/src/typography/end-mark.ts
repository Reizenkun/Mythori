import { ABBREVIATION } from '../validate/cut-sentence.ts';
import { characterBefore, tagStart, WORD_CHARACTER } from './characters.ts';
import { isOneQuotation, quoteRoles } from './quote-marks.ts';

// A phrase its original finished, whose translation stops on a word, gets the
// full stop of its language. Whether a phrase is finished is told by the kind
// of the line and the signs at the end of its original: no language is
// assumed. A question, a call and a label get nothing.

export const ROUND_BRACKETS: [string, string][] = [
  ['(', ')'],
  ['（', '）'],
];

const SPACE = /\s/u;
const CLOSING_BRACKET = /\p{Pe}/u;
/** After these the mark to add would not be a full stop. */
const ASKS_OR_CALLS = /[?!？！؟‼⁇⁈⁉‽]/u;
const SENTENCE_END = /\p{Sentence_Terminal}/u;

/** Tells of each place of the line whether a bracket or a quote closes there. */
function closingMarks(text: string): (at: number) => boolean {
  const roles = quoteRoles(text);
  return (at) =>
    CLOSING_BRACKET.test(text[at] ?? '') || (roles.has(at) && roles.get(at) !== 'opens');
}

/** Where an original's own text ends, with the spaces, tags and closing marks after it set aside, and whether a closing mark was among them. */
function sourceEnd(source: string): { end: number; isClosed: boolean } {
  const closesAt = closingMarks(source);
  let end = source.length;
  let isClosed = false;
  while (end > 0) {
    const tag = tagStart(source, end);
    const isClosing = tag === null && closesAt(end - 1);
    if (tag === null && !isClosing && !SPACE.test(source[end - 1] ?? '')) break;
    isClosed ||= isClosing;
    end = tag ?? end - 1;
  }
  return { end, isClosed };
}

/**
 * Whether the original finishes its phrase with a statement. A reply closed by
 * its quote or bracket is finished without a mark of its own, as Japanese
 * writes it; any other line needs the mark that ends a sentence.
 */
export function endsPhrase(source: string, kind: string): boolean {
  const { end, isClosed } = sourceEnd(source);
  const last = characterBefore(source, end);
  if (last === '' || ASKS_OR_CALLS.test(last)) return false;
  const isTrailingOff = last === '…' || last === '‥' || (last === '.' && source[end - 2] === '.');
  if (SENTENCE_END.test(last) && !isTrailingOff) return !ABBREVIATION.test(source.slice(0, end));
  return kind === 'dialogue' && isClosed;
}

/**
 * Where the translation takes its full stop; null when it takes none. A mark or
 * a sign of its own at the end stays as it is. After a tag only the engine
 * knows the place, and in a line that is one quotation it differs by language.
 */
function endMarkPlace(text: string): number | null {
  let closed = text.length;
  while (closed > 0 && SPACE.test(text[closed - 1] ?? '')) closed--;
  if (tagStart(text, closed) !== null) return null;

  const closesAt = closingMarks(text);
  let wordEnd = closed;
  let closers = 0;
  while (wordEnd > 0) {
    if (closesAt(wordEnd - 1)) closers++;
    else if (!SPACE.test(text[wordEnd - 1] ?? '')) break;
    wordEnd--;
  }
  if (!WORD_CHARACTER.test(characterBefore(text, wordEnd))) return null;
  if (closers === 0) return wordEnd;

  const line = text.slice(0, closed).trimStart();
  if (isOneQuotation(line)) return null;
  // A thought in brackets is a sentence of its own: its mark stands inside them.
  const isOneBracket = ROUND_BRACKETS.some(
    ([open, close]) => line.startsWith(open) && line.endsWith(close) && !line.includes(open, 1),
  );
  return isOneBracket && closers === 1 ? wordEnd : closed;
}

/** The translation with its language's full stop where the original finishes its phrase and the translation stops on a word. */
export function withEndMark(text: string, source: string, kind: string, fullStop: string): string {
  if (fullStop === '' || !endsPhrase(source, kind)) return text;
  const place = endMarkPlace(text);
  return place === null ? text : text.slice(0, place) + fullStop + text.slice(place);
}
