import { promptNames as namesSchema } from '@mythori/shared/schemas/project/prompt-names.ts';
import type { PromptName } from '@mythori/shared/types/project/prompt-names.ts';
import { and, asc, eq } from 'drizzle-orm';
import type { Database } from '../../database/index.ts';
import { projectLanguages, projects, promptNames } from '../../database/index.ts';
import type { NamesReplaced, NamesTarget } from '../types/prompt-names.ts';

/** PostgreSQL takes at most 65,535 values in one statement, and a name is nine of them. */
const NAMES_PER_STATEMENT = 1000;

/**
 * Puts the names in the place of all the project has in the language, in the order given. They
 * are checked by the shared schema before the database is asked.
 */
export async function replacePromptNames(
  db: Database,
  target: NamesTarget,
  names: unknown,
): Promise<NamesReplaced> {
  // Both are copied before any wait: a caller that changes them meanwhile changes nothing here.
  const { workspaceId, projectId, language } = target;
  const read = namesSchema.safeParse(names);
  if (!read.success) {
    const issues = read.error.issues.map(({ path, message }) => ({
      path: path.join('.'),
      message,
    }));
    return { kind: 'refused', reason: 'names_refused', issues };
  }
  const rows = read.data.map((name, position) => ({ projectId, language, position, ...name }));
  return await db.transaction(async (transaction) => {
    const [project] = await transaction
      .select({ language: projectLanguages.language })
      .from(projects)
      .leftJoin(
        projectLanguages,
        and(eq(projectLanguages.projectId, projects.id), eq(projectLanguages.language, language)),
      )
      .where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, projectId)));
    if (project === undefined) {
      return { kind: 'refused', reason: 'not_found' };
    }
    if (project.language === null) {
      return { kind: 'refused', reason: 'language_not_in_project' };
    }
    await transaction
      .delete(promptNames)
      .where(and(eq(promptNames.projectId, projectId), eq(promptNames.language, language)));
    for (let from = 0; from < rows.length; from += NAMES_PER_STATEMENT) {
      await transaction.insert(promptNames).values(rows.slice(from, from + NAMES_PER_STATEMENT));
    }
    return { kind: 'replaced', count: rows.length };
  });
}

/** The project's names in the language, in the order a prompt lists them. */
export async function readPromptNames(
  db: Database,
  projectId: string,
  language: string,
): Promise<PromptName[]> {
  return await db
    .select({
      kind: promptNames.kind,
      source: promptNames.source,
      aliases: promptNames.aliases,
      target: promptNames.target,
      note: promptNames.note,
      mentionNote: promptNames.mentionNote,
    })
    .from(promptNames)
    .where(and(eq(promptNames.projectId, projectId), eq(promptNames.language, language)))
    .orderBy(asc(promptNames.position));
}
