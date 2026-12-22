import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import type { roleHolds } from '../../database/index.ts';

/** Why a role waits: no model to call, a key that cannot be read, or how its call failed. */
export type HoldReason =
  | 'no_model'
  | 'key_unreadable'
  | 'fatal_config'
  | 'rate_limit'
  | 'transient'
  | 'timeout';

/**
 * A role's hold as it is stored. While its time to try again is ahead the role is not called: its
 * pause runs, or one call is trying it. Once the time has come, one call may take the trial.
 */
export type RoleHold = typeof roleHolds.$inferSelect;

/** A model field of one workspace. */
export interface Role {
  workspaceId: string;
  field: ModelField;
}

/** A call that asks to try a role whose hold is due. */
export interface Trial extends Role {
  now: Date;
  /** How long the trial may last: its request's time limit and a margin, in milliseconds. */
  forMs: number;
}

/** What a failed call writes. */
export interface NewHold extends Role {
  reason: HoldReason;
  /** The failure's detail as it came: the store cleans it and cuts it. */
  detail: string | null;
  /** When the call learned what it writes. */
  now: Date;
  /** The shortest wait, in whole milliseconds. */
  leastPauseMs: number;
  /** The trial this call took: the hold stands by it, and the call may write over it. */
  trialAt?: Date;
}

/** What a call that went through releases: the hold it took the trial of. */
export interface Release extends Role {
  trialAt: Date;
}

/** A trial given back by a call that learned nothing of the service. */
export interface TrialReturn extends Release {
  now: Date;
}

/** What a change of a hold tells the screen. */
export type HoldEvent = { type: 'role.hold'; reason: string } | { type: 'role.released' };

/** How a change ended: `not_written` carries the value its write threw, or why it had no turn. */
export type ChangeEnd = { kind: 'done' } | { kind: 'not_written'; error: unknown };

export interface HoldChanges {
  /**
   * Runs the write once the role's changes before it have ended, then publishes the event it
   * gives, if any. Never rejects. The write has no limit here and must end by its own: one that
   * never ends keeps the role's later changes waiting, and each ends `not_written` after its
   * turn's limit.
   */
  change(role: Role, write: () => Promise<HoldEvent | null>): Promise<ChangeEnd>;
  /** The roles with a change that has not ended. */
  open(): number;
}
