import { PROJECTS_PATH, projectsAnswer } from '@mythori/shared/contract/projects-api.ts';
import type { ProjectsAnswer } from '@mythori/shared/types/project/projects-api.ts';
import { request } from '../../../lib/tools/api/index.ts';
import type { ApiAnswer } from '../../../lib/types/api.ts';

/** The projects of the workspace, in the backend's order. */
export function readProjects(signal: AbortSignal): Promise<ApiAnswer<ProjectsAnswer>> {
  return request({ method: 'GET', path: PROJECTS_PATH, answer: projectsAnswer, signal });
}
