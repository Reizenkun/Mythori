import type {
  CheckAnswer,
  DecisionRow,
  DecisionsAnswer,
  RowsAnswer,
} from '@mythori/shared/types/project/decisions-api.ts';
import type { FactEditAnswer } from '@mythori/shared/types/project/facts-api.ts';
import type { ApiAnswer } from '../../../../../lib/types/api.ts';
import type { FactEdit, FormNote, ListedKind } from '../../../../../lib/types/fact-edits.ts';
import type { Trouble } from '../../../../../lib/types/trouble.ts';

/** The open decisions of one question, in one language when the question is asked of each. */
export type DecisionGroup = DecisionsAnswer['groups'][number];

/** A window of the decisions of one question. */
export interface AskedRows {
  question: DecisionGroup['question'];
  /** Of which language the question is, or in which the characters and titles are named. */
  language: string;
  from: number;
  to: number;
}

/** All the logic of the page reaches outside itself: the backend. None rejects. */
export interface DecisionsDoors {
  read(signal: AbortSignal): Promise<ApiAnswer<DecisionsAnswer>>;
  readRows(asked: AskedRows, signal: AbortSignal): Promise<ApiAnswer<RowsAnswer>>;
  /** Takes no signal: a check the user started goes to its end also when the page is left. */
  check(): Promise<ApiAnswer<CheckAnswer>>;
  /** An answer about a character or a title: an edit of it, sent to its end as the check is. */
  saveFact(kind: ListedKind, id: string, edit: FactEdit): Promise<ApiAnswer<FactEditAnswer>>;
  /** An answer about who narrates a scene, the same for every language. */
  saveNarrator(sceneId: string, set: FactEdit['set']): Promise<ApiAnswer<FactEditAnswer>>;
}

/**
 * What the page knows of the decisions. Failed: nothing was ever read. Shown: the groups as they
 * were last read, and in `stale` the trouble of the newest reading, null while that one is good.
 */
export type DecisionsState =
  | { step: 'loading' }
  | { step: 'failed'; trouble: Trouble }
  | { step: 'shown'; answer: DecisionsAnswer; stale: Trouble | null };

/** The decisions of a group the user opened. */
export interface DecisionList {
  rows: readonly DecisionRow[];
  /** How many the group had when they were read. */
  total: number;
  /** Up to which place they were asked for. */
  wanted: number;
  /** The user waits for them: a reading that only renews them is not told. */
  isReading: boolean;
  /** Why the newest reading gave none; null while it is good. */
  trouble: Trouble | null;
}

/**
 * The user's answer to a decision. While it is out `note` is null; then it says why the answer was
 * not saved. Unchanged: the user gave none, and nothing was sent.
 */
export interface Answering {
  /** The id of the decision. */
  id: string;
  note: FormNote | null;
}

export interface Decisions {
  readonly state: DecisionsState;
  /** A reading of the groups is out. */
  readonly isReading: boolean;
  /** The facts are being checked, or the groups read after it. */
  readonly isChecking: boolean;
  /** The answer that is out, or the one that was not saved, until the next one. */
  readonly answering: Answering | null;
  /** A check or an answer is out: neither starts beside another. */
  readonly isBusy: boolean;
  /** Every change of the facts since the last check is an answer this page saved. */
  readonly isOwnChange: boolean;
  /** What the last check of this page gave, until the next one or an answer. */
  readonly lastCheck: CheckAnswer | null;
  /** Why the last check of this page did not end well, until the next one. */
  readonly checkTrouble: Trouble | null;
  /** The decision lists of the opened groups by `groupKey`. */
  readonly lists: ReadonlyMap<string, DecisionList>;
  /** Reads the groups, unless a reading, a check or an answer is out. */
  load(): Promise<void>;
  /** Checks the facts and reads the groups again, unless a check or an answer is out. */
  check(): Promise<void>;
  /**
   * Saves the answer to a decision about a character, a title or a scene: the fields it sets, null
   * when the user gave none. One that leaves nothing of the question takes it off its list, and the
   * groups are read again either way. Nothing is sent while a check or another answer is out.
   */
  answer(row: DecisionRow, set: FactEdit['set'] | null): Promise<void>;
  /** Reads the first decisions of a group that was not opened yet. */
  open(group: DecisionGroup): void;
  /** Reads the decisions that follow those shown too, unless the list is being read. */
  showMore(group: DecisionGroup): void;
  /** Reads the list again after a failure, unless it is being read. */
  readAgain(group: DecisionGroup): void;
  /** Drops every answer still to come and asks nothing more. */
  stop(): void;
}
