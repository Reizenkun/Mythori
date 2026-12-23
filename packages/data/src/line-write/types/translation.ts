import type { LineIssue, LineIssueCode } from '@mythori/shared/types/project/projects-api.ts';
import type { Database } from '../../database/index.ts';
import type { EventHub } from '../../events/index.ts';

/**
 * Who makes a change: a model by itself, the program on a human's word (he asked for it or accepted
 * what was proposed), or the human who wrote the text himself. A human's text goes by the facts as
 * they stand when it is written.
 */
export type VersionSource =
  | {
      changedBy: 'model';
      /** Null when no call of the job told its model. */
      modelId: string | null;
      jobId: number;
      /** The version of the project's facts the model was given, which may not be the last by now. */
      factsVersion: number;
    }
  | {
      changedBy: 'on_human_word';
      /** The human whose word it was. */
      authorId: string;
      /** Null when no model made the text, or no call told its model. */
      modelId: string | null;
      /** Null when no job made the text. */
      jobId: number | null;
      /** The version of the project's facts the text was made by, which may not be the last by now. */
      factsVersion: number;
      /** He agreed to replace a line that he, or the program on his word, changed last. */
      replacesHumanLine: boolean;
    }
  | {
      changedBy: 'human';
      authorId: string;
      /** The checks he saw refuse this text and keeps it against; none when left out. */
      keptAgainst?: readonly LineIssueCode[];
    };

/** A translation of a line to write, with what the line held when its text was made. */
export interface TranslationWrite {
  projectId: string;
  lineId: string;
  /** The tag in its canonical form, as the project keeps it. */
  language: string;
  text: string;
  expected: {
    /** The number of the translation's version; null when the line had no translation. */
    seq: number | null;
    /** The number of the original's version. */
    sourceRevision: number;
  };
  source: VersionSource;
}

/** What became of a translation to write; nothing is written with a refusal. */
export type TranslationWritten =
  /** `seq`: the number of the version written. `sceneId`: null for a line without a scene. */
  | { kind: 'written'; seq: number; sceneId: string | null }
  | { kind: 'refused'; reason: Exclude<TranslationRefusal, 'checks_refused'> }
  /** `issues`: what the checks found, one at least. */
  | { kind: 'refused'; reason: 'checks_refused'; issues: LineIssue[] };

/**
 * Why a translation is not written:
 * - `text_refused`: the text is blank, too long or no text the database keeps;
 * - `not_found`: the project has no such line;
 * - `language_not_in_project`: the project is not translated into the language;
 * - `removed`: the line is no longer in the project's files;
 * - `closed_for_translation`: the line is one that is not translated;
 * - `original_changed`: the original is not the one the text was made from;
 * - `human_line`: a model, or the program without the human's consent, would replace what a human
 *   wrote or asked for;
 * - `stale`: the translation is not the one the writer saw;
 * - `checks_refused`: the text holds what no translation may.
 */
export type TranslationRefusal =
  | 'text_refused'
  | 'not_found'
  | 'language_not_in_project'
  | 'removed'
  | 'closed_for_translation'
  | 'original_changed'
  | 'human_line'
  | 'stale'
  | 'checks_refused';

/** What the route of a human's edit serves a request from. */
export interface LineWriteAccess {
  db: Database;
  hub: Pick<EventHub, 'transient'>;
  workspaceId: string;
  /** The human who edits: the author of the versions he writes. */
  userId: string;
  /**
   * Told of an edit that was saved and of which not every page was told. Returns at once and never
   * throws.
   */
  onFault: (fault: { message: string }) => void;
}
