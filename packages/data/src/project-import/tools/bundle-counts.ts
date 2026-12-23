import type { LinesBundle } from '@mythori/shared/types/project-bundle.ts';
import type { ProjectCounts } from '../../lines/index.ts';

/** What a project made of the bundle has to count. */
export function bundleCounts(bundle: LinesBundle): ProjectCounts {
  const { project, places, scenes, edges, lines, versions } = bundle;
  const named = lines.map((line) => line.speaker).filter((speaker) => speaker !== null);
  // The last one of each line stays in the map.
  const lastChanges = new Map(versions.map(({ lineKey, changedBy }) => [lineKey, changedBy]));
  const lastChangedBy = [...lastChanges.values()];
  return {
    lines: lines.length,
    closedLines: lines.filter((line) => line.notTranslatedReason !== null).length,
    scenes: scenes.length,
    edges: edges.length,
    speakers: new Set(named).size,
    places: places.length,
    byLanguage: {
      [project.targetLanguage]: {
        translations: lines.filter((line) => line.translation !== null).length,
        versions: versions.length,
        human: lastChangedBy.filter((changedBy) => changedBy === 'human').length,
        onHumanWord: lastChangedBy.filter((changedBy) => changedBy === 'on_human_word').length,
      },
    },
  };
}
