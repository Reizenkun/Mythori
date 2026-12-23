// The game's tags a translation keeps, and the ones it need not: a reading of
// the source's characters, a row break that only fitted the source's row, a
// token the adapter drops when it lays the line out. One Japanese game
// translated into English had a card for every line with
// `<ruby="はなもり">花守</ruby>` or a `<br>` inside a sentence: the model had
// left both out, rightly, and asked again it could only leave them out again.

// A tag the game reads, with what it carries: `<strong>`, `</speed>`, `<speed 2.0>`,
// `<value=3>`, a tag holding one (`<icon <value 1> 20 -15>`). `<lang …>` names the
// language of the text inside it, which a translation changes, so whether it
// stays is not this check's to say.
const GAME_TAG = /<\/?(?!lang\b)[a-zA-Z][\w-]*(?:[= ](?:[^<>]|<[^<>]*>)*)?\/?>/g;
const TAG_NAME = /^<\/?[a-zA-Z][\w-]*/;
const LATIN = /\p{scx=Latn}/u;
const LETTER = /\p{L}/u;
const BEFORE_A_BREAK = /(?:\s|<[^<>]*>|[\p{Pf}\p{Pe}"'])+$/u;
const AFTER_A_BREAK = /^(?:\s|<[^<>]*>)+/u;
/** What a sentence, a heading or a trailing-off ends with: a break after it is the text's own. */
const ENDS_A_SENTENCE = /[\p{Sentence_Terminal}…‥:：]$/u;

/** Tags of the game a translation need not keep, as the project's adapter tells them. */
export interface Leavable {
  /** The line-break tokens of the windows that start a new row by themselves or by the app's layout. */
  lineBreaks: string[];
  /** The patterns (JavaScript regular expression sources) of the control tokens the layout drops. */
  dropped: string[];
}

const nameOf = (tag: string) => tag.match(TAG_NAME)?.[0] ?? tag;

/** A tag that carries words of a script other than Latin: a reading such as `<ruby=かんじ>`, which is the source's own writing. */
function carriesWords(tag: string): boolean {
  return [...tag.slice(nameOf(tag).length)].some((ch) => LETTER.test(ch) && !LATIN.test(ch));
}

/**
 * A tag as a translation must keep it: whole, or by its name alone when it
 * carries words, which the translation writes in its own language: kept as
 * they were, they are the original's text left in.
 */
const tagKey = (tag: string) => (carriesWords(tag) ? nameOf(tag) : tag);

/** What is left of the tags `from` after taking out `taken`, each once. */
export function without(from: string[], taken: string[]): string[] {
  const left = taken.map(tagKey);
  return from.filter((item) => {
    const at = left.indexOf(tagKey(item));
    if (at < 0) return true;
    left.splice(at, 1);
    return false;
  });
}

/** The items of `from` that `among` holds too, as many times as both hold them. */
export const common = (from: string[], among: string[]) => without(from, without(from, among));

/**
 * The lost tags without the readings a translation left out whole: an
 * opening tag that carries the source's words together with its closing tag.
 * The words it wrapped stand in the translation as plain text; half of the
 * pair left in is broken markup and stays lost.
 */
function withoutReadings(lost: string[]): string[] {
  let left = lost;
  for (const tag of lost) {
    const closing = `</${nameOf(tag).slice(1)}>`;
    const isReading =
      !tag.startsWith('</') && carriesWords(tag) && left.includes(tag) && left.includes(closing);
    if (isReading) left = without(without(left, [tag]), [closing]);
  }
  return left;
}

/** How many times `token` stands inside a sentence of `source`: words before it that end no sentence, and words after it. */
export function wrapBreaks(source: string, token: string): number {
  if (token === '') return 0;
  const parts = source.split(token);
  let count = 0;
  let before = '';
  for (let i = 0; i + 1 < parts.length; i++) {
    before += parts[i]!;
    const head = before.replace(BEFORE_A_BREAK, '');
    const goesOn = parts[i + 1]!.replace(AFTER_A_BREAK, '') !== '';
    if (head !== '' && goesOn && !ENDS_A_SENTENCE.test(head)) count++;
    before += token;
  }
  return count;
}

function isDropped(tag: string, patterns: string[]): boolean {
  return patterns.some((pattern) => {
    try {
      return new RegExp(`^(?:${pattern})$`, 'u').test(tag);
    } catch {
      return false;
    }
  });
}

/** The lost tags without the row breaks that only wrapped the source's rows, as many as it holds inside its sentences. */
function withoutWraps(lost: string[], source: string, lineBreaks: string[]): string[] {
  let left = lost;
  for (const token of lineBreaks) {
    for (let wraps = wrapBreaks(source, token); wraps > 0 && left.includes(token); wraps--)
      left = without(left, [token]);
  }
  return left;
}

/**
 * The tags of `before` that `after` does not hold, as many times as they are
 * missing. Never a reading left out whole; and, told what the adapter lets a
 * translation leave out, neither a dropped token nor a break inside a sentence.
 */
export function lostTags(before: string, after: string, leavable?: Leavable): string[] {
  const lost = withoutReadings(without(before.match(GAME_TAG) ?? [], after.match(GAME_TAG) ?? []));
  if (!leavable) return lost;
  const asked = lost.filter((tag) => !isDropped(tag, leavable.dropped));
  return withoutWraps(asked, before, leavable.lineBreaks);
}
