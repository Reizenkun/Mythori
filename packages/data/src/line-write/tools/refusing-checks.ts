import { LINE_ISSUE_FOUND_LIMIT } from '@mythori/shared/contract/projects-api.ts';
import type { LineIssue } from '@mythori/shared/types/project/projects-api.ts';
import { isPunctuationOnly, sourceLeft } from '@mythori/shared/validate/line.ts';
import { requestMark } from '@mythori/shared/validate/request-mark.ts';

/** A translation to write, and what it is judged against. */
interface CheckedText {
  text: string;
  source: string;
  /** The two languages by their tags. */
  sourceLanguage: string;
  language: string;
}

/**
 * What no translation may hold, in a fixed order: letters of the original, then a mark of the
 * request. Empty when the text may be written.
 */
export function refusingIssues(checked: CheckedText): LineIssue[] {
  const { text, source, sourceLanguage, language } = checked;
  const issues: LineIssue[] = [];
  // The long-vowel mark of kana is a letter by its script, but a text of marks alone, such as a
  // divider drawn with it, holds no word left untranslated.
  const letter = isPunctuationOnly(text)
    ? null
    : sourceLeft(text, { source: sourceLanguage, target: language });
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
