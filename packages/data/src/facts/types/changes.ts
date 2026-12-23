import type { LineKind } from '@mythori/shared/schemas/project/normalized.ts';
import type { FactKind } from '@mythori/shared/types/project/facts.ts';
import type { ChangedBy } from '@mythori/shared/types/projects.ts';

/** What a change did to one row of a fact: to what the original says of it, or a language. */
export interface ChangedRow {
  changeId: string;
  factId: string;
  fact: FactKind;
  /**
   * What the fact is of, as the original writes it: a character's name, that of the speaker of a
   * form of address, or a term. The kind of lines for a form of address nobody speaks. For who
   * narrates a scene, the scene's title, or its key when it has none.
   */
  label: string | { lineKind: LineKind };
  /** The scene, for who narrates it; null for every other fact. */
  sceneId: string | null;
  /** Null for what the original says of the fact. */
  language: string | null;
  /** The changed fields as they were; null when the language said nothing of the fact yet. */
  before: Record<string, unknown> | null;
  /** The same fields as they are since. */
  after: Record<string, unknown>;
}

/** A change of a project's facts, with the lines it touches in one language of the translation. */
export interface ChangeView {
  /** The version it gave the facts. */
  version: number;
  at: Date;
  changedBy: ChangedBy;
  /** What the original says of the fact first. */
  rows: ChangedRow[];
  /** The lines that say or name the fact. */
  lines: number;
  /** Of them, those whose translation was made by the facts from before the change. */
  waiting: number;
  /** Of the waiting ones, those a model did not change last: translating the scene keeps them. */
  waitingKept: number;
}

/** A change as it is told alone. */
export interface ChangeDetails extends ChangeView {
  /**
   * Of its lines, those with a title that several characters bear in the line's scene: the changed
   * term, or one the changed character bears.
   */
  severalBearers: number;
}

/** The lines a change touches in the language, from the place `from` up to `to`, not read itself. */
export interface ChangeLinesWindow {
  projectId: string;
  language: string;
  version: number;
  from: number;
  to: number;
}

/** A line a change touches, with its translation into the language of the window. */
export interface ChangeLineRow {
  lineId: string;
  /** Null for a line of a project whose files have no scenes, as the two fields after it are. */
  sceneId: string | null;
  sceneKey: string | null;
  /** Null too for a scene without a name of its own. */
  sceneTitle: string | null;
  /** The line's place in its scene, from 0. */
  position: number;
  /** The speaker's name as the player sees it, else as the files name him; null for none. */
  speaker: string | null;
  source: string;
  /** Null for a line that has no translation, or a cleared one. */
  text: string | null;
  /** Null for a line that never had one. */
  lastChangedBy: ChangedBy | null;
  /** Whether its translation was made by the facts from before the change. */
  isWaiting: boolean;
}
