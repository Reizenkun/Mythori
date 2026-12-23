import type { ProjectSummary } from '@mythori/shared/types/project/projects-api.ts';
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
