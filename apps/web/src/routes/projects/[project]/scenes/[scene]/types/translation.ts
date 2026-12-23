import type {
  SceneJob,
  SceneTranslationAnswer,
  TranslateAnswer,
} from '@mythori/shared/types/project/projects-api.ts';
import type {
  RoleHoldView,
  RunSnapshot,
  RunState,
  RunStateAnswer,
} from '@mythori/shared/types/runs.ts';
import type { ApiAnswer } from '../../../../../../lib/types/api.ts';
import type { Trouble } from '../../../../../../lib/types/trouble.ts';

/**
 * What the page knows of the scene's translation: the job that does it, null when it was never
 * asked for, and the run of the work, both from one reading. Failed: nothing was ever read. Shown:
 * as it was last read, and in `stale` the trouble of the newest reading, null while that one is
 * good.
 */
export type TranslationState =
  | { step: 'loading' }
  | { step: 'failed'; trouble: Trouble }
  | { step: 'shown'; job: SceneJob | null; run: RunSnapshot; stale: Trouble | null };

/**
 * What the user can ask for here: the translation of the scene, a run when none is going, and the
 * cancel of the translation.
 */
export type TranslationCommand = 'translate' | 'start_run' | 'cancel';

/** What there is to tell of the last command, beside the state it led to. */
export type TranslationNote =
  | { kind: 'in_progress' }
  | { kind: 'trouble'; command: TranslationCommand; trouble: Trouble };

/** Why nothing takes a job that is in the queue: no run is at work, or the model waits. */
export type Standstill =
  | { kind: 'run'; state: Exclude<RunState, 'running'> | null }
  | { kind: 'hold'; hold: RoleHoldView };

/** What the translation reaches outside itself. None rejects. */
export interface TranslationDoors {
  translation(signal: AbortSignal): Promise<ApiAnswer<SceneTranslationAnswer>>;
  run(signal: AbortSignal): Promise<ApiAnswer<RunSnapshot>>;
  /** Takes no signal, and neither do startRun() and cancel(): a command is sent to its end. */
  translate(language: string): Promise<ApiAnswer<TranslateAnswer>>;
  startRun(): Promise<ApiAnswer<RunStateAnswer>>;
  cancel(): Promise<ApiAnswer<SceneTranslationAnswer>>;
}

export interface Translation {
  readonly state: TranslationState;
  /** A reading of the state is out. */
  readonly isReading: boolean;
  /** The command that is out, until the state after it was read. */
  readonly sending: TranslationCommand | null;
  readonly note: TranslationNote | null;
  /**
   * Asks for the translation of the scene into this language. Does nothing while a command is out,
   * and while the scene is in the queue or being translated.
   */
  translate(language: string): Promise<void>;
  /** Starts a run of the work. Does nothing while a command is out. */
  startRun(): Promise<void>;
  /**
   * Cancels the translation of the scene. Does nothing while a command is out, and unless the scene
   * is in the queue or being translated.
   */
  cancel(): Promise<void>;
  /** Reads the state again. Resolves when a reading sent after the call has ended. */
  reread(): Promise<void>;
  /** Drops every answer still to come and asks nothing more. */
  stop(): void;
}
