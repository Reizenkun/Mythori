import type { UtterancePart } from '../utterance/utterance.ts';

export type DialogueBrackets = 'remove' | 'guillemets' | 'keep';

export interface TypographyOptions {
  /** Outer speech marks of a dialogue line: removed, made the language's own quotes («» in Russian), or kept. */
  dialogueBrackets: DialogueBrackets;
  /** What `～` becomes. */
  tilde: '~' | '' | '—';
  /** Words allowed to mix scripts (brand names, terms kept as is). */
  allowMixed: string[];
  /** Whether the target encoding can store a character; quotes fall back when not. */
  canEncode: (char: string) => boolean;
  /** The translation's language (BCP 47, e.g. "ru", "en", "zh-Hans"). Always the project's: no language is assumed. */
  target: string;
  /**
   * The original line, when known: quotes the translation puts at its ends where the original has
   * none are taken off, and a phrase it finishes ends with a full stop in the translation too.
   */
  source?: string;
  /**
   * The original's language (BCP 47), when known: its full stop and comma left in the translation
   * become the translation's own, and its quotes tell better where the original ends a phrase.
   */
  sourceLanguage?: string;
  /** Where the line stands in the reply the game cuts into several lines, when it is one of them. */
  utterance?: UtterancePart;
}

/** The languages of the original and of its translation, both BCP 47. */
export interface LanguagePair {
  source: string;
  target: string;
}

export interface TypographyChange {
  rule: string;
  before: string;
  after: string;
}
