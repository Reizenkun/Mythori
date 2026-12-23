import type {
  LineEdit,
  LineEditAnswer,
  LineIssueCode,
  LinesAnswer,
} from '@mythori/shared/types/project/projects-api.ts';
import type { ApiAnswer } from '../../../../../../lib/types/api.ts';
import type {
  EventsFollower,
  EventsHandlers,
  StreamState,
} from '../../../../../../lib/types/events.ts';
import type { Trouble } from '../../../../../../lib/types/trouble.ts';
import type { Drafts } from './drafts.ts';
import type { Translation, TranslationDoors } from './translation.ts';

/** The lines from the position `from` up to `to`, which is not among them. */
export interface LinesWindow {
  from: number;
  to: number;
}

/**
 * What the page knows of the scene's lines. Failed: nothing was ever read. Shown: the window that
 * begins at `from`, as it was last read, and in `stale` the trouble of the newest reading of it,
 * null while the newest one is good.
 */
export type LinesState =
  | { step: 'loading' }
  | { step: 'failed'; trouble: Trouble }
  | { step: 'shown'; from: number; answer: LinesAnswer; stale: Trouble | null };

/** All the logic of the scene reaches outside itself: the backend. None rejects. */
export interface SceneDoors extends TranslationDoors {
  /** In the first language the project is translated into; the answer names it. */
  lines(window: LinesWindow, signal: AbortSignal): Promise<ApiAnswer<LinesAnswer>>;
  /**
   * Takes no signal: a text the user saves is sent to its end also when the page is left, and its
   * draft learns how that ended.
   */
  save(lineId: string, edit: LineEdit): Promise<ApiAnswer<LineEditAnswer>>;
  follow(handlers: EventsHandlers): EventsFollower;
}

export interface Scene {
  readonly lines: LinesState;
  readonly stream: StreamState;
  /** A reading of the lines is out. */
  readonly isReading: boolean;
  /** Another window was asked for and is not there yet: the lines are those of the one before. */
  readonly isMoving: boolean;
  /** The lines that are open for editing. No reading and no event changes what the user typed. */
  readonly drafts: Drafts;
  /** The translation of the scene by the program: how it goes, and its commands. */
  readonly translation: Translation;
  /**
   * Follows the stream and reads the scene's first lines and the state of its translation. Only the
   * first call does.
   */
  start(): void;
  /**
   * Brings the window that holds the line at this position, counted from 0. Gives the trouble when
   * it was not read: the window before it stays. Null when the line is there, and when nothing was
   * asked: before the first lines came, while the page moves already, and after stop().
   */
  show(position: number): Promise<Trouble | null>;
  /**
   * Saves the text of a line that is open. The line shows it and closes when it was saved, else the
   * draft says why it was not. `keptAgainst`: the checks that refused the text, which the user
   * saves as it is.
   */
  save(lineId: string, keptAgainst?: readonly LineIssueCode[]): Promise<void>;
  /** Reads the shown lines again. Resolves when a reading sent after the call has ended. */
  reread(): Promise<void>;
  /** Drops every answer still to come and asks nothing more. */
  stop(): void;
}
