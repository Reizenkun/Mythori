import type { LineView } from '@mythori/shared/types/project/projects-api.ts';
import type { LineRow } from '../types/lines.ts';

/** The line as a page shows it. */
export function lineViewOf(line: LineRow): LineView {
  const { id, position, kind, source, sourceRevision, translation } = line;
  return {
    id,
    position,
    kind,
    speaker: line.speakerDisplay ?? line.speaker,
    source,
    sourceRevision,
    isClosed: line.notTranslatedReason !== null,
    translation,
  };
}
