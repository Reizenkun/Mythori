import type {
  LineEdit,
  LineIssue,
  LineIssueCode,
  LineView,
} from '@mythori/shared/types/project/projects-api.ts';
import type { Trouble } from '../../../../../../lib/types/trouble.ts';

/**
 * What the page says of a text that was not saved. Changed: the line has another translation than
 * the one the text was made from; original_changed: another original. `isShown`: the page shows
 * what is new, and the next save is made from it. Closed: the line takes no translation. Busy:
 * another write held the line. Refused_by_checks: what the checks of the write found in this very
 * text, which the user may save as it is. Trouble: any other refusal, or a call that failed, after
 * which the text may be saved or not.
 */
export type DraftNote =
  | { kind: 'empty' }
  | { kind: 'changed' | 'original_changed'; isShown: boolean }
  | { kind: 'closed' }
  | { kind: 'busy' }
  | { kind: 'refused_by_checks'; checks: readonly LineIssue[] }
  | { kind: 'trouble'; trouble: Trouble };

/** What is kept of a text for the next start of the program: what a save of it needs. */
export interface KeptDraft {
  lineId: string;
  /** The line's number as the page shows it, from 1. */
  number: number;
  language: string;
  /** What the user typed. Only his own typing, a save that went through and "Cancel" change it. */
  text: string;
  /** The version of the translation, and of the original, that he saw: the save names them. */
  expectedSeq: number | null;
  sourceRevision: number;
}

/** A line's translation while the user writes it. */
export interface LineDraft extends KeptDraft {
  isSaving: boolean;
  note: DraftNote | null;
}

/** The lines of one scene that are open for editing, whatever window of them the page shows. */
export interface Drafts {
  readonly byLine: Readonly<Record<string, LineDraft>>;
  /** Opens the line with the translation it has. A line that is open keeps its text. */
  open(line: LineView, language: string): void;
  /** Takes what the user typed; nothing is taken while the text is being saved. */
  edit(lineId: string, text: string): void;
  /** Closes the line and drops its text, unless it is being saved. */
  cancel(lineId: string): void;
  /**
   * What to send to save the line, which is then being saved; null when there is nothing to send.
   * Followed by saved() or refused(), also when the page was left meanwhile. `keptAgainst`: the
   * checks of the note, when the user saves the text as it is; the note then stays until the
   * answer.
   */
  send(lineId: string, keptAgainst?: readonly LineIssueCode[]): LineEdit | null;
  saved(lineId: string): void;
  /**
   * The text stays, with the note, and is judged against the lines the page shows. A text that was
   * kept against some checks and refused by others has a note of them all.
   */
  refused(lineId: string, note: DraftNote, shown: readonly LineView[]): void;
  /** The page shows these lines: a text whose line had changed is saved over what they hold. */
  seen(shown: readonly LineView[]): void;
}
