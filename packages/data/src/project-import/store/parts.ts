import { and, eq } from 'drizzle-orm';
import type { Database, Transaction } from '../../database/index.ts';
import { projectImportParts, projects } from '../../database/index.ts';

const LINES_PART = 'lines';

/** What a project was imported from. */
type LinesPart = Pick<
  typeof projectImportParts.$inferInsert,
  'projectId' | 'format' | 'digest' | 'counts'
>;

/** Writes down what the project's lines were imported from. */
export async function writeLinesPart(transaction: Transaction, part: LinesPart): Promise<void> {
  await transaction.insert(projectImportParts).values({ ...part, part: LINES_PART });
}

/** The workspace's project of the mark, and the digest its lines were imported from; null for none. */
export async function readLinesPart(
  db: Database,
  workspaceId: string,
  mark: string,
): Promise<{ projectId: string; digest: string | null } | null> {
  const isLinesPart = and(
    eq(projectImportParts.projectId, projects.id),
    eq(projectImportParts.part, LINES_PART),
  );
  const [found] = await db
    .select({ projectId: projects.id, digest: projectImportParts.digest })
    .from(projects)
    .leftJoin(projectImportParts, isLinesPart)
    .where(and(eq(projects.workspaceId, workspaceId), eq(projects.importMark, mark)));
  return found ?? null;
}
