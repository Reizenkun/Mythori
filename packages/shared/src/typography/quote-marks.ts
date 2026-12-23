import type { Writing } from '../types/writing/writing.ts';
import { QUOTE_PAIRS, UNSPACED_LETTER } from '../writing/index.ts';
import { characterAt, characterBefore, tagStart, WORD_CHARACTER } from './characters.ts';

// Whether a quote opens or closes. The mark alone does not tell: « opens in
// Russian and closes in Danish, “ opens in English and closes in German, ”
// does both in Swedish, " everywhere. The quotes before it in the line tell;
// where the line opened none of its pair, the language of the text, and where
// that is not known or writes the mark both ways, the text right before it.

/** What a quote does: it opens a quotation, closes one the line opened, or closes one that no quote of the line opened (the second half of a reply cut in two). */
type QuoteRole = 'opens' | 'closes' | 'closes-unopened';

const QUOTE = /["'«»‹›“”„‘’‚]/u;
/** These open in every language. */
const LOW_QUOTE = /[„‚]/u;
const APOSTROPHE = /['’]/u;
/** A language that opens with one of these puts a space before it, so right after any text it closes. */
const CLOSES_AFTER_ANY_TEXT = /[”’»›]/u;
/** What may stand before an opening quote with no space between: a dash, a colon, the full-width marks of the writings without spaces. */
const LEADS_ON = /[\p{Pd}:\u3000-\u303f\uff00-\uff65]/u;
const ENDS_SENTENCE = /[\p{Sentence_Terminal}…‥]/u;
/** The space French sets inside its quotes, which joins the mark to the word. */
const NO_BREAK_SPACE = /[\u00a0\u202f]/u;

/** The marks that open what each mark closes, in any language of the tables. */
const OPENERS = new Map<string, string[]>();
for (const [open, close] of QUOTE_PAIRS) OPENERS.set(close, [...(OPENERS.get(close) ?? []), open]);

/** Whether ' or ’ stands right after a word, as in «waitin’»: it belongs to the word unless the line opened a quotation it closes. A writing without spaces has no such mark: there it is a quote. */
export function isAfterWord(text: string, at: number): boolean {
  if (!APOSTROPHE.test(text[at] ?? '')) return false;
  const before = characterBefore(text, at);
  return WORD_CHARACTER.test(before) && !UNSPACED_LETTER.test(before);
}

/** Whether the mark stands inside a word («don’t», «L’uomo»). */
export const isApostrophe = (text: string, at: number) =>
  isAfterWord(text, at) && WORD_CHARACTER.test(text[at + 1] ?? '');

/** What the mark does in the language's own pairs, outer and inner; null when it does both there or stands in neither. */
export function roleIn(writing: Writing, mark: string): 'opens' | 'closes' | null {
  const { outer, inner } = writing.quotes;
  const isOpening = outer[0] === mark || inner[0] === mark;
  const isClosing = outer[1] === mark || inner[1] === mark;
  if (isOpening === isClosing) return null;
  return isOpening ? 'opens' : 'closes';
}

/** The character a quote at `at` follows, closing tags passed over: «<i>ja</i>«». */
function followed(text: string, at: number): string {
  let end = at;
  for (;;) {
    const tag = tagStart(text, end);
    if (tag !== null && text[tag + 1] === '/') end = tag;
    else if (NO_BREAK_SPACE.test(text[end - 1] ?? '')) end--;
    else return characterBefore(text, end);
  }
}

/**
 * Whether a quote stands right after a text, as a closing one does. An opening
 * one follows a space or an opening bracket; in the writings without spaces it
 * follows the text too («他说“»), so there only a mark that never opens so is
 * told, and one after the end of a sentence with no text right after it.
 */
function standsAfterText(text: string, at: number): boolean {
  const mark = text[at] ?? '';
  const before = followed(text, at);
  if (before === '' || /[\s\p{Ps}]/u.test(before)) return false;
  if (CLOSES_AFTER_ANY_TEXT.test(mark)) return true;
  if (ENDS_SENTENCE.test(before)) return !WORD_CHARACTER.test(characterAt(text, at + 1));
  return !LEADS_ON.test(before) && !UNSPACED_LETTER.test(before);
}

/**
 * Whether a quote whose pair the line did not open closes. The language tells
 * first; its own closing mark opens only where a word follows it and no text
 * stands before it: a pair written the other way round (»tak« in Polish).
 */
function closesUnopened(text: string, at: number, writing?: Writing, neighbour?: QuoteRole) {
  const mark = text[at] ?? '';
  const told = writing === undefined ? null : roleIn(writing, mark);
  if (told === 'opens' || LOW_QUOTE.test(mark)) return false;
  // A quote right after another does what that one does: «“ opens twice.
  const isAfterText = neighbour === undefined ? standsAfterText(text, at) : neighbour !== 'opens';
  return isAfterText || (told === 'closes' && !WORD_CHARACTER.test(characterAt(text, at + 1)));
}

/** What each quote of the line does, by its place; an apostrophe has no role. `writing` is that of the line's language, when known. The line is read once, from its start. */
export function quoteRoles(text: string, writing?: Writing): Map<number, QuoteRole> {
  const roles = new Map<number, QuoteRole>();
  const open = new Map<string, number>();
  for (let at = 0; at < text.length; at++) {
    const mark = text[at] ?? '';
    if (!QUOTE.test(mark) || isApostrophe(text, at)) continue;
    const opener = (OPENERS.get(mark) ?? []).find((quote) => (open.get(quote) ?? 0) > 0);
    if (opener !== undefined) {
      open.set(opener, (open.get(opener) ?? 0) - 1);
      roles.set(at, 'closes');
      continue;
    }
    if (isAfterWord(text, at)) continue;
    const isClosing = closesUnopened(text, at, writing, roles.get(at - 1));
    roles.set(at, isClosing ? 'closes-unopened' : 'opens');
    if (!isClosing) open.set(mark, (open.get(mark) ?? 0) + 1);
  }
  return roles;
}

/** Whether the line is one quotation from its first character to its last, in the quotes of any language. */
export function isOneQuotation(line: string): boolean {
  return QUOTE_PAIRS.some(([open, close]) => {
    if (!line.startsWith(open)) return false;
    let at = line.indexOf(close, 1);
    while (at >= 0 && isApostrophe(line, at)) at = line.indexOf(close, at + 1);
    return at >= 0 && at === line.length - 1;
  });
}
