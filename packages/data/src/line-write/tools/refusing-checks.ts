import { BUNDLE_LINE_TOKENS_LIMIT } from '@mythori/shared/contract/project-bundle.ts';
import { LINE_ISSUE_FOUND_LIMIT } from '@mythori/shared/contract/projects-api.ts';
import type { LineIssue } from '@mythori/shared/types/project/projects-api.ts';
import { isPunctuationOnly, sourceLeft } from '@mythori/shared/validate/line.ts';
import { requestMark } from '@mythori/shared/validate/request-mark.ts';

/** A translation to write, and what it is judged against. */
interface CheckedText {
  text: string;
  source: string;
  /** What the game reads in the original and a translation keeps as it is, in any letters. */
  tokens: readonly string[];
  /** The two languages by their tags. */
  sourceLanguage: string;
  language: string;
}

/**
 * What no translation may hold, in a fixed order: letters of the original outside the line's
 * tokens, then a mark of the request. Empty when the text may be written.
 */
export function refusingIssues(checked: CheckedText): LineIssue[] {
  const { text, source } = checked;
  const issues: LineIssue[] = [];
  const letter = letterLeft(checked);
  if (letter !== null) {
    issues.push({ code: 'line.source_left', found: letter });
  }
  const mark = requestMark(source, text);
  if (mark !== null) {
    const found = [...mark].slice(0, LINE_ISSUE_FOUND_LIMIT).join('');
    issues.push({ code: 'line.request_mark', found });
  }
  return issues;
}

/** The first letter of the original's own script outside the tokens; null when there is none. */
function letterLeft({ text, tokens, sourceLanguage, language }: CheckedText): string | null {
  // The long-vowel mark of kana is a letter by its script, but a text of marks alone, such as a
  // divider drawn with it, holds no word left untranslated.
  const letterIn = (words: string) =>
    isPunctuationOnly(words)
      ? null
      : sourceLeft(words, { source: sourceLanguage, target: language });
  // A text without a letter has none outside its tokens either: only one with a letter pays for
  // the search of them.
  return letterIn(text) === null ? null : letterIn(withoutTokens(text, tokens));
}

/**
 * The text but for every place a token stands at, the places found in the text as written: what
 * a removal brings together is no token.
 */
function withoutTokens(text: string, tokens: readonly string[]): string {
  const listed = [...new Set(tokens)]
    .filter((token) => token !== '' && token.length <= text.length)
    .slice(0, BUNDLE_LINE_TOKENS_LIMIT);
  const isToken = new Uint8Array(text.length);
  for (const token of listed) {
    markPlaces(isToken, text, token);
  }
  const rest: string[] = [];
  for (let at = 0; at < text.length; at += 1) {
    if (isToken[at] === 0) {
      rest.push(text.charAt(at));
    }
  }
  return rest.join('');
}

/**
 * Marks every place the token stands at, overlapping ones too, in one pass that never steps back
 * in the text: the search of Knuth, Morris and Pratt. For the longest text and 1,000 tokens that
 * almost stand in it, `indexOf` took 20 s, and this one takes about 1 s.
 */
function markPlaces(isToken: Uint8Array, text: string, token: string): void {
  const repeats = repeatsOf(token);
  let matched = 0;
  let markedUntil = 0;
  for (let at = 0; at < text.length; at += 1) {
    matched = matchedAfter(token, repeats, matched, text.charCodeAt(at));
    if (matched === token.length) {
      for (let i = Math.max(markedUntil, at + 1 - matched); i <= at; i += 1) {
        isToken[i] = 1;
      }
      markedUntil = at + 1;
      // At once, not by the next character: a look past the token's end took twice the time.
      matched = repeats[matched - 1] ?? 0;
    }
  }
}

/** For each beginning of the token, by its last place: how much of the token its end repeats. */
function repeatsOf(token: string): Int32Array {
  const repeats = new Int32Array(token.length);
  let matched = 0;
  for (let at = 1; at < token.length; at += 1) {
    matched = matchedAfter(token, repeats, matched, token.charCodeAt(at));
    repeats[at] = matched;
  }
  return repeats;
}

/** How much of the token's beginning stands right before the place after one more character. */
function matchedAfter(token: string, repeats: Int32Array, before: number, unit: number): number {
  let matched = before;
  while (matched > 0 && token.charCodeAt(matched) !== unit) {
    matched = repeats[matched - 1] ?? 0;
  }
  return token.charCodeAt(matched) === unit ? matched + 1 : matched;
}
