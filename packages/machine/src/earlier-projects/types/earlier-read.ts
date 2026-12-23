import type { FactsBundle } from '@mythori/shared/types/project/facts-bundle.ts';
import type { PromptName } from '@mythori/shared/types/project/prompt-names.ts';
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
  /** A window names its lines by an expression that is none, or that fails when it is used. */
  | 'bad_window_pattern'
  /** A line's translation is not the text of its newest entry. */
  | 'history_disagrees'
  /** The form of the bundle, of the names or of the facts does not take what the file holds. */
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
  /** Those of them that are a join of lines he made. */
  userLastOnWord: number;
  /** Put back as a model's, and no earlier entry shows it: kept from the models as on his word. */
  putBackInDoubt: number;
  /** An instruction the run gave itself: a model's text. */
  madeByRun: number;
  /** The assistant's newest change gave back a text that is a model's. */
  undoneToModel: number;
  /** The assistant's newest change gave back a text that is a human's. */
  undoneToHuman: number;
  /** Lines a person approved whose text is still marked as a model's. */
  approvedWithModelMark: number;
  /** Lines a human or his request changed once, whose newest text is marked as a model's. */
  modelAfterHuman: number;

  placesFromWindows: number;
  /** Places made for a kind of line, because no window shows some lines of it. */
  placesFromLineKind: number;
  linesWithoutWindow: number;
  windowsWithoutLines: number;

  /** Steps between scenes that are not in the bundle: a scene of theirs is no longer in the project. */
  edgesOfMissingScenes: number;
  /** Steps of the bundle without the line that makes them: the project no longer has it. */
  edgesWithLineGone: number;
  /** Steps of the bundle that are a human's answer. */
  edgeAnswers: { confirmed: number; rejected: number; notKnown: number };

  // Each of these counts entries of the history.
  /** Written by a job, and neither its attempt nor the entry it puts back names the model. */
  modelUnknown: number;
  /** An instruction whose job is gone or silent, so who gave it is not known: taken for a human's. */
  jobGone: number;
  /**
   * A text put back, and the line has no earlier entry it can be from: taken for what its origin
   * and its job tell, and never for a model's.
   */
  undoneToUnknown: number;

  /** Whether the file names the scene the game starts at, and the project has it. */
  entryScene: 'named' | 'not_named' | 'no_such_scene';
}

/** What the mapping made of a project's names, to be held against the same counts of the file. */
export interface MappedNames {
  characters: number;
  /** Terms the prompt can list: those of the file without the two kinds left out below. */
  terms: number;
  /** Terms left out, because they do not say what they translate. */
  termsWithoutSource: number;
  /**
   * Terms left out, because a character's name stands in them otherwise than on its card and could
   * not be put right: the prompt would list two translations of one name.
   */
  termsWithOtherName: number;
}

/** Rows of the file that are in no bundle, and those of them a person set. */
export interface LeftOut {
  all: number;
  byHuman: number;
}

/** What the mapping of a project's facts left out, and what of them a person has to look at. */
export interface MappedFacts {
  /** Cards left out, because they have no name: nothing in the file can name them. */
  cardsWithoutName: LeftOut;
  /** Terms left out, because they do not say what they translate. */
  termsWithoutSource: number;
  /** Terms left out, because a character's name stands in them otherwise than on its card. */
  termsWithOtherName: number;
  /**
   * Cards whose gender a person left empty and locked. The bundle has it empty, as a person's
   * word: whether he meant that the game does not show it, the file does not tell.
   */
  cardsWithLockedEmptyGender: number;
  /** Forms of address left out. One that fits two of the reasons is counted by the first. */
  addresses: {
    /** It is towards one person, and a voice of the bundle keeps one form for everyone. */
    towardOne: LeftOut;
    /** Its speaker has no card. */
    withoutCard: LeftOut;
    /** It is of lines nobody says, and of no kind of line there is. */
    ofUnknownKind: LeftOut;
  };
}

/** What the reading thread hands over. */
export type ReaderAnswer =
  | {
      kind: 'read';
      bundle: LinesBundle;
      /** The characters, then the terms, as a translator's prompt lists them. */
      names: PromptName[];
      facts: FactsBundle;
      counts: EarlierCounts;
      mapped: MappedCounts & MappedNames & MappedFacts;
    }
  | { kind: 'refused'; reason: EarlierReadRefusal; detail: string };

/**
 * One project of the earlier generation, with the numbers of both sides from the same bytes; or
 * why there is none, with a sentence that says what stands in the way, and what to do where there
 * is something.
 */
export type EarlierRead = ReaderAnswer & {
  /**
   * False when the thread that read did not end in its time. It still holds the memory of the file,
   * and this process cannot end by itself before the thread's call to SQLite returns: `process.exit`
   * waits for the thread too, and only `process.kill(process.pid, 'SIGKILL')` does not.
   */
  readerEnded: boolean;
};
