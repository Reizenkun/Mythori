import {
  DICTIONARY_SCRIPTS,
  INDIC_BLOCKS,
  LANGUAGES,
  LATIN_TABLE,
  type LanguageRules,
  type LineWrap,
  SCRIPT_DEFAULTS,
  SCRIPT_LANGUAGES,
  SCRIPT_MIXES,
  SCRIPTS,
  type ScriptTable,
} from './tables.ts';

// How a language is written: the script its tag resolves to (`zh` → Hans,
// `sr-Latn` → Latn), the letters and punctuation a font must draw for it, the
// quotes its typography writes, how wide a letter is on average, where a line
// may break, and what the language does its own way (Russian's «?..», French
// spaces before «!»). The app's checks, layout, typography and prompts read it
// instead of assuming a language: this is the one place a language's ways live.
//
// Fallbacks: a script the tables do not list (Bengali, Tamil, Ethiopic, …)
// takes its letters from Unicode, Latin quotes, the full stop and the comma
// of English, and an average letter of 0.6 em. For a script outside the Indic
// block layout the letters are simply its first in Unicode, which may include
// a rare one a font lacks. A tag no script can be found for (not a language
// tag, or one Intl does not know) is written like English. A language the
// tables do not know has no rules of its own.

export type { LanguageRules, LineWrap } from './tables.ts';

export interface Writing {
  /** The tag as given, e.g. "zh-Hans". */
  tag: string;
  /** The language subtag, e.g. "zh" for "zh-Hans"; "en" for a tag that is none. */
  language: string;
  /** The language's English name, e.g. "Russian", "Simplified Chinese"; the tag itself when Intl does not know it. */
  name: string;
  /** ISO 15924 code of the script: "Cyrl", "Latn", "Hans", "Jpan", "Kore", … */
  script: string;
  /** The Unicode scripts its letters belong to, as a regular expression names them (`\p{scx=Hira}`): Japanese is Hani, Hira and Kana. */
  scripts: string[];
  /** The language's letters: its own additions first, then its script's base letters. */
  letters: string;
  /** The punctuation its typography writes: dashes, ellipsis, its quotes and its own marks. */
  punctuation: string;
  /** Every character a font for the language must draw: its letters, then its punctuation. */
  sample: string;
  /** Opening and closing outer quotes, then the inner ones: «» and „“ for Russian, “” and ‘’ for English. */
  quotes: { outer: [string, string]; inner: [string, string] };
  /** The mark that ends a statement: . in Russian, 。 in Japanese; empty when the writing ends a sentence with no mark, as Thai. */
  fullStop: string;
  /** The comma: , in Russian, 、 in Japanese, ، in Arabic. */
  comma: string;
  /** Average advance of a letter in em, for a width estimate without a font file. */
  em: number;
  /** Where a line may break: at spaces; between any two characters (CJK, keeping the line-start rules); at dictionary words (Thai). */
  wrap: LineWrap;
  /** What the language does its own way: its punctuation habits, and how a model refusing or commenting in it writes. */
  rules: LanguageRules;
}

/** The fallback for a tag no script can be found for. */
const DEFAULT_TAG = 'en';
const MAX_UNICODE_LETTERS = 160;
const cache = new Map<string, Writing>();
const unicodeLetters = new Map<string, string>();

/** The language's English name: «zh-Hans» → "Simplified Chinese"; the tag itself when Intl does not know it. */
export function languageName(tag: string): string {
  try {
    const name = new Intl.DisplayNames(['en'], { type: 'language' }).of(tag);
    return name && name !== tag ? name : tag;
  } catch {
    return tag;
  }
}

/** The ISO 15924 script the tag is written in (`ru` → Cyrl, `zh-TW` → Hant), or null when it cannot be told. */
export function scriptOf(tag: string): string | null {
  try {
    return new Intl.Locale(tag).maximize().script ?? null;
  } catch {
    return null;
  }
}

/**
 * Letters (and their marks) of a script the tables do not list, from
 * Unicode: an Indic script's vowels, consonants and signs, any other
 * script's first letters in the Basic Multilingual Plane (presentation
 * forms left out). Empty when the engine does not know the script.
 */
function lettersFromUnicode(script: string): string {
  const known = unicodeLetters.get(script);
  if (known !== undefined) return known;
  const base = INDIC_BLOCKS[script];
  const ranges: [number, number][] =
    base === undefined
      ? [[0x80, 0xfaff]]
      : [
          [base + 0x01, base + 0x03],
          [base + 0x05, base + 0x39],
          [base + 0x3e, base + 0x4d],
        ];
  let letters = '';
  try {
    const inScript = new RegExp(`^\\p{Script=${script}}$`, 'u');
    const letterLike = /^[\p{L}\p{M}]$/u;
    for (const [from, to] of ranges) {
      for (let cp = from; cp <= to && letters.length < MAX_UNICODE_LETTERS; cp++) {
        const ch = String.fromCharCode(cp);
        if (inScript.test(ch) && letterLike.test(ch)) letters += ch;
      }
    }
  } catch {
    letters = '';
  }
  unicodeLetters.set(script, letters);
  return letters;
}

function tableFor(script: string): ScriptTable | null {
  const known = SCRIPTS[script];
  if (known) return known;
  const letters = lettersFromUnicode(script);
  if (!letters) return null;
  return {
    letters,
    punctuation: '—…',
    quotes: ['“”', '‘’'],
    em: 0.6,
    wrap: DICTIONARY_SCRIPTS.has(script) ? 'words' : 'spaces',
  };
}

const pair = (s: string): [string, string] => [s.charAt(0), s.charAt(1)];
const unique = (s: string) => [...new Set(s)].join('');

/** How the language with this BCP 47 tag is written; see the file comment for the fallbacks. */
export function writingOf(tag: string): Writing {
  const cached = cache.get(tag);
  if (cached) return cached;
  let script = scriptOf(tag);
  let table = script ? tableFor(script) : null;
  if (!script || !table) {
    script = 'Latn';
    table = LATIN_TABLE;
  }
  let language: string;
  try {
    language = new Intl.Locale(tag).language;
  } catch {
    language = DEFAULT_TAG;
  }
  const {
    letters: ownLetters,
    punctuation: ownPunctuation,
    quotes: ownQuotes,
    fullStop: ownFullStop,
    comma: ownComma,
    ...rules
  } = LANGUAGES[script]?.[language] ?? SCRIPT_DEFAULTS[script] ?? {};
  const [outer, inner] = ownQuotes ?? table.quotes;
  const letters = unique((ownLetters ?? '') + table.letters);
  const punctuation = unique(table.punctuation + (ownPunctuation ?? '') + outer + inner);
  const writing: Writing = {
    tag,
    language,
    name: languageName(tag),
    script,
    scripts: SCRIPT_MIXES[script] ?? [script],
    letters,
    punctuation,
    sample: letters + punctuation,
    quotes: { outer: pair(outer), inner: pair(inner) },
    fullStop: ownFullStop ?? table.fullStop ?? '.',
    comma: ownComma ?? table.comma ?? ',',
    em: table.em,
    wrap: table.wrap,
    rules,
  };
  cache.set(tag, writing);
  return writing;
}

/**
 * Every language the tables know, as a tag: each language with an entry of
 * its own (in another script than its usual one as `sr-Latn`) and the main
 * language of every script listed. What a new project offers, the game's
 * language and the translation's alike; any other tag still works, written as
 * its script is.
 */
export function knownLanguages(): string[] {
  const tags = new Set(SCRIPT_LANGUAGES);
  for (const [script, languages] of Object.entries(LANGUAGES)) {
    for (const language of Object.keys(languages))
      tags.add(scriptOf(language) === script ? language : `${language}-${script}`);
  }
  return [...tags];
}

/** Chinese and Japanese: punctuation of their own (、。「」……——) and lines that break between any two characters. */
export const isCjk = (writing: Pick<Writing, 'script'>) =>
  ['Hans', 'Hant', 'Jpan'].includes(writing.script);
