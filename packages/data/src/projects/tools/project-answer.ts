import type { ProjectSummary as SummaryAnswer } from '@mythori/shared/types/project/projects-api.ts';
import type { ProjectSummary } from '../types/projects.ts';

/** What an answer shows of the project. */
export function projectAnswer(project: ProjectSummary): SummaryAnswer {
  const { id, name, sourceLanguage, targetLanguages } = project;
  return { id, name, sourceLanguage, targetLanguages };
}
