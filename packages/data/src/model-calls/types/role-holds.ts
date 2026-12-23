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
 * A role's hold as it is stored. To a caller that honours it, a time to try again that is ahead
 * says not to call the role, and one that has come says that one call may take the trial. The row
 * does not say why the time is ahead: its pause runs, a call is trying the role, or a call that
 * took the trial was killed or ended without its last write. After such a call the role waits until
 * the trial's end with nobody trying it.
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
  /**
   * How long the trial stands unless the call that holds it moves its end on (`extendTrial`), in
   * milliseconds. Once the end has come and nothing moved it, a second call can try the role
   * beside this one, and once it has the trial, this one's release is refused.
   */
  forMs: number;
}

/** What a failed call writes. */
export interface NewHold extends Role {
  reason: HoldReason;
  /** The failure's detail as it came: the store cleans it and cuts it. */
  detail: string | null;
  /** The time of the write, read when its turn among the role's changes has come. */
  now: Date;
  /** The shortest wait, in whole milliseconds. */
  leastPauseMs: number;
  /** The count of saves of the field's settings the call read before its model. */
  generation: number;
  /** The trial this call took: the hold stands by it, and the call may write over it. */
  trialAt?: Date;
  /** The job whose call failed; left out when the cause is no job's. */
  jobId?: number;
}

/** What a call that went through releases: the hold it took the trial of. */
export interface Release extends Role {
  trialAt: Date;
}

/** A trial given back by a call that learned nothing of the service. */
export interface TrialReturn extends Release {
  now: Date;
}

/** A trial moved on by the call that holds it and still lives. */
export interface TrialExtension extends Release {
  now: Date;
  /** How long the trial stands from now unless it is moved on again, in milliseconds. */
  forMs: number;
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
