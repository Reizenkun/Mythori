export type LineWrap = 'spaces' | 'anywhere' | 'words';

export interface ScriptTable {
  /** The script's base letters: those most languages written in it share. */
  letters: string;
  /** Punctuation its typography writes besides the quotes: dashes, ellipsis, its own marks. */
  punctuation: string;
  /** Outer and inner quotes, each as the opening and the closing mark. */
  quotes: [string, string];
  /** Average advance of a letter in em, for a width estimate without a font file. */
  em: number;
  wrap: LineWrap;
  /** The mark that ends a statement; absent, a full stop (.); empty, the writing ends a sentence with no mark. */
  fullStop?: string;
  /** Absent, a comma (,). */
  comma?: string;
}

/** What a language does its own way, beyond its letters and quotes. A language the tables do not know does none of it. */
export interface LanguageRules {
  /** ?.. and !..: an ellipsis after a question or exclamation mark takes two dots. */
  twoDotsAfterMark?: boolean;
  /** ?! where both marks end a sentence, never !?. */
  questionFirst?: boolean;
  /** A space before ; : ! ? and inside « ». */
  spacedPunctuation?: boolean;
  /** A model's refusal of the work, written in the language: a regular expression, matched ignoring case. */
  refusal?: string;
  /** A model's note to the reader, written in the language: a regular expression, matched ignoring case. */
  note?: string;
  /** Particles the language joins to a word with a hyphen, which a word in Latin letters never takes. */
  particles?: string[];
}

export interface LanguageTable extends LanguageRules {
  /** Letters the language adds to its script's base letters. */
  letters?: string;
  punctuation?: string;
  quotes?: [string, string];
  /** The full stop and the comma, where the language writes others than its script. */
  fullStop?: string;
  comma?: string;
}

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
