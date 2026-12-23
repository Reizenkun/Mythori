import { randomUUIDv7 } from 'node:crypto';
import { and, eq, ne, sql } from 'drizzle-orm';
import type { Transaction } from '../../../database/index.ts';
import { decisionLines, decisions } from '../../../database/index.ts';
import { decisionKey, standing, standingKey } from '../../tools/standing.ts';
import type { DecisionKey, Found, Standing } from '../../types/decisions.ts';
import { insertRows } from '../create.ts';
import { readCheckFactsIn } from './check-facts.ts';

// The caller of each function here holds the project's lock, as every write of its facts and of its
// decisions does: nothing changes between what a function reads and what it writes.

/**
 * Opens a decision, with its lines, for each question found that has none, and gives one that is
 * open the lines found now in place of its own. A question a human answered by keeping the facts as
 * they are is not asked again, and its decision stays as it is. Gives how many were opened.
 */
export async function openDecisionsIn(
  transaction: Transaction,
  projectId: string,
  found: readonly Found[],
): Promise<number> {
  // Copied before any wait: a caller that changes its list meanwhile changes nothing here.
  const asked = structuredClone(found);
  const present = await transaction
    .select({
      id: decisions.id,
      question: decisions.question,
      subjectId: decisions.subjectId,
      language: decisions.language,
      state: decisions.state,
    })
    .from(decisions)
    .where(and(eq(decisions.projectId, projectId), ne(decisions.state, 'settled')));
  const presentByKey = new Map(present.map((decision) => [decisionKey(decision), decision]));
  const opened: (typeof decisions.$inferInsert)[] = [];
  const lines: (typeof decisionLines.$inferInsert)[] = [];
  const openIds: string[] = [];
  for (const { question, subject, language, lineIds } of asked) {
    const decision = presentByKey.get(standingKey({ question, subject, language }));
    if (decision?.state === 'kept') {
      continue;
    }
    const decisionId = decision?.id ?? randomUUIDv7();
    if (decision === undefined) {
      opened.push({ id: decisionId, projectId, question, ...subject, language });
    } else {
      openIds.push(decisionId);
    }
    for (const lineId of lineIds) {
      lines.push({ projectId, decisionId, lineId });
    }
  }
  await insertRows(transaction, decisions, opened);
  await transaction
    .delete(decisionLines)
    .where(sql`${decisionLines.decisionId} = any(${sql.param(openIds)}::uuid[])`);
  await insertRows(transaction, decisionLines, lines);
  return opened.length;
}

/**
 * Settles every open decision whose question the facts no longer leave open, under the version
 * given: that of the change the caller has just made. It opens none, though the facts may leave a
 * new question open. Gives how many were settled.
 *
 * It goes by the facts as they are now, not by what the change was. `createFactsIn` settles
 * nothing: only an import makes facts, in a project that has no decision yet. Code that makes a
 * fact beside open decisions has to settle them itself: else the next change of any fact settles
 * the ones it answered, under a version that did not answer them.
 */
export async function settleDecisionsIn(
  transaction: Transaction,
  projectId: string,
  version: number,
): Promise<number> {
  const open = await readOpen(transaction, projectId);
  if (open.length === 0) {
    return 0;
  }
  const facts = await readCheckFactsIn(transaction, projectId);
  return await settle(transaction, open, standing(facts), version);
}

/**
 * Settles every open decision whose question a check did not find, under no version: no change of
 * a fact answered it. Gives how many were settled.
 */
export async function settleNotFoundIn(
  transaction: Transaction,
  projectId: string,
  found: readonly Found[],
): Promise<number> {
  // Copied before any wait: a caller that changes its list meanwhile changes nothing here.
  const asked = structuredClone(found);
  return await settle(transaction, await readOpen(transaction, projectId), asked, null);
}

type OpenDecision = DecisionKey & { id: string };

async function readOpen(transaction: Transaction, projectId: string): Promise<OpenDecision[]> {
  return await transaction
    .select({
      id: decisions.id,
      question: decisions.question,
      subjectId: decisions.subjectId,
      language: decisions.language,
    })
    .from(decisions)
    .where(and(eq(decisions.projectId, projectId), eq(decisions.state, 'open')));
}

/** Settles those of the open decisions whose questions stand no more. */
async function settle(
  transaction: Transaction,
  open: readonly OpenDecision[],
  stillStanding: readonly Standing[],
  version: number | null,
): Promise<number> {
  const standingKeys = new Set(stillStanding.map(standingKey));
  const answered = open.filter((decision) => !standingKeys.has(decisionKey(decision)));
  const ids = answered.map(({ id }) => id);
  const settled = await transaction
    .update(decisions)
    .set({ state: 'settled', closedAt: sql`now()`, settledVersion: version })
    .where(sql`${decisions.id} = any(${sql.param(ids)}::uuid[])`)
    .returning({ id: decisions.id });
  return settled.length;
}
