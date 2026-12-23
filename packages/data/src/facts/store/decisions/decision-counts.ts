import { and, asc, count, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Transaction } from '../../../database/index.ts';
import {
  decisionLines,
  decisions,
  lineTranslations,
  projectLanguages,
} from '../../../database/index.ts';
import type { LanguageLines } from '../../types/decisions.ts';

/**
 * How far the lines of each decision are translated, by the decision's id: into every language of
 * the project, in its order, for a question about the original; else into the decision's own.
 */
export async function countTranslated(
  transaction: Transaction,
  decisionIds: readonly string[],
): Promise<Map<string, LanguageLines[]>> {
  const { language } = projectLanguages;
  const rows = await transaction
    .select({
      decisionId: decisions.id,
      language,
      translated: count(lineTranslations.text),
      byHuman: sql`count(*) filter (where ${lineTranslations.lastChangedBy} <> 'model')`.mapWith(
        Number,
      ),
    })
    .from(decisions)
    .innerJoin(
      projectLanguages,
      and(
        eq(projectLanguages.projectId, decisions.projectId),
        or(isNull(decisions.language), eq(language, decisions.language)),
      ),
    )
    .leftJoin(decisionLines, eq(decisionLines.decisionId, decisions.id))
    .leftJoin(
      lineTranslations,
      and(
        eq(lineTranslations.lineId, decisionLines.lineId),
        eq(lineTranslations.language, language),
      ),
    )
    .where(inArray(decisions.id, [...decisionIds]))
    .groupBy(decisions.id, language, projectLanguages.addedAt)
    .orderBy(asc(projectLanguages.addedAt), asc(language));
  const byDecision = Map.groupBy(rows, ({ decisionId }) => decisionId);
  return new Map(
    [...byDecision].map(([id, ofDecision]) => [
      id,
      ofDecision.map(({ decisionId: _, ...counts }) => counts),
    ]),
  );
}
