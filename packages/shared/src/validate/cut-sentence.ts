import type { CutDefect, CutRow } from '../types/validate/cut-sentence.ts';
import { tagEnd } from '../typography/characters.ts';

// A sentence the game cuts across two lines is one unit of translation. A
// model that reads only one of the lines, or corrects one alone, ends the
// sentence on the first line and leaves the second a scrap, or says the same
// words on both. One game of 13,424 such pairs had 339 closed on the first
// line and 129 with the words repeated; 149 of the 339 were corrections of
// one line by the check. Where the two lines meet, its 12,342 pairs also held
// 578 ellipses the source does not make there (392 written by one job), 26
// words said on both sides and 116 lines run on in lower case where the
// source starts a sentence. The code reads the marks, the case and the words
// only: no language is assumed.

/**
 * A line that stops on a word or a comma stops mid-sentence; markup at its end
 * says nothing. A letter of a script without case says nothing either: Japanese
 * dialogue leaves off its 。 and Thai writes none, so there only a comma tells.
 * On three real projects all 105 pairs that ended on such a letter were two
 * lines: labels, emoticons, whole sentences.
 */
const UNFINISHED = /[\p{Lu}\p{Ll}\p{Lt}\p{N},、，،]$/u;
/**
 * A word shortened at its end, the apostrophe standing for the letters left
 * out ("cookin'", "waitin’"). Alone it may close a quotation as well, so only a
 * next line going on in lower case makes it a cut: 49 pairs of one game.
 */
const ELIDED = /\p{L}['’]$/u;
const TRAILING_MARKUP = /(?:\s|<[^<>]*>|\[[^[\]]*\]|⟦[^⟦⟧]*⟧)+$/u;
const LEADING_MARKUP = /^(?:\s|<[^<>]*>|\[[^[\]]*\]|⟦[^⟦⟧]*⟧)+/u;
/** A lower-case letter, or a letter of a script without case: no new sentence starts here. */
const GOES_ON = /^[\p{Ll}\p{Lo}]/u;
const STARTS_LOWER = /^[\s\p{Pi}\p{Ps}"'—–-]*\p{Ll}/u;
const CLOSING = /[\s\p{Pf}\p{Pe}"']+$/u;
const SENTENCE_END = /\p{Sentence_Terminal}$/u;
// The dots of a closing abbreviation end no sentence: `Old Harbour L.T.`, or a
// title whose name went onto the next row, `the lamp I borrowed from Ms.`.
// Titles are a list because their shape says nothing: `No.`, `Yes.` and `Rin.`
// are a short word and a dot too, and those do end a sentence.
export const ABBREVIATION =
  /(?:^|[\s(])(?:\p{L}{1,2}\.(?:\p{L}{1,2}\.)+|(?:Mr|Mrs|Ms|Mx|Dr|Prof|St|Mt|Jr|Sr|Capt|Lt|Sgt|Mme|Mlle)\.)$/u;
const TRAILS_OFF = /(?:\.\.|…|‥)$/u;
const STARTS_TRAILING = /^(?:\.\.|…|‥)/u;
const ELLIPSIS = /\.{2,}|…+|‥+/gu;
const OPENING = /^[\s\p{Pi}\p{Ps}"'—–-]+/u;
const TAG_OPENING = /[<[⟦]/u;
/** A tag's bracket and its name, which an attribute may follow: <color=#f00>, <i class="x">. */
const TAG_NAME = /^([<[])([^\s=/<>[\]]+)/u;
const CLOSING_TAG = /<\/[^<>]*>|\[\/[^[\]]*\]/gu;
const TAG = /<[^<>]*>|\[[^[\]]*\]|⟦[^⟧]*⟧/gu;
const WORD = /\p{L}+/gu;
const LETTER = /\p{L}/u;
const UPPER = /[\p{Lu}\p{Lt}]/u;
const LOWER = /\p{Ll}/u;
/** Words are compared by their first letters, so an ending a language adds does not hide a repeat. */
const STEM = 4;
/** Two words in a row said again are a repeat; two of fewer letters than this («и я», "so I") are said twice by any sentence. */
const REPEAT_LETTERS = 6;
/** A word of the source said on both sides of its cut is its own repeat, kept by the translation; one shorter than this is no sign. */
const SEAM_WORD_LETTERS = 3;

/** A line that stops on a word or a comma: its sentence goes on in the line after it. */
export const unfinished = (source: string) => UNFINISHED.test(source.replace(TRAILING_MARKUP, ''));

/** Whether the source cuts one sentence across these two lines, the second going on where the first stops. */
export function isCutAcross(first: string, second: string): boolean {
  const end = first.replace(TRAILING_MARKUP, '');
  const isStopped = UNFINISHED.test(end) || ELIDED.test(end);
  return isStopped && GOES_ON.test(second.replace(LEADING_MARKUP, ''));
}

/**
 * The flag of a line whose seam with the next line no model asked could mend:
 * who decides it needs to see the two lines together, and what is wrong there.
 */
export const seamFlag = (defect: CutDefect) => `seam.${defect}`;
export const isSeamFlag = (flag: string) => flag.startsWith('seam.');

const wordsOf = (text: string) => text.toLowerCase().replace(TAG, ' ').match(WORD) ?? [];
const stemOf = (word: string) => [...word].slice(0, STEM).join('');

/** Each two words in a row, as their first letters; a pair too short to tell anything is left out. */
function wordPairs(text: string): Set<string> {
  const words = wordsOf(text);
  const pairs = new Set<string>();
  for (let i = 0; i + 1 < words.length; i++) {
    const first = [...(words[i] ?? '')];
    const second = [...(words[i + 1] ?? '')];
    if (first.length + second.length >= REPEAT_LETTERS)
      pairs.add(`${first.slice(0, STEM).join('')} ${second.slice(0, STEM).join('')}`);
  }
  return pairs;
}

const sharesPair = (first: string, second: string) => {
  const said = wordPairs(first);
  return [...wordPairs(second)].some((pair) => said.has(pair));
};

/** The first line ends its sentence, and the second starts in lower case as if it had not. */
function isClosedEarly(first: string, second: string): boolean {
  const end = first.replace(TAG, '').replace(CLOSING, '');
  return (
    SENTENCE_END.test(end) && !TRAILS_OFF.test(end) && STARTS_LOWER.test(second.replace(TAG, ''))
  );
}

/** The second line says again two words in a row of the first, where the source lines do not. */
function isRepeated(first: CutRow, second: CutRow): boolean {
  return sharesPair(first.text, second.text) && !sharesPair(first.source, second.source);
}

const ellipses = (text: string) => (text.replace(TAG, '').match(ELLIPSIS) ?? []).length;

/**
 * The translation pauses at the cut where the source goes straight on: an
 * ellipsis ends the first line or opens the second. A cut source has none
 * there, its first line stopping on a word and its second starting with one;
 * and the pair must hold more of them than its source, or the ellipsis was
 * only moved there from elsewhere in the sentence.
 */
function isPausedAtCut(first: CutRow, second: CutRow): boolean {
  const end = first.text.replace(TAG, '').replace(CLOSING, '');
  const start = second.text.replace(TAG, '').replace(OPENING, '');
  const isAtCut = TRAILS_OFF.test(end) || STARTS_TRAILING.test(start);
  return (
    isAtCut &&
    ellipses(first.text) + ellipses(second.text) > ellipses(first.source) + ellipses(second.source)
  );
}

/** Whether `word` is said among `words` too, by its first letters. */
function isSaidAmong(word: string | undefined, words: string[]): boolean {
  if (word === undefined || [...word].length < SEAM_WORD_LETTERS) return false;
  return words.map(stemOf).includes(stemOf(word));
}

/** The word the first line ends on opens the second too, where the source does not say its own word at the cut on both sides ("the rope / right now! The rope!"). */
function isDoubled(first: CutRow, second: CutRow): boolean {
  const last = wordsOf(first.text).at(-1);
  const isSaidTwice = last !== undefined && last === wordsOf(second.text)[0];
  if (!isSaidTwice) return false;
  const before = wordsOf(first.source);
  const after = wordsOf(second.source);
  return !isSaidAmong(before.at(-1), after) && !isSaidAmong(after[0], before);
}

/**
 * Whether the text opens with a tag that stands for a text of its own (a
 * player's name, a placeholder). One that its closing tag follows later in the
 * text only formats what is between them, and is passed over.
 */
function opensWithInsert(text: string): boolean {
  const closedAt = new Map<string, number>();
  for (const tag of text.matchAll(CLOSING_TAG)) closedAt.set(tag[0].toLowerCase(), tag.index);
  let at = 0;
  for (;;) {
    while (/\s/u.test(text[at] ?? '')) at++;
    if (!TAG_OPENING.test(text[at] ?? '')) return false;
    const end = tagEnd(text, at);
    const [, bracket, name] = TAG_NAME.exec(text.slice(at, end ?? at)) ?? [];
    if (end === null || name === undefined) return true;
    const closing = bracket === '<' ? `</${name}>` : `[/${name}]`;
    if ((closedAt.get(closing.toLowerCase()) ?? 0) < end) return true;
    at = end;
  }
}

/**
 * Whether the translation of `line` goes on in lower case from the line
 * before, where the source ends a sentence there and starts the next on
 * `line`: the rows are out of step. In one game 113 of 116 such pairs were
 * written by two jobs, one row having taken the words of the other. A line
 * that opens with an insert (a player's name) goes on after it in lower case
 * rightly, and a script without case says nothing.
 */
export function isOutOfStep(before: string, line: CutRow): boolean {
  if (opensWithInsert(line.text)) return false;
  const end = before.replace(TAG, '').replace(CLOSING, '');
  const isSourceClosed = SENTENCE_END.test(end) && !TRAILS_OFF.test(end) && !ABBREVIATION.test(end);
  const sourceStart = line.source.replace(TAG, '').match(LETTER)?.[0] ?? '';
  const textStart = line.text.replace(TAG, '').match(LETTER)?.[0] ?? '';
  return isSourceClosed && UPPER.test(sourceStart) && LOWER.test(textStart);
}

/** What is wrong where two lines of one voice meet: a sentence the source cuts across them that the translation breaks, or two the source starts apart that it runs together; null when they read as the source's do. */
export function cutDefect(first: CutRow, second: CutRow): CutDefect | null {
  if (!first.text.trim() || !second.text.trim()) return null;
  // The same label twice (a menu's two «移動») is two lines, not a sentence that says itself again.
  if (first.source.trim() === second.source.trim()) return null;
  if (!isCutAcross(first.source, second.source))
    return isOutOfStep(first.source, second) ? 'out_of_step' : null;
  if (isClosedEarly(first.text, second.text)) return 'closed';
  if (isRepeated(first, second)) return 'repeated';
  if (isPausedAtCut(first, second)) return 'ellipsis';
  return isDoubled(first, second) ? 'doubled' : null;
}
