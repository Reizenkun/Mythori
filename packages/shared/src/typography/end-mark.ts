import type { UtterancePart } from '../types/utterance/utterance.ts';
import { ABBREVIATION } from '../validate/cut-sentence.ts';
import { writingOf } from '../writing/index.ts';
import { characterBefore, tagStart, WORD_CHARACTER } from './characters.ts';
import { isAfterWord, isOneQuotation, quoteRoles } from './quote-marks.ts';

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

/**
 * Tells of each place of the line whether a bracket or a quote closes there.
 * The last part of a cut reply ends on no quote it opens, so at its end every
 * quote closes, one after a space («. »») or a dash («—"») too.
 */
function closingMarks(
  text: string,
  language?: string,
  isLastPart = false,
): (at: number) => boolean {
  const roles = quoteRoles(text, language === undefined ? undefined : writingOf(language));
  return (at) =>
    CLOSING_BRACKET.test(text[at] ?? '') ||
    (roles.has(at) && (isLastPart || roles.get(at) !== 'opens'));
}

/** Where an original's own text ends, with the spaces, tags and closing marks after it set aside, and whether a closing mark was among them. */
function sourceEnd(
  source: string,
  language?: string,
  utterance?: UtterancePart,
): { end: number; isClosed: boolean } {
  const closesAt = closingMarks(source, language, utterance?.isLast === true);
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
 * writes it; any other line needs the mark that ends a sentence, and so does a
 * part of a cut reply that another follows: what closes there is inside it. The
 * original's language, when known, tells which of its quotes open and which close.
 */
export function endsPhrase(
  source: string,
  kind: string,
  language?: string,
  utterance?: UtterancePart,
): boolean {
  const { end, isClosed } = sourceEnd(source, language, utterance);
  const last = characterBefore(source, end);
  if (last === '' || ASKS_OR_CALLS.test(last)) return false;
  const isTrailingOff = last === '…' || last === '‥' || (last === '.' && source[end - 2] === '.');
  if (SENTENCE_END.test(last) && !isTrailingOff) return !ABBREVIATION.test(source.slice(0, end));
  return kind === 'dialogue' && isClosed && utterance?.isLast !== false;
}

/**
 * Where the translation takes its full stop; null when it takes none. A mark or
 * a sign of its own at the end stays as it is. After a tag only the engine
 * knows the place, and in a line that is one quotation it differs by language.
 * `before` is the text of the parts before this one: a cut reply is one bracket
 * or one quotation as a whole.
 */
function endMarkPlace(text: string, language?: string, before = ''): number | null {
  let closed = text.length;
  while (closed > 0 && SPACE.test(text[closed - 1] ?? '')) closed--;
  if (tagStart(text, closed) !== null) return null;

  const closesAt = closingMarks(text, language);
  let wordEnd = closed;
  let closers = 0;
  while (wordEnd > 0) {
    if (closesAt(wordEnd - 1)) closers++;
    else if (!SPACE.test(text[wordEnd - 1] ?? '')) break;
    wordEnd--;
  }
  const isShortened = isAfterWord(text, wordEnd - 1);
  if (!isShortened && !WORD_CHARACTER.test(characterBefore(text, wordEnd))) return null;
  if (closers === 0) return wordEnd;

  const line = (before + text.slice(0, closed)).trimStart();
  if (isOneQuotation(line)) return null;
  // A thought in brackets is a sentence of its own: its mark stands inside them.
  const isOneBracket = ROUND_BRACKETS.some(
    ([open, close]) => line.startsWith(open) && line.endsWith(close) && !line.includes(open, 1),
  );
  return isOneBracket && closers === 1 ? wordEnd : closed;
}

interface EndMark {
  /** The full stop of the translation's language. */
  fullStop: string;
  /** The languages of the original and of the translation, when known: each tells which of its quotes open and which close. */
  sourceLanguage?: string;
  target?: string;
  utterance?: UtterancePart;
}

/** The translation with its language's full stop where the original finishes its phrase and the translation stops on a word. */
export function withEndMark(text: string, source: string, kind: string, mark: EndMark): string {
  const { fullStop, sourceLanguage, target, utterance } = mark;
  if (fullStop === '' || !endsPhrase(source, kind, sourceLanguage, utterance)) return text;
  const place = endMarkPlace(text, target, utterance?.before?.join(''));
  return place === null ? text : text.slice(0, place) + fullStop + text.slice(place);
}
