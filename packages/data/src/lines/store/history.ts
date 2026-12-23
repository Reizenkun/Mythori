import { and, eq, isNull } from 'drizzle-orm';
import type { Transaction } from '../../database/index.ts';
import {
  lineTranslations,
  lineTranslationVersions,
  projectLanguages,
} from '../../database/index.ts';
import type { LineHistory } from '../types/lines.ts';
import { insertRows } from './insert-rows.ts';

/**
 * Writes the history of a language that has no translation yet, and gives the number of its
 * versions. The versions of a line are numbered from 1 in the order given, and its translation is
 * its last one: a cleared one too, whose row says who cleared it, so that the line is not taken for
 * one nobody has translated. The language counts as started from the moment of its first version. A
 * language that has a translation is refused with an error, before anything is written.
 */
export async function writeHistory(
  transaction: Transaction,
  history: LineHistory,
): Promise<number> {
  // Made whole before any wait: a caller that changes its history meanwhile changes nothing here.
  const { versions, translations } = rowsOf(history);
  const { projectId, language } = history;
  const [present] = await transaction
    .select({ lineId: lineTranslations.lineId })
    .from(lineTranslations)
    .where(and(eq(lineTranslations.projectId, projectId), eq(lineTranslations.language, language)))
    .limit(1);
  if (present !== undefined) {
    throw new Error(`the project has translations into ${language}: a history is written once`);
  }
  // Plain inserts: a row another writer made since the look above fails the whole history, and is
  // never replaced by it.
  await insertRows(transaction, lineTranslationVersions, versions);
  await insertRows(transaction, lineTranslations, translations);
  const [first] = versions;
  if (first !== undefined) {
    await transaction
      .update(projectLanguages)
      .set({ startedAt: first.createdAt })
      .where(
        and(
          eq(projectLanguages.projectId, projectId),
          eq(projectLanguages.language, language),
          isNull(projectLanguages.startedAt),
        ),
      );
  }
  return versions.length;
}

function rowsOf({ projectId, language, humanAuthorId, versions: given }: LineHistory) {
  const seqs = new Map<string, number>();
  const versions = given.map((version) => {
    const seq = (seqs.get(version.lineId) ?? 0) + 1;
    seqs.set(version.lineId, seq);
    const authorId = version.changedBy === 'model' ? null : humanAuthorId;
    return { ...version, projectId, language, seq, authorId };
  });
  const newest = versions.filter(({ lineId, seq }) => seq === seqs.get(lineId));
  const translations = newest.map((version) => ({
    projectId,
    lineId: version.lineId,
    language,
    text: version.text,
    currentSeq: version.seq,
    lastChangedBy: version.changedBy,
    sourceRevision: version.sourceRevision,
    updatedAt: version.createdAt,
  }));
  return { versions, translations };
}
