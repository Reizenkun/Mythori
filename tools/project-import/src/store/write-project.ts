import type { Database } from '@mythori/data/database/index.ts';
import { reasonOf } from '@mythori/data/errors/index.ts';
import type { ImportTarget } from '@mythori/data/project-import/index.ts';
import { bundleDigest, importFacts, importLines } from '@mythori/data/project-import/index.ts';
import { replacePromptNames } from '@mythori/data/prompt-names/index.ts';
import type { EarlierRead } from '@mythori/machine/src/earlier-projects/index.ts';
import { factRows, isDifferent, lineRows } from '../tools/numbers.ts';
import type { FactsWritten, NumberRow, ProjectWritten } from '../types/import.ts';

type Read = Extract<EarlierRead, { kind: 'read' }>;

type LinesWritten =
  | {
      kind: 'imported' | 'already_imported' | 'already_differs';
      projectId: string;
      rows: NumberRow[];
      digest: string;
    }
  | Extract<ProjectWritten, { kind: 'not_kept' | 'refused' }>;

/** Takes the numbers out of a transaction that is rolled back; it never leaves this file. */
class NotTheSameNumbers extends Error {
  readonly rows: NumberRow[];

  constructor(rows: NumberRow[]) {
    super('the numbers of the project are not those of the file');
    this.rows = rows;
  }
}

/**
 * Writes a project in two transactions, one after the other: its lines with the names a prompt
 * lists, and then its facts, when the lines stand. Each is counted before its end, and a part just
 * imported that does not show the numbers of the file leaves nothing of itself. A part that was
 * imported before stays as it is, but for the names: they are taken from the file anew when its
 * lines are those the project was imported from.
 *
 * An error of the first is thrown. One of the second is an answer: by then the lines stand.
 */
export async function writeProject(
  db: Database,
  target: ImportTarget,
  read: Read,
): Promise<ProjectWritten> {
  const lines = await writeLines(db, target, read);
  if (lines.kind === 'refused' || lines.kind === 'not_kept') {
    return lines;
  }
  const { kind, projectId, digest } = lines;
  const { facts, rows } = await writeFacts(db, target, read, digest);
  return {
    kind,
    projectId,
    rows: [...lines.rows, ...rows],
    digests: { lines: digest, facts: bundleDigest(read.facts) },
    facts,
  };
}

async function writeLines(
  db: Database,
  { workspaceId, userId }: ImportTarget,
  read: Read,
): Promise<LinesWritten> {
  const { bundle, names } = read;
  const language = bundle.project.targetLanguage;
  try {
    return await db.transaction(async (transaction) => {
      const lines = await importLines(transaction, { workspaceId, userId }, bundle);
      if (lines.kind === 'refused') {
        return lines;
      }
      const { kind, projectId, counts, digest } = lines;
      if (kind !== 'already_differs') {
        const namesTarget = { workspaceId, projectId, language };
        const replaced = await replacePromptNames(transaction, namesTarget, names);
        if (replaced.kind === 'refused') {
          throw new Error(`the names of the project were refused: ${replaced.reason}`);
        }
      }
      const rows = lineRows(read, { counts, language });
      if (kind === 'imported' && rows.some(isDifferent)) {
        throw new NotTheSameNumbers(rows);
      }
      return { kind, projectId, rows, digest };
    });
  } catch (error) {
    if (error instanceof NotTheSameNumbers) {
      return { kind: 'not_kept', rows: error.rows };
    }
    throw error;
  }
}

async function writeFacts(
  db: Database,
  { workspaceId, userId }: ImportTarget,
  read: Read,
  linesDigest: string,
): Promise<{ facts: FactsWritten; rows: NumberRow[] }> {
  try {
    return await db.transaction(async (transaction) => {
      const target = { workspaceId, userId };
      const facts = await importFacts(transaction, target, read.facts, { linesDigest });
      if (facts.kind === 'refused') {
        return { facts: { kind: 'refused', issues: facts.issues }, rows: [] };
      }
      const { kind, counts } = facts;
      const rows = factRows(read, counts);
      if (kind === 'imported' && rows.some(isDifferent)) {
        throw new NotTheSameNumbers(rows);
      }
      return { facts: { kind }, rows };
    });
  } catch (error) {
    if (error instanceof NotTheSameNumbers) {
      return { facts: { kind: 'not_kept' }, rows: error.rows };
    }
    return { facts: { kind: 'failed', reason: reasonOf(error) }, rows: [] };
  }
}
