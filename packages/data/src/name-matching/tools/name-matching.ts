import type { PromptName } from '@mythori/shared/types/project/prompt-names.ts';

// Whether a text names a character or a term of the glossary. The rules and
// the counts beside them come from the lines of real games.

/** A name or a term in letters spaced into words. */
const SPACED = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Mark}\d\s'’.-]+$/u;

/** The names a character goes by in the game's text; ??? and the like name nobody. */
export function namesOf(character: Pick<PromptName, 'source' | 'aliases'>): string[] {
  return [...new Set([character.source, ...character.aliases])].filter((name) =>
    /\p{L}/u.test(name),
  );
}

/** Whether `text` holds `name` at a place where no longer name of `others` that holds it stands. */
function isOutsideLonger(text: string, name: string, others: readonly string[]): boolean {
  // A game of 392 characters and 39,045 lines spent 5.3 s of a 6.7 s name pass listing longer names for lines that hold no name at all.
  if (!text.includes(name)) return false;
  // The longest first: of two that begin alike the pattern takes the one written first.
  const longer = others
    .filter((other) => other.length > name.length && other.includes(name))
    .sort((one, other) => other.length - one.length);
  if (longer.length === 0) return text.includes(name);
  const places = new RegExp(
    [...longer, name].map((written) => RegExp.escape(written)).join('|'),
    'gu',
  );
  return [...text.matchAll(places)].some((place) => place[0] === name);
}

/**
 * Whether `text` names `name`. In a script with spaces only as a whole word:
 * `Ann` is not in `Anna`. In one without, anywhere but inside a longer name
 * of `others`, the other characters' names: «ミナト» does not name ミナ.
 */
export function names(text: string, name: string, others: readonly string[] = []): boolean {
  if (!SPACED.test(name)) return isOutsideLonger(text, name, others);
  let at = text.indexOf(name);
  while (at >= 0) {
    const edges = `${text[at - 1] ?? ' '}${text[at + name.length] ?? ' '}`;
    if (!/[\p{L}\p{N}]/u.test(edges)) return true;
    at = text.indexOf(name, at + 1);
  }
  return false;
}

/**
 * A letter of a word at a place of a text, read as a whole character: one
 * outside the BMP is two UTF-16 units, neither a letter alone. A mark
 * (category M) is of the letter before it: «é» written as «e» and an accent
 * is one letter of the word.
 */
const WORD_LETTER_AT = /[\p{L}\p{M}\p{N}]/uy;
const WORD_LETTER_BEFORE = /(?<=[\p{L}\p{M}\p{N}])/uy;
/**
 * Letters an ending may add to a term's last word of `ENDED` letters or more.
 * As whole words alone, the terms of one game left 1,944 lines that hold them
 * with an ending, «crops» for «crop»; a shorter word takes none, or «fee»
 * would be in «feel», «tab» in «table», «car» in «care».
 */
const ENDING = 2;
const ENDED = 4;

/** The letter of a word that starts at `at` of `text`, whole; null where none does. */
function wordLetterAt(text: string, at: number): string | null {
  WORD_LETTER_AT.lastIndex = at;
  return WORD_LETTER_AT.exec(text)?.[0] ?? null;
}

/** Whether a letter of a word ends right before `at` of `text`. */
function isWordLetterBefore(text: string, at: number): boolean {
  WORD_LETTER_BEFORE.lastIndex = at;
  return WORD_LETTER_BEFORE.test(text);
}

/** Whether `text` holds `term` as whole words, its last word with an ending or none. */
function holdsWords(text: string, term: string): boolean {
  const first = text.indexOf(term);
  if (first < 0) return false;
  const last = term.split(/\s+/u).at(-1) ?? '';
  const ending = (last.match(/\p{L}/gu) ?? []).length >= ENDED ? ENDING : 0;
  for (let at = first; at >= 0; at = text.indexOf(term, at + 1)) {
    if (isWordLetterBefore(text, at)) continue;
    let end = at + term.length;
    for (let added = 0; added < ending; added++) {
      const letter = wordLetterAt(text, end);
      if (letter === null) break;
      end += letter.length;
    }
    if (wordLetterAt(text, end) === null) return true;
  }
  return false;
}

/**
 * Whether `text`, `lower` in small letters, names the term written `term`, by the rule of termsIn.
 * `others` are asked for only when a term in a script without spaces stands in the text: few do.
 */
function holdsTerm(
  text: string,
  lower: string,
  term: string,
  others: () => readonly string[],
): boolean {
  const source = term.trim();
  if (source === '') return false;
  const isPhrase = /\s/u.test(source);
  const [written, phrase] = isPhrase ? [lower, source.toLowerCase()] : [text, source];
  if (!written.includes(phrase)) return false;
  if (SPACED.test(source)) return holdsWords(written, phrase);
  const candidates = isPhrase ? others().map((other) => other.toLowerCase()) : others();
  return isOutsideLonger(written, phrase, candidates);
}

/**
 * The terms of `glossary` that `text` names. In a script with spaces a term
 * is whole words: `kid` is not in "kidding", `ore` not in "more" (6,463 lines
 * of one game held a term only so); in one without, anywhere but inside a
 * longer name of `others` or a longer term of the glossary itself: «灯台» does
 * not name 灯. `others` are the characters' names, and the other terms when the
 * glossary is not the whole one. A term of several words is found in any
 * letter case: `lantern oil` is the item «Lantern Oil» too. One word keeps its
 * case: `Tab` and `Pass`, a key's and a button's name, would reach every
 * "tab" and "pass".
 */
export function termsIn<T extends Pick<PromptName, 'source'>>(
  text: string,
  glossary: readonly T[],
  others: readonly string[] = [],
): T[] {
  const lower = text.toLowerCase();
  const written = () =>
    [...others, ...glossary.map(({ source }) => source)].map((name) => name.trim());
  return glossary.filter((term) => holdsTerm(text, lower, term.source, written));
}
