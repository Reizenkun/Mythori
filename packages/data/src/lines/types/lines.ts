import type { TranslationView } from '@mythori/shared/types/project/projects-api.ts';
import type { ChangedBy } from '@mythori/shared/types/projects.ts';
import type { lines, outputPlaces, sceneEdges, scenes } from '../../database/index.ts';

type PlaceRow = typeof outputPlaces.$inferSelect;
type SceneTableRow = typeof scenes.$inferSelect;
type EdgeRow = typeof sceneEdges.$inferSelect;
type LineTableRow = typeof lines.$inferSelect;

/** A place where the game shows text. */
export type NewPlace = Pick<PlaceRow, 'id' | 'name' | 'origin' | 'window'>;

export type NewScene = Pick<SceneTableRow, 'id' | 'key' | 'file' | 'title' | 'givenTitle'>;

/** A step between two scenes of the load. */
export type NewEdge = Omit<EdgeRow, 'projectId'>;

/** Who speaks a line, as the files tell it. */
export type LineSpeaker =
  | { state: 'named'; designation: string }
  | { state: 'none' | 'not_in_files' };

export interface NewLine
  extends Pick<
    LineTableRow,
    | 'id'
    | 'key'
    | 'file'
    | 'locator'
    | 'kind'
    | 'outputPlaceId'
    | 'speakerDisplay'
    | 'source'
    | 'tokens'
    | 'voice'
    | 'label'
    | 'commandSignature'
    | 'canJoinNext'
    | 'barrierAfter'
    | 'canBlank'
    | 'maxBytes'
    | 'notTranslatedReason'
  > {
  sceneId: string;
  speaker: LineSpeaker;
}

/** The lines a project begins with, and what they name. */
export interface FirstLines {
  projectId: string;
  /** The version of the project's source the lines appeared in. */
  versionId: string;
  places: readonly NewPlace[];
  /** In the order they are read. */
  scenes: readonly NewScene[];
  edges: readonly NewEdge[];
  /** Null when it is not known. */
  entrySceneId: string | null;
  /** In order inside each scene. */
  lines: readonly NewLine[];
}

/** What became of a project's first lines; nothing is written with a refusal. */
export type LinesWritten =
  | { kind: 'written'; lines: number }
  | { kind: 'refused'; reason: 'has_lines' };

/** A translation a line had. */
export interface NewVersion {
  id: string;
  lineId: string;
  /** Null for a translation that was cleared. */
  text: string | null;
  changedBy: ChangedBy;
  modelId: string | null;
  reason: string | null;
  /** The revision of the original it was made from; null when that original is not kept. */
  sourceRevision: number | null;
  createdAt: Date;
}

/** Every translation a project's lines had in one language. */
export interface LineHistory {
  projectId: string;
  language: string;
  /** The user every change is credited to that a human made or asked for. */
  humanAuthorId: string;
  /** In the order they were made: two may share one moment. */
  versions: readonly NewVersion[];
}

/** The lines of a scene from the position `from` up to `to`, which is not read itself. */
export interface SceneWindow {
  projectId: string;
  sceneId: string;
  /** The language whose translation is read with them. */
  language: string;
  from: number;
  to: number;
}

/** A line of a window with its translation into the window's language. */
export interface LineRow
  extends Pick<
    LineTableRow,
    | 'id'
    | 'position'
    | 'kind'
    | 'speakerState'
    | 'speakerDisplay'
    | 'source'
    | 'sourceRevision'
    | 'notTranslatedReason'
  > {
  /** The speaker's designation; null when the line names none. */
  speaker: string | null;
  /** Null for a line that never had one. */
  translation: TranslationView | null;
}

/** A project's rows counted. */
export interface ProjectCounts {
  lines: number;
  /** The lines that are not translated, for a reason of their own. */
  closedLines: number;
  scenes: number;
  edges: number;
  speakers: number;
  places: number;
  /** By each language the project is translated into. */
  byLanguage: Record<string, LanguageCounts>;
}

export interface LanguageCounts {
  /** The lines that have a translated text: a cleared one is none. */
  translations: number;
  versions: number;
  /** The lines a human changed last. */
  human: number;
  /** The lines the program changed last on a human's word. */
  onHumanWord: number;
}
