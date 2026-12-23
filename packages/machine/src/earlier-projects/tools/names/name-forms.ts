// A name in a translation, in any of its forms. A language declines names:
// «Марина», «Марины» and «Мариной» are one name, and «дерево Косимы» holds
// the card's «Косима». Looked for as the card writes it, a name was missed in
// 30 terms of one game's glossary, where 3 characters really had two names.
//
// The rule knows no language. In a script that writes capitals (Latin,
// Cyrillic, Greek, Armenian, Georgian) words are spaced and an ending
// follows the stem: a form is the name with up to three letters more, or the
// name less its last letter (two, for a long name) with up to three letters
// in their place (two, for a short name's last letter). In any other script
// (Chinese, Japanese, Korean, Arabic, Hebrew, Thai) the name is a part of the
// text as it is: particles and prefixes join it, and no spaces tell words
// apart.

/** Letters an ending adds, or puts in place of the name's last ones. */
const ENDING = 3;
/** A shorter name is only itself: «Ли» is not in «Лис». */
const SHORTEST_DECLINED = 3;
/** From this length a name may lose two letters to its ending: «Синий», «Синего». */
const LONG = 5;
/**
 * Letters an ending puts in place of a shorter name's last one: «Юмы», «Юмой».
 * Three let «Рин» be in «Рисую», «Коки» in «Кокэси» and «Наги» in «Наглая»,
 * while no form of a short name in three games took more than two.
 */
const SHORT_ENDING = 2;
/**
 * A stem this long may take any ending in a rename: «по-мариновски» becomes
 * «по-кариновски». Four letters made «маринованный» a word of «Мария», and
 * «команды» and «комары» words of «Комаки».
 */
const DERIVED_STEM = 5;

const WORD = /[\p{L}\p{M}\p{N}]+/gu;
const CASED = /[\p{Lu}\p{Ll}\p{Lt}]/u;
const NOTE = /\s*[(（][^)）]*[)）]/gu;

/** The name without a note in brackets: «Аяка (Аоки Аяка)» is written «Аяка». */
export function bareName(name: string): string {
  return name.replace(NOTE, '').trim();
}

const lettersOf = (text: string) => [...text.toLowerCase()];

/** Whether `word` begins with `stem` and goes on by `min` to `max` letters. */
function goesOn(word: string[], stem: string[], min: number, max: number): boolean {
  const extra = word.length - stem.length;
  if (extra < min || extra > max) return false;
  return stem.every((letter, i) => word[i] === letter);
}

const isCapital = (letter: string) => letter !== letter.toLowerCase();

/**
 * Whether one word is a form of a one-word name, in a script that writes
 * capitals. A name keeps its capital in every form: without that, «Конта»
 * was in «конфет» and «Рин» in «риса».
 */
export function isFormOf(word: string, name: string): boolean {
  const wordLetters = lettersOf(word);
  const nameLetters = lettersOf(name);
  const losesCapital = isCapital([...name][0] ?? '') && !isCapital([...word][0] ?? '');
  if (losesCapital) return false;
  if (nameLetters.length < SHORTEST_DECLINED) return wordLetters.join('') === nameLetters.join('');
  if (goesOn(wordLetters, nameLetters, 0, ENDING)) return true;
  const inPlaceOfLast = nameLetters.length >= LONG ? ENDING : SHORT_ENDING;
  if (goesOn(wordLetters, nameLetters.slice(0, -1), 1, inPlaceOfLast)) return true;
  return nameLetters.length >= LONG && goesOn(wordLetters, nameLetters.slice(0, -2), 1, ENDING);
}

/** The letters every form of a one-word name begins with, by isFormOf's rule. */
function stemOf(name: string): string {
  const letters = lettersOf(name);
  if (letters.length < SHORTEST_DECLINED) return letters.join('');
  const cut = letters.length >= LONG ? 2 : 1;
  return letters.slice(0, -cut).join('');
}

/** A final «ς» as «σ»: toLowerCase writes Σ by what follows it, so a word alone and inside its text may differ there. */
const sigmaAsOne = (text: string) => text.replaceAll('ς', 'σ');

/** How many first letters two words share. */
function sharedStart(a: string[], b: string[]): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

/**
 * Whether `word`, a form of `name`, is nearer a form of another character's
 * name: it shares a longer start with it, or as long a one and fewer letters
 * besides. With cards «Аки» and «Акира», «Акиры» is Акира's and «Аки» is
 * Аки's, though each is a form of both; «Харука» and «Харуми» are forms of each
 * other too.
 */
function isNearerOther(word: string, name: string, others: readonly string[]): boolean {
  const wordLetters = lettersOf(word);
  const nameLetters = lettersOf(name);
  const shared = sharedStart(wordLetters, nameLetters);
  const apart = wordLetters.length + nameLetters.length - 2 * shared;
  return others.some((written) => {
    const other = bareName(written);
    if (!isFormOf(word, other)) return false;
    const otherLetters = lettersOf(other);
    const sharedWithOther = sharedStart(wordLetters, otherLetters);
    const apartFromOther = wordLetters.length + otherLetters.length - 2 * sharedWithOther;
    return sharedWithOther > shared || (sharedWithOther === shared && apartFromOther < apart);
  });
}

/** In a script without capitals: `name`, or a longer name of `others` that holds it, at each place it stands («リンコ» holds «リン»). */
function uncasedPlaces(name: string, others: readonly string[]): RegExp {
  const longer = others
    .map(bareName)
    .filter((other) => other.length > name.length && other.includes(name));
  return new RegExp([...longer, name].map((written) => RegExp.escape(written)).join('|'), 'gu');
}

/**
 * Whether `text` holds `name` in any of its forms; a name of several words,
 * each of them. `others` are the other characters' names: a word nearer one
 * of them is theirs.
 */
export function holdsName(text: string, name: string, others: readonly string[] = []): boolean {
  const bare = bareName(name);
  if (!CASED.test(bare))
    return (
      bare !== '' &&
      [...text.matchAll(uncasedPlaces(bare, others))].some((place) => place[0] === bare)
    );
  const parts = bare.match(WORD) ?? [];
  // A name whose words do not all have a capital describes someone: «Мать девочки» is «мать девочки»
  // inside a sentence.
  const isDescription = parts.some((part) => !isCapital([...part][0] ?? ''));
  const asWritten = isDescription ? parts.map((part) => part.toLowerCase()) : parts;
  // A text without a part's stem holds no form of it: the words need not be read.
  const lower = sigmaAsOne(text.toLowerCase());
  const hasEveryStem = asWritten.every((part) => lower.includes(sigmaAsOne(stemOf(part))));
  if (!hasEveryStem) return false;
  const words = text.match(WORD) ?? [];
  const isOwnForm = (word: string, part: string) =>
    isFormOf(word, part) && !isNearerOther(word, part, others);
  return (
    asWritten.length > 0 && asWritten.every((part) => words.some((word) => isOwnForm(word, part)))
  );
}

/** `text` in the case of `like`: in capitals, with a small first letter, or as it is. */
function inCaseOf(text: string, like: string): string {
  const letters = [...like];
  const isShouted =
    letters.length > 1 && like === like.toUpperCase() && like !== like.toLowerCase();
  if (isShouted) return text.toUpperCase();
  const first = letters[0] ?? '';
  const isSmall = first === first.toLowerCase() && first !== first.toUpperCase();
  return isSmall ? text.toLowerCase() : text;
}

/**
 * How many last letters of `from` a rename may replace, longest stem first.
 * A stem of two letters says too little to rewrite a text by: «Рин» would
 * turn «Рис» into «Рос».
 */
function cutsOf(from: string[]): number[] {
  const cuts = from.length >= LONG ? [0, 1, 2] : [0, 1];
  return cuts.filter((cut) => from.length - cut >= SHORTEST_DECLINED);
}

/**
 * `word` as the same form of `to` that it is of `from`; null when it is no
 * form of `from`, or the two names do not end alike. A form keeps the
 * name's capital, as in isFormOf; a word made from a long stem need not:
 * «по-мариновски».
 */
function renamedWord(word: string, from: string, to: string): string | null {
  const wordLetters = lettersOf(word);
  const fromLetters = lettersOf(from);
  const toAsWritten = [...to];
  const keepsCapital = !isCapital([...from][0] ?? '') || isCapital([...word][0] ?? '');
  if (keepsCapital && wordLetters.join('') === fromLetters.join('')) return inCaseOf(to, word);
  for (const cut of cutsOf(fromLetters)) {
    const stem = fromLetters.slice(0, fromLetters.length - cut);
    const fromEnding = fromLetters.slice(fromLetters.length - cut).join('');
    const endsAlike =
      cut < toAsWritten.length &&
      fromEnding ===
        lettersOf(to)
          .slice(toAsWritten.length - cut)
          .join('');
    const isDerived = cut > 0 && stem.length >= DERIVED_STEM;
    if (!endsAlike || (!keepsCapital && !isDerived)) continue;
    if (!goesOn(wordLetters, stem, 1, isDerived ? Infinity : ENDING)) continue;
    const renamed = [
      ...toAsWritten.slice(0, toAsWritten.length - cut),
      ...[...word].slice(stem.length),
    ].join('');
    return inCaseOf(renamed, word);
  }
  return null;
}

/** Every whole `phrase` in `text`, ignoring case, replaced by `to`; where a longer name of `staying` that holds it stands, it stays. */
function replaceWhole(
  text: string,
  phrase: string,
  to: string,
  staying: readonly string[],
): string {
  const lower = phrase.toLowerCase();
  const longer = staying
    .map(bareName)
    .filter((name) => name.length > phrase.length && name.toLowerCase().includes(lower));
  const places = [...longer, phrase].map((written) => RegExp.escape(written)).join('|');
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{M}\\p{N}])(?:${places})(?![\\p{L}\\p{M}\\p{N}])`,
    'giu',
  );
  return text.replace(pattern, (found) =>
    found.toLowerCase() === lower ? inCaseOf(to, found) : found,
  );
}

/**
 * `text` with `from` written as `to`, form for form: «госпожа Марина» and
 * «рамен по-мариновски» become «госпожа Карина» and «рамен по-кариновски».
 * A form whose ending `to` cannot take as it is (the two names end
 * differently) stays, and so does a name of several words in another form:
 * `holdsName(result, from)` tells whether any is left. Another character's
 * name in `others` stays, as in holdsName, and so does `to` itself: the new
 * name may be the old one with letters more, and «дом Минамико» renamed from
 * «Минами» to «Минамико» became «дом Минамикоко».
 */
export function renameIn(
  text: string,
  from: string,
  to: string,
  others: readonly string[] = [],
): string {
  const source = bareName(from);
  const target = bareName(to);
  if (!source || !target) return text;
  const staying = [...others, target];
  if (!CASED.test(source))
    return text.replace(uncasedPlaces(source, staying), (place) =>
      place === source ? target : place,
    );
  const isOneWord = (source.match(WORD) ?? []).length === 1;
  if (!isOneWord) return replaceWhole(text, source, target, staying);
  return text.replace(WORD, (word) => {
    const renamed = renamedWord(word, source, target);
    const isOthers = renamed !== null && isNearerOther(word, source, staying);
    return renamed === null || isOthers ? word : renamed;
  });
}
