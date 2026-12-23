import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import type { Database, Transaction } from '../../database/index.ts';
import { lines, lineTranslations, outputPlaces } from '../../database/index.ts';
import type { PlacedTranslation } from '../types/lines.ts';
import { placeLineBreak } from './place-rules.ts';

/**
 * Every translation the project's lines have now, in each language, with what its place needs to
 * judge it. A removed line, a line that is not translated for a reason of its own and a cleared
 * translation are left out. The line break of the place is a token beside those of the line.
 */
export async function readPlacedTranslations(
  querier: Database | Transaction,
  projectId: string,
): Promise<PlacedTranslation[]> {
  const rows = await querier
    .select({
      lineId: lines.id,
      language: lineTranslations.language,
      placeId: lines.outputPlaceId,
      kind: lines.kind,
      tokens: lines.tokens,
      lineBreak: placeLineBreak,
      text: lineTranslations.text,
    })
    .from(lines)
    .innerJoin(
      lineTranslations,
      and(eq(lineTranslations.projectId, projectId), eq(lineTranslations.lineId, lines.id)),
    )
    .leftJoin(outputPlaces, eq(outputPlaces.id, lines.outputPlaceId))
    .where(
      and(
        eq(lines.projectId, projectId),
        isNull(lines.removedInVersionId),
        isNull(lines.notTranslatedReason),
        isNotNull(lineTranslations.text),
      ),
    );
  return rows.flatMap(({ text, kind, tokens, lineBreak, ...line }) => {
    // The query leaves these out; their type does not know it.
    if (text === null) {
      return [];
    }
    const placeTokens = lineBreak === null ? tokens : [...tokens, lineBreak];
    return [{ ...line, placed: { text, kind, tokens: placeTokens } }];
  });
}
