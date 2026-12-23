import type { LinesBundle } from '@mythori/shared/types/project-bundle.ts';
import type { EarlierCounts, HeldRefusal } from './earlier.ts';

/** Why a project of the earlier generation was not read. */
export type EarlierReadRefusal =
  | HeldRefusal
  /** The file holds no project of this id. */
  | 'no_project'
  /** Lines were joined into one: the texts of the others would be shown a second time. */
  | 'merged_lines'
  /** The history has entries of a form nobody has said the meaning of. */
  | 'unknown_history_form'
  /** A window names its lines by an expression that is none. */
  | 'bad_window_pattern'
  /** A line's translation is not the text of its newest entry. */
  | 'history_disagrees'
  /** The bundle's own form does not take what the file holds. */
  | 'bundle_refused'
  /** The reading itself failed, or gave no answer. */
  | 'reader_failed';

/** What the mapping made of a project, to be held against what was counted in the file. */
export interface MappedCounts {
  // Each of these counts lines by their newest entry, which the line's mark comes from.
  /** Marked as a human's, the undone ones below among them. */
  human: number;
  /** A text a human accepted from a proposal. */
  acceptedProposal: number;
  /** Any other text written because a human asked for it. */
  otherOnHumanWord: number;
  /** An instruction the run gave itself: a model's text. */
  madeByRun: number;
  /** An edit undone, and the text it gave back is a model's. */
  undoneToModel: number;
  /** An edit undone, and the text it gave back is a human's. */
  undoneToHuman: number;
  /** Lines a person approved whose text is still marked as a model's. */
  approvedWithModelMark: number;

  placesFromWindows: number;
  /** Places made for a kind of line, because no window shows some lines of it. */
  placesFromLineKind: number;
  linesWithoutWindow: number;
  windowsWithoutLines: number;

  // Each of these counts entries of the history.
  /** Written by a job, and the file does not name the model. */
  modelUnknown: number;
  /** An instruction whose job is gone, so who gave it is not known: taken for a human's. */
  jobGone: number;
  /** An edit undone, and no earlier entry holds the text: taken for one on a human's word. */
  undoneToUnknown: number;

  /** Whether the file names the scene the game starts at, and the project has it. */
  entryScene: 'named' | 'not_named' | 'no_such_scene';
}

/** What the reading thread hands over. */
export type ReaderAnswer =
  | { kind: 'read'; bundle: LinesBundle; counts: EarlierCounts; mapped: MappedCounts }
  | { kind: 'refused'; reason: EarlierReadRefusal; detail: string };

/**
 * One project of the earlier generation, with the numbers of both sides from the same bytes; or
 * why there is none, with a sentence a person can act on.
 */
export type EarlierRead =
  | {
      kind: 'read';
      bundle: LinesBundle;
      counts: EarlierCounts;
      mapped: MappedCounts;
      /** False when the thread that read did not end in its time: it holds memory only. */
      readerEnded: boolean;
    }
  | { kind: 'refused'; reason: EarlierReadRefusal; detail: string };
