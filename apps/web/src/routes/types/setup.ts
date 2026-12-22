import type { LocationAnswer } from '@mythori/shared/types/location.ts';
import type { ApiAnswer, ApiFailure, Refusal } from '../../lib/types/api.ts';

/** Why the screen asks for a folder again: what went wrong with the one before. */
export type SetupNote =
  | { kind: 'earlier_missing'; folder: string }
  | { kind: 'earlier_unreadable'; reason: string }
  | { kind: 'open_failed'; folder: string; reason: string }
  | { kind: 'refused'; refusal: Refusal }
  /** The backend did not take the choice: it was busy with another one. */
  | { kind: 'not_taken' }
  /** The choice got no answer that tells whether it was taken. */
  | { kind: 'failure'; failure: ApiFailure };

/** Why the screen does not know where the data folder stands. */
export type SetupTrouble =
  | { kind: 'failure'; failure: ApiFailure }
  | { kind: 'refused'; refusal: Refusal };

/**
 * What the screen shows. slow: the folder was still opening when the limit ran out, and nothing
 * asks any more. stuck: a request got no answer that tells where the data folder stands.
 */
export type SetupState =
  | { step: 'loading' }
  | { step: 'asking'; text: string; note: SetupNote | null; isSending: boolean }
  | { step: 'opening'; folder: string }
  | { step: 'slow'; folder: string }
  | { step: 'stuck'; trouble: SetupTrouble }
  | { step: 'ready' };

/** All the logic of the screen reaches outside itself: the backend and the clock. None rejects. */
export interface SetupDoors {
  location(): Promise<ApiAnswer<LocationAnswer>>;
  choose(folder: string): Promise<ApiAnswer<LocationAnswer>>;
  wait(ms: number): Promise<void>;
  now(): number;
}

export interface Setup {
  readonly state: SetupState;
  /** Reads where the data folder stands, from the beginning; ends what an earlier call began. */
  start(): Promise<void>;
  /** Changes the folder's text while it is asked for. */
  edit(text: string): void;
  /** Sends the text as the user's choice. */
  choose(): Promise<void>;
  /** Drops every answer still to come and asks nothing more. */
  stop(): void;
}
