import { isDeepStrictEqual } from 'node:util';
import { and, eq, sql } from 'drizzle-orm';
import type { Database, Transaction } from '../../../database/index.ts';
import { decisions, projects } from '../../../database/index.ts';
import { isLockTimeout } from '../../../line-write/index.ts';
import { foundIn } from '../../tools/check.ts';
import { standing } from '../../tools/standing.ts';
import type { CheckRead, FactsChecked, Found } from '../../types/decisions.ts';
import { FACTS_LOCK_WAIT_LIMIT_MS, lockProject } from '../create.ts';
import { readTouchLines } from '../touched-lines.ts';
import { readCheckFactsIn, readLanguagesIn } from './check-facts.ts';
import { openDecisionsIn, settleNotFoundIn } from './decisions.ts';

/**
 * How long one statement of a check may run before PostgreSQL ends it: a person waits for the
 * answer, and without a limit one that hangs would hold him, and the project's row, for ever.
 */
export const FACTS_CHECK_STATEMENT_LIMIT_MS = 60_000;

/**
 * Looks what the project's facts lack for its lines, and keeps each question as an open decision.
 * One that is open already keeps its decision, one the facts or the lines no longer ask is settled,
 * and one a human kept as it is stays. A lock not had in time is an answer, `project_busy`; every
 * other error passes as it came.
 */
export async function checkFacts(
  db: Database,
  projectId: string,
): Promise<FactsChecked | { kind: 'refused'; reason: 'project_busy' }> {
  const read = await readForCheck(db, projectId);
  if (read === null) {
    return { kind: 'refused', reason: 'project_not_found' };
  }
  const { version, facts, lines } = read;
  if (version === 0) {
    return { kind: 'refused', reason: 'no_facts' };
  }
  const found = await foundIn(standing(facts), facts, lines);
  const checked = { version, languages: facts.languages };
  try {
    return await db.transaction((transaction) =>
      reconcileIn(transaction, projectId, checked, found),
    );
  } catch (error) {
    if (isLockTimeout(error)) {
      return { kind: 'refused', reason: 'project_busy' };
    }
    throw error;
  }
}

/** What a check goes by, read in one snapshot; null when there is no such project. */
export function readForCheck(db: Database, projectId: string): Promise<CheckRead | null> {
  return db.transaction(
    async (transaction) => {
      await limitStatements(transaction);
      const version = await readVersion(transaction, projectId);
      if (version === null) {
        return null;
      }
      return {
        version,
        facts: await readCheckFactsIn(transaction, projectId),
        lines: await readTouchLines(transaction, projectId),
      };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

/**
 * Makes the project's open decisions those of the questions found, and marks its facts as checked.
 * Refused when the facts are of another version than the one checked, or the project has other
 * languages: the questions found are of facts that are no more.
 */
export async function reconcileIn(
  transaction: Transaction,
  projectId: string,
  checked: { version: number; languages: readonly string[] },
  found: readonly Found[],
): Promise<FactsChecked> {
  // Copied before any wait: a caller that changes what it gave meanwhile changes nothing here.
  const { version, languages } = structuredClone(checked);
  const asked = structuredClone(found);
  await limitStatements(transaction);
  await transaction.execute(sql.raw(`set local lock_timeout = ${FACTS_LOCK_WAIT_LIMIT_MS}`));
  if (!(await lockProject(transaction, { projectId }))) {
    return { kind: 'refused', reason: 'project_not_found' };
  }
  // Read only now, under the project's lock, which a change of a fact and a new language both take.
  const isAsChecked =
    (await readVersion(transaction, projectId)) === version &&
    isDeepStrictEqual(await readLanguagesIn(transaction, projectId), languages);
  if (!isAsChecked) {
    return { kind: 'refused', reason: 'facts_changed' };
  }
  const settled = await settleNotFoundIn(transaction, projectId, asked);
  const opened = await openDecisionsIn(transaction, projectId, asked);
  await transaction
    .update(projects)
    .set({ factsCheckedVersion: version, factsCheckedAt: sql`now()` })
    .where(eq(projects.id, projectId));
  const isOpen = and(eq(decisions.projectId, projectId), eq(decisions.state, 'open'));
  return { kind: 'checked', opened, settled, open: await transaction.$count(decisions, isOpen) };
}

// The command refuses a bound parameter: its text is built from the constant alone.
async function limitStatements(transaction: Transaction): Promise<void> {
  await transaction.execute(
    sql.raw(`set local statement_timeout = ${FACTS_CHECK_STATEMENT_LIMIT_MS}`),
  );
}

/** The version of the project's facts; null when there is no such project. */
async function readVersion(transaction: Transaction, projectId: string): Promise<number | null> {
  const [project] = await transaction
    .select({ version: projects.factsVersion })
    .from(projects)
    .where(eq(projects.id, projectId));
  return project?.version ?? null;
}
