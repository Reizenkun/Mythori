import type {
  PlacedText,
  PlaceRuleCode,
  UncheckedRule,
} from '@mythori/shared/types/project/place-rules.ts';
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

/** A place where the game shows text, with the engine's rules for it. */
export interface PlaceOfProject extends Pick<PlaceRow, 'id' | 'name' | 'rules'> {
  /** What the engine reads as a line break there; null when the window names none. */
  lineBreak: string | null;
}

/** A line's present translation into one language, as the place that shows it gets it. */
export interface PlacedTranslation {
  lineId: string;
  language: string;
  /** Null for a line no place is known for. */
  placeId: string | null;
  placed: PlacedText;
}

/** What became of the rules given for a project's places; nothing is written with a refusal. */
export type RulesWritten =
  | { kind: 'written'; places: number }
  /** With the names the project has no place for. */
  | { kind: 'refused'; reason: 'unknown_places'; names: string[] };

/** The translated lines of one place in one language, counted by the rules of the place. */
export interface PlaceRuleCounts {
  /** Null for the lines no place is known for. */
  place: string | null;
  language: string;
  lines: number;
  /** The lines that break each rule as they stand; no number for a rule the place does not have. */
  byCode: Partial<Record<PlaceRuleCode, number>>;
  /** The lines the replacements of the place would change. */
  replaced: number;
  /** The lines that would still break a rule after the replacements. */
  left: number;
  /** Null when the place has no limit, undefined when nobody knows. */
  glyphLimit: number | null | undefined;
  /** The rules of the place that no check reads yet. */
  unchecked: UncheckedRule[];
}
