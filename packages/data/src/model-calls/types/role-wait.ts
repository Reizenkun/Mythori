import type { Database } from '../../database/index.ts';
import type { Clock } from '../../queue/index.ts';
import type { ModelCallsSetup } from './model-calls.ts';
import type { HoldChanges, HoldReason } from './role-holds.ts';

export interface RoleWaitSetup {
  db: Database;
  changes: HoldChanges;
  clock: Clock;
  /** Never throws: the point gives its guarded sink. */
  onFault: ModelCallsSetup['onFault'];
}

/**
 * A trial a call holds. `at` is the time the hold carries for it now; every write of the call
 * reads it when its turn has come.
 */
export interface HeldTrial {
  at: Date;
  /** Ends the keeping of the trial: no extension is begun after it. Safe to call twice. */
  stop(): void;
}

/** What the role's hold says to a call about to be made. */
export type Entry = { kind: 'waits'; reason: string } | { kind: 'go'; trial: HeldTrial | null };

/** Why a call writes a hold. */
export interface HoldCause {
  reason: HoldReason;
  detail: string | null;
  leastPauseMs: number;
  /** The count of saves of the field's settings the call read before its model. */
  generation: number;
}
