import { randomUUIDv7 } from 'node:crypto';
import { storableText } from '@mythori/shared/schemas/project/projects.ts';
import { and, asc, eq, type SQL } from 'drizzle-orm';
import type { Database, Transaction } from '../../database/index.ts';
import {
  projectLanguages,
  projectMembers,
  projects,
  sourceVersions,
} from '../../database/index.ts';
import type {
  NewProject,
  ProjectCreated,
  ProjectOrigin,
  ProjectRefusal,
  ProjectSummary,
  ProjectView,
} from '../types/projects.ts';
import { canonicalLanguage, takesOneLanguage } from './languages.ts';

/** The number of the version of its source a project begins with. */
const FIRST_VERSION_NUMBER = 1;

const projectName = storableText.refine((name) => name.trim() !== '');

function checkedName(name: string): string {
  const read = projectName.safeParse(name);
  if (!read.success) {
    throw new TypeError('the name of the project is blank or no text the database keeps', {
      cause: read.error,
    });
  }
  return read.data;
}

/**
 * A copy of the project with its languages in their canonical form. A name or a language that
 * cannot be kept is the caller's mistake, told by a TypeError.
 */
function checkedProject(project: NewProject): NewProject {
  const targetLanguages = project.targetLanguages.map((language) =>
    canonicalLanguage('a target language', language),
  );
  return {
    ...project,
    name: checkedName(project.name),
    sourceLanguage: canonicalLanguage('the source language', project.sourceLanguage),
    notesLanguage: canonicalLanguage('the notes language', project.notesLanguage),
    targetLanguages,
  };
}

/** Why the project cannot be made, its languages in their canonical form; null when it can. */
function refusalOf(project: NewProject): ProjectRefusal | null {
  const { kind, sourceLanguage, targetLanguages } = project;
  if (targetLanguages.length === 0) {
    return 'no_target_language';
  }
  if (targetLanguages.includes(sourceLanguage)) {
    return 'target_is_source';
  }
  const isRepeated = new Set(targetLanguages).size < targetLanguages.length;
  if (isRepeated) {
    return 'language_repeated';
  }
  if (takesOneLanguage(kind) && targetLanguages.length > 1) {
    return 'game_has_one_language';
  }
  return null;
}

/** Makes a project in a transaction of its own: see createProjectIn. */
export async function createProject(db: Database, project: NewProject): Promise<ProjectCreated> {
  // Checked and copied here too: a mistake is told before a connection is waited for, and a
  // caller that changes its project during that wait changes nothing here.
  const asked = checkedProject(project);
  return await db.transaction((transaction) => createProjectIn(transaction, asked));
}

/**
 * Makes a project with its creator as a member, its languages, none of them started, and the
 * first version of its source, which is the current one. A refused project writes nothing. A name
 * or a language that cannot be kept is refused with a TypeError before the database is asked.
 *
 * An import gives the project's id and its mark. When a project of the workspace has the mark
 * already, or any project has the id, the insert fails with PostgreSQL's error 23505, which names
 * the constraint. The transaction can then only be rolled back: the caller looks for the project
 * after that.
 */
export async function createProjectIn(
  transaction: Transaction,
  project: NewProject,
  origin?: ProjectOrigin,
): Promise<ProjectCreated> {
  // Both are copied before any wait: a caller that changes them meanwhile changes nothing here.
  const asked = checkedProject(project);
  const { id, importMark } = origin ?? { id: randomUUIDv7(), importMark: null };
  const reason = refusalOf(asked);
  if (reason !== null) {
    return { kind: 'refused', reason };
  }
  const { workspaceId, createdBy, name, kind, sourceLanguage, notesLanguage } = asked;
  await transaction.insert(projects).values({
    id,
    workspaceId,
    name,
    kind,
    sourceLanguage,
    notesLanguage,
    importMark,
    createdBy,
  });
  await transaction.insert(projectMembers).values({ projectId: id, userId: createdBy });
  const languages = asked.targetLanguages.map((language) => ({
    projectId: id,
    language,
    addedBy: createdBy,
  }));
  await transaction.insert(projectLanguages).values(languages);
  const versionId = randomUUIDv7();
  await transaction.insert(sourceVersions).values({
    id: versionId,
    projectId: id,
    number: FIRST_VERSION_NUMBER,
    writtenBy: createdBy,
  });
  await transaction
    .update(projects)
    .set({ currentSourceVersionId: versionId })
    .where(eq(projects.id, id));
  const created = await findProject(transaction, workspaceId, id);
  if (created === null) {
    throw new Error('the project was not inserted');
  }
  return { kind: 'created', project: created };
}

/** The workspace's project; null when the workspace has none of the id. */
export function readProject(
  db: Database,
  workspaceId: string,
  projectId: string,
): Promise<ProjectView | null> {
  return findProject(db, workspaceId, projectId);
}

/** The workspace's projects in the order they were made. */
export async function listProjects(db: Database, workspaceId: string): Promise<ProjectSummary[]> {
  const views = await projectsWhere(db, eq(projects.workspaceId, workspaceId));
  return views.map(({ id, name, kind, sourceLanguage, targetLanguages, createdAt }) => ({
    id,
    name,
    kind,
    sourceLanguage,
    targetLanguages,
    createdAt,
  }));
}

async function findProject(
  querier: Database | Transaction,
  workspaceId: string,
  id: string,
): Promise<ProjectView | null> {
  const isTheProject = and(eq(projects.workspaceId, workspaceId), eq(projects.id, id));
  const [view] = await projectsWhere(querier, isTheProject);
  return view ?? null;
}

/** The projects the condition takes with their languages, the oldest first. */
async function projectsWhere(
  querier: Database | Transaction,
  condition: SQL | undefined,
): Promise<ProjectView[]> {
  const rows = await querier
    .select({
      project: {
        id: projects.id,
        name: projects.name,
        kind: projects.kind,
        sourceLanguage: projects.sourceLanguage,
        notesLanguage: projects.notesLanguage,
        currentSourceVersionId: projects.currentSourceVersionId,
        factsVersion: projects.factsVersion,
        createdAt: projects.createdAt,
      },
      language: projectLanguages.language,
    })
    .from(projects)
    .leftJoin(projectLanguages, eq(projectLanguages.projectId, projects.id))
    .where(condition)
    .orderBy(
      asc(projects.createdAt),
      asc(projects.id),
      asc(projectLanguages.addedAt),
      asc(projectLanguages.language),
    );
  const views = new Map<string, ProjectView>();
  for (const { project, language } of rows) {
    const view = views.get(project.id) ?? { ...project, targetLanguages: [] };
    views.set(project.id, view);
    // A project with no language has one row, with none in it.
    if (language !== null) {
      view.targetLanguages.push(language);
    }
  }
  return [...views.values()];
}
