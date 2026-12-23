import { and, count, eq, isNotNull, sql } from 'drizzle-orm';
import type { Database, Transaction } from '../../database/index.ts';
import {
  lines,
  lineTranslations,
  lineTranslationVersions,
  outputPlaces,
  projectLanguages,
  sceneEdges,
  scenes,
  speakers,
} from '../../database/index.ts';
import type { LanguageCounts, ProjectCounts } from '../types/lines.ts';

/** Counts the project's rows, a removed line among them. */
export async function countProject(
  querier: Database | Transaction,
  projectId: string,
): Promise<ProjectCounts> {
  const isClosed = isNotNull(lines.notTranslatedReason);
  return {
    lines: await querier.$count(lines, eq(lines.projectId, projectId)),
    closedLines: await querier.$count(lines, and(eq(lines.projectId, projectId), isClosed)),
    scenes: await querier.$count(scenes, eq(scenes.projectId, projectId)),
    edges: await querier.$count(sceneEdges, eq(sceneEdges.projectId, projectId)),
    speakers: await querier.$count(speakers, eq(speakers.projectId, projectId)),
    places: await querier.$count(outputPlaces, eq(outputPlaces.projectId, projectId)),
    byLanguage: await countLanguages(querier, projectId),
  };
}

async function countLanguages(
  querier: Database | Transaction,
  projectId: string,
): Promise<Record<string, LanguageCounts>> {
  const languages = await querier
    .select({ language: projectLanguages.language })
    .from(projectLanguages)
    .where(eq(projectLanguages.projectId, projectId));
  const translated = await querier
    .select({
      language: lineTranslations.language,
      translations: count(lineTranslations.text),
      human: changedLast('human'),
      onHumanWord: changedLast('on_human_word'),
    })
    .from(lineTranslations)
    .where(eq(lineTranslations.projectId, projectId))
    .groupBy(lineTranslations.language);
  const versioned = await querier
    .select({ language: lineTranslationVersions.language, versions: count() })
    .from(lineTranslationVersions)
    .where(eq(lineTranslationVersions.projectId, projectId))
    .groupBy(lineTranslationVersions.language);
  const counts: Record<string, LanguageCounts> = {};
  for (const { language } of languages) {
    const lineCounts = translated.find((row) => row.language === language);
    const versionCounts = versioned.find((row) => row.language === language);
    counts[language] = {
      translations: lineCounts?.translations ?? 0,
      versions: versionCounts?.versions ?? 0,
      human: lineCounts?.human ?? 0,
      onHumanWord: lineCounts?.onHumanWord ?? 0,
    };
  }
  return counts;
}

function changedLast(changedBy: 'human' | 'on_human_word') {
  return sql<number>`count(*) filter (where ${lineTranslations.lastChangedBy} = ${changedBy})`.mapWith(
    Number,
  );
}
