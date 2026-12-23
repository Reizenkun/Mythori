import type { Database } from '@mythori/data/database/index.ts';
import type { ImportTarget } from '@mythori/data/project-import/index.ts';
import { importLines } from '@mythori/data/project-import/index.ts';
import { readPromptNames, replacePromptNames } from '@mythori/data/prompt-names/index.ts';
import type { EarlierRead } from '@mythori/machine/src/earlier-projects/index.ts';
import { isDifferent, numberRows } from '../tools/numbers.ts';
import type { NumberRow, ProjectWritten } from '../types/import.ts';

/** Takes the numbers out of a transaction that is rolled back; it never leaves this file. */
class NotTheSameNumbers extends Error {
  readonly rows: NumberRow[];

  constructor(rows: NumberRow[]) {
    super('the numbers of the project are not those of the file');
    this.rows = rows;
  }
}

/**
 * Writes the lines of a project and its names in one transaction, and counts them before its end:
 * a new project that does not show the numbers of the file leaves nothing. One that was imported
 * before from the same contents gets its names anew.
 */
export async function writeProject(
  db: Database,
  target: ImportTarget,
  read: Extract<EarlierRead, { kind: 'read' }>,
): Promise<ProjectWritten> {
  const { bundle, names: namesInFile } = read;
  const { workspaceId, userId } = target;
  const language = bundle.project.targetLanguage;
  try {
    return await db.transaction(async (transaction) => {
      const lines = await importLines(transaction, { workspaceId, userId }, bundle);
      if (lines.kind === 'refused') {
        return lines;
      }
      const { kind, projectId, counts } = lines;
      if (kind !== 'already_differs') {
        const namesTarget = { workspaceId, projectId, language };
        const replaced = await replacePromptNames(transaction, namesTarget, namesInFile);
        if (replaced.kind === 'refused') {
          throw new Error(`the names of the project were refused: ${replaced.reason}`);
        }
      }
      const names = await readPromptNames(transaction, projectId, language);
      const rows = numberRows(read, { counts, language, names });
      if (kind === 'imported' && rows.some(isDifferent)) {
        throw new NotTheSameNumbers(rows);
      }
      return { kind, rows };
    });
  } catch (error) {
    if (error instanceof NotTheSameNumbers) {
      return { kind: 'not_kept', rows: error.rows };
    }
    throw error;
  }
}
