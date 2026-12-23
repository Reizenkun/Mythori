import { QUOTE_PAIRS, UNSPACED_LETTER } from '../writing/index.ts';
import { characterBefore, tagStart, WORD_CHARACTER } from './characters.ts';

// Whether a quote opens or closes. The mark alone does not tell: « opens in
// Russian and closes in Danish, “ opens in English and closes in German, ”
// does both in Swedish, " everywhere. The quotes before it in the line tell,
// and where the line opened none of its pair, the text right before it.

/** What a quote does: it opens a quotation, closes one the line opened, or closes one that no quote of the line opened (the second half of a reply cut in two). */
type QuoteRole = 'opens' | 'closes' | 'closes-unopened';

const QUOTE = /["'«»‹›“”„‘’‚]/u;
/** These open in every language. */
const LOW_QUOTE = /[„‚]/u;
const STRAIGHT_QUOTE = /["']/u;
const APOSTROPHE = /['’]/u;
/** A language that opens with one of these puts a space before it, so right after any text it closes. */
const CLOSES_AFTER_ANY_TEXT = /[”’»›]/u;
/** What may stand before an opening quote with no space between: a dash, a colon, the full-width marks of the writings without spaces. */
const LEADS_ON = /[\p{Pd}:\u3000-\u303f\uff00-\uff65]/u;
/** The space French sets inside its quotes, which joins the mark to the word. */
const NO_BREAK_SPACE = /[\u00a0\u202f]/u;

/** The marks that open what each mark closes, in any language of the tables. */
const OPENERS = new Map<string, string[]>();
for (const [open, close] of QUOTE_PAIRS) OPENERS.set(close, [...(OPENERS.get(close) ?? []), open]);

/** The pairs a reply may stand in, whatever the languages of the original and the translation. */
export const OPEN_CLOSE: [string, string][] = [
  ['「', '」'],
  ['『', '』'],
  ['«', '»'],
  ['„', '“'],
  ['"', '"'],
  ['“', '”'],
];

/** Single quotes double as apostrophes («don’t», «sailors’»): never taken for half of a pair. */
export const isApostropheLike = (pair: readonly [string, string]) =>
  pair.some((ch) => ["'", '‘', '’', '‚'].includes(ch));

/** Whether the mark stands inside a word («don’t», «L’uomo»). A writing without spaces has no such mark: there it is a quote. */
export function isApostrophe(text: string, at: number): boolean {
  if (!APOSTROPHE.test(text[at] ?? '')) return false;
  const before = characterBefore(text, at);
  return (
    WORD_CHARACTER.test(before) &&
    !UNSPACED_LETTER.test(before) &&
    WORD_CHARACTER.test(text[at + 1] ?? '')
  );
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
 * follows the text too («他说“»), so there only a mark that never opens so is told.
 */
function standsAfterText(text: string, at: number): boolean {
  const mark = text[at] ?? '';
  const before = followed(text, at);
  if (before === '' || /[\s\p{Ps}]/u.test(before)) return false;
  if (CLOSES_AFTER_ANY_TEXT.test(mark)) return true;
  if (LEADS_ON.test(before) || UNSPACED_LETTER.test(before)) return false;
  return before !== '…' || STRAIGHT_QUOTE.test(mark);
}

/**
 * What each quote of the line does, by its place; an apostrophe has no role.
 * The line is read once, from its start. `opened` is the quote a line before
 * this one left open.
 */
export function quoteRoles(text: string, opened = ''): Map<number, QuoteRole> {
  const roles = new Map<number, QuoteRole>();
  const open = new Map([[opened, 1]]);
  for (let at = 0; at < text.length; at++) {
    const mark = text[at] ?? '';
    if (!QUOTE.test(mark) || isApostrophe(text, at)) continue;
    const opener = (OPENERS.get(mark) ?? []).find((quote) => (open.get(quote) ?? 0) > 0);
    if (opener !== undefined) {
      open.set(opener, (open.get(opener) ?? 0) - 1);
      roles.set(at, 'closes');
      continue;
    }
    // A quote right after another does what that one does: «“ opens twice.
    const neighbour = roles.get(at - 1);
    const isClosing =
      !LOW_QUOTE.test(mark) &&
      (neighbour === undefined ? standsAfterText(text, at) : neighbour !== 'opens');
    roles.set(at, isClosing ? 'closes-unopened' : 'opens');
    if (!isClosing) open.set(mark, (open.get(mark) ?? 0) + 1);
  }
  return roles;
}

/** The places of a line's marks, in order: those left without their partner, and the closing ones that have it. */
interface PairMarks {
  opening: Set<number>;
  closing: Set<number>;
  paired: Set<number>;
}

/**
 * Which marks of these pairs have their partner in the line. A mark that only
 * opens or only closes among the pairs tells what it does by its shape, one
 * that does both (“ and " of most languages together) by its role in the line.
 */
export function pairMarks(
  text: string,
  pairs: readonly [string, string][],
  opened = '',
): PairMarks {
  const roles = quoteRoles(text, opened);
  const waiting = new Map<string, number[]>();
  for (const [open] of pairs) waiting.set(open, []);
  const closers = new Set(pairs.map(([, close]) => close));
  const opening = new Set<number>();
  const closing = new Set<number>();
  const paired = new Set<number>();
  for (let at = 0; at < text.length; at++) {
    const mark = text[at] ?? '';
    const own = waiting.get(mark);
    if (own !== undefined && (!closers.has(mark) || roles.get(at) === 'opens')) {
      own.push(at);
      opening.add(at);
    } else if (closers.has(mark)) {
      const opener = pairs.find(([open, close]) => close === mark && waiting.get(open)?.length);
      const partner = waiting.get(opener?.[0] ?? '')?.pop();
      if (partner !== undefined) opening.delete(partner);
      (partner === undefined ? closing : paired).add(at);
    }
  }
  return { opening, closing, paired };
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
