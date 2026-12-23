import { isDeepStrictEqual } from 'node:util';
import type { LinesBundle } from '@mythori/shared/types/project-bundle.ts';
import { sql } from 'drizzle-orm';
import type { Database, Transaction } from '../../database/index.ts';
import {
  lines,
  lineTranslations,
  lineTranslationVersions,
  outputPlaces,
  sceneEdges,
  scenes,
  speakers,
} from '../../database/index.ts';
import { countProject, writeFirstLines, writeHistory } from '../../lines/index.ts';
import type { ProjectView } from '../../projects/index.ts';
import { createProjectIn } from '../../projects/index.ts';
import { bundleCounts } from '../tools/bundle-counts.ts';
import { bundleDigest } from '../tools/bundle-digest.ts';
import { checkedBundle } from '../tools/bundle-issues.ts';
import { bundleRows } from '../tools/bundle-rows.ts';
import type { ImportTarget, LinesImport } from '../types/import.ts';
import { readLinesPart, writeLinesPart } from './parts.ts';

/** How long one statement of an import may take before PostgreSQL ends it, and the import with it. */
export const IMPORT_STATEMENT_LIMIT_MS = 120_000;

/** PostgreSQL's SQLSTATE of a row whose key another row already holds. */
const UNIQUE_VIOLATION = '23505';

interface CheckedImport {
  target: ImportTarget;
  bundle: LinesBundle;
  digest: string;
}

/**
 * Makes a project of the bundle in one transaction: its lines, the history of their translation
 * and what they were imported from. The project's rows are counted before the end, and one that
 * does not count as its bundle is an error that leaves nothing. A bundle whose project the
 * workspace has already changes nothing. The project can be read at once: PostgreSQL's statistics
 * of its tables are gathered with it.
 */
export async function importLines(
  db: Database,
  target: ImportTarget,
  given: unknown,
): Promise<LinesImport> {
  // Both are copied before any wait: a caller that changes them meanwhile changes nothing here.
  const { workspaceId, userId } = target;
  const checked = checkedBundle(given);
  if (checked.kind === 'refused') {
    return checked;
  }
  const { bundle } = checked;
  const asked = { target: { workspaceId, userId }, bundle, digest: bundleDigest(bundle) };
  const present = await presentImport(db, asked);
  if (present !== null) {
    return present;
  }
  try {
    return await db.transaction((transaction) => writeProject(transaction, asked));
  } catch (error) {
    // Another import of the same project ended first. Its row is seen only now that this one's
    // transaction is over.
    const winner = isUniqueViolation(error) ? await presentImport(db, asked) : null;
    if (winner === null) {
      throw error;
    }
    return winner;
  }
}

/** The project of the bundle's mark as it stands; null when the workspace has none. */
async function presentImport(
  db: Database,
  { target, bundle, digest }: CheckedImport,
): Promise<LinesImport | null> {
  const part = await readLinesPart(db, target.workspaceId, bundle.mark);
  if (part === null) {
    return null;
  }
  const { projectId } = part;
  const kind = part.digest === digest ? 'already_imported' : 'already_differs';
  return { kind, projectId, counts: await countProject(db, projectId), digest };
}

async function writeProject(
  transaction: Transaction,
  { target, bundle, digest }: CheckedImport,
): Promise<LinesImport> {
  const { project, mark, format } = bundle;
  const { projectId, load, versions } = bundleRows(target.workspaceId, bundle);
  // The command refuses a bound parameter: its text is built from the constant alone.
  await transaction.execute(sql.raw(`set local statement_timeout = ${IMPORT_STATEMENT_LIMIT_MS}`));
  const made = await createProjectIn(
    transaction,
    {
      workspaceId: target.workspaceId,
      createdBy: target.userId,
      name: project.name,
      kind: project.kind,
      sourceLanguage: project.sourceLanguage,
      notesLanguage: project.notesLanguage,
      targetLanguages: [project.targetLanguage],
    },
    { id: projectId, importMark: mark },
  );
  if (made.kind === 'refused') {
    const message = `The project cannot be made: ${made.reason}.`;
    return { kind: 'refused', issues: [{ path: 'project', message }] };
  }
  const versionId = versionOf(made.project);
  const written = await writeFirstLines(transaction, { ...load, projectId, versionId });
  if (written.kind === 'refused') {
    throw new Error(`the lines of the new project were refused: ${written.reason}`);
  }
  await writeHistory(transaction, {
    projectId,
    language: project.targetLanguage,
    humanAuthorId: target.userId,
    versions,
  });
  const expected = bundleCounts(bundle);
  const counts = await countProject(transaction, projectId);
  if (!isDeepStrictEqual(counts, expected)) {
    throw new Error(
      `the project was not imported: it has to count ${JSON.stringify(expected)}, and its rows count ${JSON.stringify(counts)}`,
    );
  }
  await writeLinesPart(transaction, { projectId, format, digest, counts });
  await gatherStatistics(transaction);
  return { kind: 'imported', projectId, counts, digest };
}

/**
 * Tells PostgreSQL what the tables of the lines hold now. It would find out by itself about a
 * minute later, and until then plan the reads of the project as if it had no rows: the list of
 * scenes of 39,000 lines took 64 s without this and 45 ms with it.
 */
async function gatherStatistics(transaction: Transaction): Promise<void> {
  await transaction.execute(
    sql`analyze ${outputPlaces}, ${scenes}, ${speakers}, ${lines}, ${sceneEdges}, ${lineTranslations}, ${lineTranslationVersions}`,
  );
}

function versionOf({ currentSourceVersionId }: ProjectView): string {
  if (currentSourceVersionId === null) {
    throw new Error('the new project has no version of its source');
  }
  return currentSourceVersionId;
}

/** drizzle wraps the driver's error: the database's code is on the cause. */
function isUniqueViolation(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof Error && 'code' in cause && cause.code === UNIQUE_VIOLATION;
}
