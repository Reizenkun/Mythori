import type { DecisionRow } from '@mythori/shared/types/project/decisions-api.ts';
import type { ProjectSummary } from '@mythori/shared/types/project/projects-api.ts';
import type { FactEdit } from '../../../../../lib/types/fact-edits.ts';
import type { DecisionGroup } from '../types/decisions.ts';

/** What tells a group from the others of its project. */
export function groupKey({ question, language }: Omit<DecisionGroup, 'open' | 'lines'>): string {
  return `${question} ${language ?? ''}`;
}

/** The id of the field that takes the answer to a decision. */
export function answerFieldId(decisionId: string): string {
  return `answer-${decisionId}`;
}

/**
 * Whether the answer leaves nothing of the question: a title can miss a form for one gender more
 * than the user gave one for.
 */
export function isWhole({ question, term }: DecisionRow, { forms }: FactEdit['set']): boolean {
  if (question !== 'term_form' || term === undefined) {
    return true;
  }
  const given = typeof forms === 'object' && forms !== null ? Object.keys(forms) : [];
  return term.missingForms.every((gender) => given.includes(gender));
}

/**
 * The language of a question, or for one about the original the first the project is translated
 * into: the page names the characters in it. The backend refuses the blank one of a project that
 * has none.
 */
export function languageOf(
  { language }: Pick<DecisionGroup, 'language'>,
  { targetLanguages }: ProjectSummary,
): string {
  return language ?? targetLanguages[0] ?? '';
}
