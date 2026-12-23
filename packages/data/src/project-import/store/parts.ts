import { and, eq } from 'drizzle-orm';
import type { Database, Transaction } from '../../database/index.ts';
import { projectImportParts, projects } from '../../database/index.ts';

const LINES_PART = 'lines';
const FACTS_PART = 'facts';

type PartRow = typeof projectImportParts.$inferInsert;

/** What a project's lines were imported from. */
type LinesPart = Pick<PartRow, 'projectId' | 'format' | 'digest' | 'counts'>;

/** What a project's facts were imported from, and the digest of the lines they were read with. */
type FactsPart = LinesPart & { baseDigest: string };

/** Writes down what the project's lines were imported from. */
export async function writeLinesPart(transaction: Transaction, part: LinesPart): Promise<void> {
  await transaction.insert(projectImportParts).values({ ...part, part: LINES_PART });
}

/** Writes down what the project's facts were imported from. */
export async function writeFactsPart(transaction: Transaction, part: FactsPart): Promise<void> {
  await transaction.insert(projectImportParts).values({ ...part, part: FACTS_PART });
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

/**
 * The workspace's project of the mark, its row locked until the transaction ends: two imports of
 * its facts take turns. Null when there is none, or when its lines were not imported.
 */
export async function lockImportedProject(
  transaction: Transaction,
  workspaceId: string,
  mark: string,
): Promise<string | null> {
  const [project] = await transaction
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.workspaceId, workspaceId), eq(projects.importMark, mark)))
    .for('no key update');
  if (project === undefined) {
    return null;
  }
  const lines = await digestOf(transaction, project.id, LINES_PART);
  return lines === null ? null : project.id;
}

/** The digest the project's facts were imported from; null when they were not. */
export function readFactsDigest(
  transaction: Transaction,
  projectId: string,
): Promise<string | null> {
  return digestOf(transaction, projectId, FACTS_PART);
}

async function digestOf(
  transaction: Transaction,
  projectId: string,
  part: PartRow['part'],
): Promise<string | null> {
  const [found] = await transaction
    .select({ digest: projectImportParts.digest })
    .from(projectImportParts)
    .where(and(eq(projectImportParts.projectId, projectId), eq(projectImportParts.part, part)));
  return found?.digest ?? null;
}
