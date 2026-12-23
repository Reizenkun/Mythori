import { languageTag } from '@mythori/shared/schemas/project/languages.ts';
import type { ProjectKind } from '@mythori/shared/types/projects.ts';
import { and, eq, sql } from 'drizzle-orm';
import type { Database } from '../../database/index.ts';
import { projectLanguages, projects } from '../../database/index.ts';
import type { LanguageAdded, NewLanguage } from '../types/projects.ts';

/**
 * How long a new language waits for the project's row another transaction holds, before it gives
 * up with PostgreSQL's error 55P03. Without a limit, a transaction that holds the row and never
 * ends would hold the request for ever, with nothing on the screen.
 */
export const LANGUAGE_LOCK_WAIT_LIMIT_MS = 5000;

/** Whether a project of the kind is translated into one language only, as an unpacked game is. */
export function takesOneLanguage(kind: ProjectKind): boolean {
  return kind === 'game_extraction';
}

/**
 * The tag in its canonical form: two spellings of one language are one language only there. A text
 * that is no tag is the caller's mistake, told by a TypeError that names the field.
 */
export function canonicalLanguage(field: string, tag: string): string {
  const read = languageTag.safeParse(tag);
  if (!read.success) {
    throw new TypeError(`${field} is not a language tag the program keeps`, { cause: read.error });
  }
  return read.data;
}

/**
 * Adds a language to the workspace's project, its translation not started. A language that is no
 * tag is refused with a TypeError before the database is asked.
 */
export async function addLanguage(db: Database, add: NewLanguage): Promise<LanguageAdded> {
  // Copied before any wait: a caller that changes what it gave meanwhile changes nothing here.
  const { workspaceId, projectId, addedBy } = add;
  const language = canonicalLanguage('the language to add', add.language);
  return await db.transaction(async (transaction) => {
    // The command refuses a bound parameter: its text is built from the constant alone.
    await transaction.execute(sql.raw(`set local lock_timeout = ${LANGUAGE_LOCK_WAIT_LIMIT_MS}`));
    // Held to the end, and the languages are read only after it: of two adds at once the second
    // waits here, and then sees what the first wrote. The lock leaves the key alone: rows that
    // name the project are still written meanwhile.
    const [project] = await transaction
      .select({ kind: projects.kind, sourceLanguage: projects.sourceLanguage })
      .from(projects)
      .where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, projectId)))
      .for('no key update');
    if (project === undefined) {
      return { kind: 'refused', reason: 'not_found' };
    }
    const present = await transaction
      .select({ language: projectLanguages.language })
      .from(projectLanguages)
      .where(eq(projectLanguages.projectId, projectId));
    if (present.some((row) => row.language === language)) {
      return { kind: 'refused', reason: 'already_there' };
    }
    if (language === project.sourceLanguage) {
      return { kind: 'refused', reason: 'is_source' };
    }
    if (takesOneLanguage(project.kind) && present.length > 0) {
      return { kind: 'refused', reason: 'game_has_one_language' };
    }
    await transaction.insert(projectLanguages).values({ projectId, language, addedBy });
    // No check of the facts has asked what they lack in this language.
    await transaction
      .update(projects)
      .set({ factsCheckedVersion: null, factsCheckedAt: null })
      .where(eq(projects.id, projectId));
    return { kind: 'added' };
  });
}
