import { ABBREVIATION } from '../validate/cut-sentence.ts';

// A phrase its original finished, whose translation stops on a word, gets the
// full stop of its language. Whether a phrase is finished is told by the kind
// of the line and the signs at the end of its original: no language is
// assumed. A question, a call and a label get nothing. The end of a line is read by index from its last
// character: a regular expression with a repeat over a whole line can take
// minutes on a long run of spaces or tags.

/** The quotes a line may stand in, each as the opening and the closing mark. */
export const OPEN_CLOSE: [string, string][] = [
  ['「', '」'],
  ['『', '』'],
  ['«', '»'],
  ['„', '“'],
  ['"', '"'],
  ['“', '”'],
];
const ROUND_BRACKETS: [string, string][] = [
  ['(', ')'],
  ['（', '）'],
];
const TAG_BRACKETS: [string, string][] = [
  ['<', '>'],
  ['[', ']'],
  ['⟦', '⟧'],
  ['{', '}'],
];

const SPACE = /\s/u;
/** A mark that closes a quotation or a bracket: “ too, which opens one in English and closes one in German. */
export const CLOSING_MARK = /[\p{Pf}\p{Pe}"'“]/u;
/**
 * A letter, a digit or a sign that joins one: a Hindi or a Thai word ends in
 * such a sign. The two that choose how a symbol is drawn (♥︎, ♥️) belong to no word.
 */
export const WORD_CHARACTER = /(?![\ufe0e\ufe0f])[\p{L}\p{M}\p{N}]/u;
/** After these the mark to add would not be a full stop. */
const ASKS_OR_CALLS = /[?!？！؟‼⁇⁈⁉‽]/u;
const SENTENCE_END = /\p{Sentence_Terminal}/u;

/** The character that ends at `end`, one outside the basic plane read whole; '' at the start of the text. */
export const characterBefore = (text: string, end: number) =>
  [...text.slice(Math.max(0, end - 2), end)].at(-1) ?? '';

/**
 * Where the tag that ends at `end` starts: <…>, […], ⟦…⟧ or {…} with none of
 * its own brackets inside; null when no tag ends there. The nearest of the two
 * brackets decides, so a run of closing ones is not read to its start for each.
 */
export function tagStart(text: string, end: number): number | null {
  const brackets = TAG_BRACKETS.find(([, close]) => close === text[end - 1]);
  if (brackets === undefined) return null;
  const [open, close] = brackets;
  for (let at = end - 2; at >= 0; at--) {
    if (text[at] === open) return at;
    if (text[at] === close) return null;
  }
  return null;
}

/** Where an original's own text ends, with the spaces, tags and closing marks after it set aside, and whether a closing mark was among them. */
function sourceEnd(source: string): { end: number; isClosed: boolean } {
  let end = source.length;
  let isClosed = false;
  while (end > 0) {
    const last = source[end - 1] ?? '';
    const tag = tagStart(source, end);
    const isClosing = tag === null && CLOSING_MARK.test(last);
    if (tag === null && !isClosing && !SPACE.test(last)) break;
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

  let wordEnd = closed;
  let closingMarks = 0;
  while (wordEnd > 0) {
    const last = text[wordEnd - 1] ?? '';
    if (CLOSING_MARK.test(last)) closingMarks++;
    else if (!SPACE.test(last)) break;
    wordEnd--;
  }
  if (!WORD_CHARACTER.test(characterBefore(text, wordEnd))) return null;
  if (closingMarks === 0) return wordEnd;

  const line = text.slice(0, closed).trimStart();
  const isOneQuotation = OPEN_CLOSE.some(
    ([open, close]) => line.startsWith(open) && line.indexOf(close, 1) === line.length - 1,
  );
  if (isOneQuotation) return null;
  // A thought in brackets is a sentence of its own: its mark stands inside them.
  const isOneBracket = ROUND_BRACKETS.some(
    ([open, close]) => line.startsWith(open) && line.endsWith(close) && !line.includes(open, 1),
  );
  return isOneBracket && closingMarks === 1 ? wordEnd : closed;
}

/** The translation with its language's full stop where the original finishes its phrase and the translation stops on a word. */
export function withEndMark(text: string, source: string, kind: string, fullStop: string): string {
  if (fullStop === '' || !endsPhrase(source, kind)) return text;
  const place = endMarkPlace(text);
  return place === null ? text : text.slice(0, place) + fullStop + text.slice(place);
}
