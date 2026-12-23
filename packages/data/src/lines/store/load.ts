import { randomUUIDv7 } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { Transaction } from '../../database/index.ts';
import {
  lines,
  outputPlaces,
  projects,
  sceneEdges,
  scenes,
  speakers,
} from '../../database/index.ts';
import type { FirstLines, LinesWritten, NewLine } from '../types/lines.ts';
import { insertRows } from './insert-rows.ts';

/**
 * Writes the lines a project begins with: its places, scenes, speakers and lines, the steps
 * between its scenes and the scene it begins with. The lines of a scene stand at 0, 1, 2 and so
 * on, in the order given; the scenes too. A project that has lines is refused.
 */
export async function writeFirstLines(
  transaction: Transaction,
  load: FirstLines,
): Promise<LinesWritten> {
  // Made whole before any wait: a caller that changes its load meanwhile changes nothing here.
  const rows = rowsOf(load);
  const { projectId, entrySceneId } = load;
  const [present] = await transaction
    .select({ id: lines.id })
    .from(lines)
    .where(eq(lines.projectId, projectId))
    .limit(1);
  if (present !== undefined) {
    return { kind: 'refused', reason: 'has_lines' };
  }
  await insertRows(transaction, outputPlaces, rows.places);
  await insertRows(transaction, scenes, rows.scenes);
  await insertRows(transaction, speakers, rows.speakers);
  await insertRows(transaction, lines, rows.lines);
  await insertRows(transaction, sceneEdges, rows.edges);
  await transaction.update(projects).set({ entrySceneId }).where(eq(projects.id, projectId));
  return { kind: 'written', lines: rows.lines.length };
}

function rowsOf(load: FirstLines) {
  const { projectId, versionId } = load;
  const speakerIds = speakerIdsOf(load.lines);
  const nextPositions = new Map<string, number>();
  return {
    places: load.places.map((place) => ({
      ...place,
      projectId,
      window: structuredClone(place.window),
    })),
    scenes: load.scenes.map((scene, position) => ({ ...scene, projectId, position })),
    speakers: [...speakerIds].map(([designation, id]) => ({ id, projectId, designation })),
    lines: load.lines.map(({ speaker, ...line }) => {
      const position = nextPositions.get(line.sceneId) ?? 0;
      nextPositions.set(line.sceneId, position + 1);
      return {
        ...line,
        tokens: [...line.tokens],
        projectId,
        position,
        speakerState: speaker.state,
        speakerId: speaker.state === 'named' ? speakerIds.get(speaker.designation) : null,
        appearedInVersionId: versionId,
        sourceChangedInVersionId: versionId,
      };
    }),
    edges: load.edges.map((edge) => ({ ...edge, projectId })),
  };
}

/** A new id for each speaker the lines name, by its designation. */
function speakerIdsOf(newLines: readonly NewLine[]): Map<string, string> {
  const ids = new Map<string, string>();
  for (const { speaker } of newLines) {
    if (speaker.state === 'named' && !ids.has(speaker.designation)) {
      ids.set(speaker.designation, randomUUIDv7());
    }
  }
  return ids;
}
