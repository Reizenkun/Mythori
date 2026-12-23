import { isDeepStrictEqual } from 'node:util';
import type { FactsBundle } from '@mythori/shared/types/project/facts-bundle.ts';
import { and, eq, sql } from 'drizzle-orm';
import type { Database, Transaction } from '../../database/index.ts';
import { facts, projectLanguages } from '../../database/index.ts';
import { createFactsIn, FACTS_LOCK_WAIT_LIMIT_MS, readFacts } from '../../facts/index.ts';
import { bundleDigest } from '../tools/bundle-digest.ts';
import { checkedFacts } from '../tools/bundle-issues.ts';
import { countsOfBundle, countsOfFacts } from '../tools/facts-counts.ts';
import { factsRows } from '../tools/facts-rows.ts';
import type { FactsImport, FactsRefusal, ImportTarget } from '../types/import.ts';
import { IMPORT_STATEMENT_LIMIT_MS } from './import-lines.ts';
import { lockImportedProject, readFactsDigest, writeFactsPart } from './parts.ts';

const NO_LINES = 'The workspace has no project whose lines were imported under the mark.';
const OTHER_LANGUAGE = 'The project is not translated into the language.';
const OTHER_FACTS = 'The project has facts already, and no import brought them.';

interface CheckedImport {
  workspaceId: string;
  bundle: FactsBundle;
  digest: string;
  linesDigest: string;
}

/**
 * Brings the characters, the terms and the forms of address of the bundle into the project whose
 * lines were imported under its mark, in one transaction, and writes down what they were imported
 * from. They are counted before the end, and facts that do not count as their bundle are an error
 * that leaves none. A project whose facts were imported already keeps them as they are, whatever
 * the bundle, and one with facts from elsewhere takes none.
 *
 * `base` names the lines the facts were read with. The project's own may be others by now: that
 * stands in the way of nothing.
 */
export async function importFacts(
  db: Database,
  target: ImportTarget,
  given: unknown,
  base: { linesDigest: string },
): Promise<FactsImport> {
  // All are copied before any wait: a caller that changes them meanwhile changes nothing here.
  const { workspaceId } = target;
  const { linesDigest } = base;
  const checked = checkedFacts(given);
  if (checked.kind === 'refused') {
    return { kind: 'refused', reason: 'bundle', issues: checked.issues };
  }
  const { bundle } = checked;
  const asked = { workspaceId, bundle, digest: bundleDigest(bundle), linesDigest };
  return await db.transaction((transaction) => writeFacts(transaction, asked));
}

async function writeFacts(
  transaction: Transaction,
  { workspaceId, bundle, digest, linesDigest }: CheckedImport,
): Promise<FactsImport> {
  const { mark, language, format } = bundle;
  // The commands refuse a bound parameter: their text is built from the constants alone.
  await transaction.execute(sql.raw(`set local statement_timeout = ${IMPORT_STATEMENT_LIMIT_MS}`));
  await transaction.execute(sql.raw(`set local lock_timeout = ${FACTS_LOCK_WAIT_LIMIT_MS}`));
  const projectId = await lockImportedProject(transaction, workspaceId, mark);
  if (projectId === null) {
    return refused('lines_not_imported', 'mark', NO_LINES);
  }
  // Read only now, under the project's lock: before it, an import on its way would not be seen.
  const imported = await readFactsDigest(transaction, projectId);
  if (imported !== null) {
    const kind = imported === digest ? 'already_imported' : 'already_differs';
    return { kind, projectId, counts: await countFacts(transaction, projectId, language) };
  }
  if (!(await hasLanguage(transaction, projectId, language))) {
    return refused('language_not_in_project', 'language', OTHER_LANGUAGE);
  }
  if ((await transaction.$count(facts, eq(facts.projectId, projectId))) > 0) {
    return refused('facts_exist', 'mark', OTHER_FACTS);
  }
  const rows = factsRows(workspaceId, bundle);
  const created = await createFactsIn(transaction, { projectId, language, ...rows });
  if (created.kind === 'refused') {
    return { kind: 'refused', reason: 'facts_refused', issues: created.issues };
  }
  const expected = countsOfBundle(bundle);
  const counts = await countFacts(transaction, projectId, language);
  if (!isDeepStrictEqual(counts, expected)) {
    throw new Error(
      `the facts were not imported: they have to count ${JSON.stringify(expected)}, and the project's count ${JSON.stringify(counts)}`,
    );
  }
  const part = { projectId, format, digest, baseDigest: linesDigest, counts };
  await writeFactsPart(transaction, part);
  return { kind: 'imported', projectId, counts };
}

/** Counted from the facts as whoever is shown them reads them. */
async function countFacts(transaction: Transaction, projectId: string, language: string) {
  return countsOfFacts(await readFacts(transaction, projectId, language));
}

async function hasLanguage(
  transaction: Transaction,
  projectId: string,
  language: string,
): Promise<boolean> {
  const found = await transaction
    .select({ language: projectLanguages.language })
    .from(projectLanguages)
    .where(and(eq(projectLanguages.projectId, projectId), eq(projectLanguages.language, language)));
  return found.length > 0;
}

function refused(reason: FactsRefusal, path: string, message: string): FactsImport {
  return { kind: 'refused', reason, issues: [{ path, message }] };
}
