import type { SceneHead, SceneRow } from '@mythori/shared/types/project/projects-api.ts';
import { and, asc, count, eq, gte, isNull, lt, type SQL, sql } from 'drizzle-orm';
import type { Database, Transaction } from '../../database/index.ts';
import { lines, lineTranslations, scenes, speakers } from '../../database/index.ts';
import type { LineRow, SceneWindow } from '../types/lines.ts';

/** The name given in the project before the game's own; null when the scene has neither. */
const sceneTitle = sql<string | null>`coalesce(${scenes.givenTitle}, ${scenes.title})`;

/**
 * The project's scenes in their order, each with its lines counted in the language. A removed line
 * is not counted.
 */
export async function listScenes(
  db: Database,
  projectId: string,
  language: string,
): Promise<SceneRow[]> {
  // Counted once for the whole project: a count for each scene would read the lines scene by scene.
  const counted = db
    .select({
      sceneId: lines.sceneId,
      lines: count().as('line_count'),
      translated: count(lineTranslations.text).as('translated_count'),
      notByModel: sql`count(*) filter (where ${lineTranslations.lastChangedBy} <> 'model')`.as(
        'not_by_model_count',
      ),
    })
    .from(lines)
    .leftJoin(lineTranslations, isTranslationOf(projectId, language))
    .where(and(eq(lines.projectId, projectId), isNull(lines.removedInVersionId)))
    .groupBy(lines.sceneId)
    .as('counted');
  return await db
    .select({
      id: scenes.id,
      key: scenes.key,
      title: sceneTitle,
      lines: orZero(counted.lines),
      translated: orZero(counted.translated),
      notByModel: orZero(counted.notByModel),
    })
    .from(scenes)
    .leftJoin(counted, eq(counted.sceneId, scenes.id))
    .where(eq(scenes.projectId, projectId))
    .orderBy(asc(scenes.position), asc(scenes.id));
}

/** The place of each scene of the project in their order, from 0, by the scene's id. */
export async function readSceneOrder(
  db: Database | Transaction,
  projectId: string,
): Promise<ReadonlyMap<string, number>> {
  const inOrder = await db
    .select({ id: scenes.id })
    .from(scenes)
    .where(eq(scenes.projectId, projectId))
    .orderBy(asc(scenes.position), asc(scenes.id));
  return new Map(inOrder.map(({ id }, place) => [id, place]));
}

/** The project's scene; null when the project has none of the id. */
export async function readScene(
  db: Database,
  projectId: string,
  sceneId: string,
): Promise<SceneHead | null> {
  const [scene] = await db
    .select({
      id: scenes.id,
      key: scenes.key,
      title: sceneTitle,
      lines: db.$count(lines, isLineOf(projectId, sceneId)),
    })
    .from(scenes)
    .where(and(eq(scenes.projectId, projectId), eq(scenes.id, sceneId)));
  return scene ?? null;
}

/** The lines of the window by their position. A removed line is left out. */
export async function readSceneLines(db: Database, window: SceneWindow): Promise<LineRow[]> {
  const { projectId, sceneId, language, from, to } = window;
  const isInWindow = and(gte(lines.position, from), lt(lines.position, to));
  return await db
    .select({
      id: lines.id,
      position: lines.position,
      kind: lines.kind,
      speakerState: lines.speakerState,
      speaker: speakers.designation,
      speakerDisplay: lines.speakerDisplay,
      source: lines.source,
      sourceRevision: lines.sourceRevision,
      notTranslatedReason: lines.notTranslatedReason,
      translation: {
        // First, because drizzle takes the whole for missing when its first column is empty, and
        // the text of a cleared translation is.
        seq: lineTranslations.currentSeq,
        text: lineTranslations.text,
        lastChangedBy: lineTranslations.lastChangedBy,
      },
    })
    .from(lines)
    .leftJoin(speakers, eq(speakers.id, lines.speakerId))
    .leftJoin(lineTranslations, isTranslationOf(projectId, language))
    .where(and(isLineOf(projectId, sceneId), isInWindow))
    .orderBy(asc(lines.position), asc(lines.id));
}

function isLineOf(projectId: string, sceneId: string): SQL | undefined {
  return and(
    eq(lines.projectId, projectId),
    eq(lines.sceneId, sceneId),
    isNull(lines.removedInVersionId),
  );
}

/** Joins a line with its translation into the language. */
function isTranslationOf(projectId: string, language: string): SQL | undefined {
  return and(
    eq(lineTranslations.projectId, projectId),
    eq(lineTranslations.lineId, lines.id),
    eq(lineTranslations.language, language),
  );
}

/** A count of a joined row; 0 where there is none to join. */
function orZero(counted: SQL.Aliased): SQL<number> {
  return sql`coalesce(${counted}, 0)`.mapWith(Number);
}
