import { PROJECTS_PATH } from '@mythori/shared/contract/projects-api.ts';
import type { ProjectsAnswer } from '@mythori/shared/types/project/projects-api.ts';
import { Elysia } from 'elysia';
import { listProjects } from './store/projects.ts';
import { projectAnswer } from './tools/project-answer.ts';
import type { ProjectsAccess } from './types/projects.ts';

async function answerList({ db, workspaceId }: ProjectsAccess): Promise<ProjectsAnswer> {
  const projects = await listProjects(db, workspaceId);
  return { projects: projects.map(projectAnswer) };
}

/** The projects of the workspace the access names. */
export function projectsRoutes(access: (request: Request) => ProjectsAccess) {
  return new Elysia().get(PROJECTS_PATH, ({ request }) => answerList(access(request)));
}
