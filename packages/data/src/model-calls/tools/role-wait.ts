import { reasonOf } from '../../errors/index.ts';
import { holdOf, placeHold, releaseHold, returnTrial, takeTrial } from '../store/role-holds.ts';
import type { ChangeEnd, Role } from '../types/role-holds.ts';
import type { Entry, HeldTrial, HoldCause, RoleWaitSetup } from '../types/role-wait.ts';
import { isStanding, TRIAL_MS } from './hold-rule.ts';

/** Reads the role's hold; takes the trial of one that is due. Throws what the database refuses. */
export async function enter(setup: RoleWaitSetup, role: Role): Promise<Entry> {
  const now = new Date(setup.clock());
  const hold = await holdOf(setup.db, role);
  if (hold === null) {
    return { kind: 'go', trial: null };
  }
  if (isStanding(hold, now)) {
    return { kind: 'waits', reason: hold.reason };
  }
  const trialAt = await takeTrial(setup.db, { ...role, now, forMs: TRIAL_MS });
  if (trialAt === null) {
    // Another call was first and has the trial, or the hold was released meanwhile: then this
    // call waits for nothing, and the job's next one finds the role free.
    return { kind: 'waits', reason: hold.reason };
  }
  return { kind: 'go', trial: { at: trialAt } };
}

/**
 * Writes the hold, over the call's own trial when it holds one, and tells `role.hold` when a row
 * was written.
 */
export function hold(
  setup: RoleWaitSetup,
  role: Role,
  trial: HeldTrial | null,
  cause: HoldCause,
): Promise<ChangeEnd> {
  return setup.changes.change(role, async () => {
    const now = new Date(setup.clock());
    const placed = await placeHold(setup.db, { ...role, ...cause, now, trialAt: trial?.at });
    return placed === null ? null : { type: 'role.hold', reason: placed.reason };
  });
}

/** Removes the hold by the call's trial and tells `role.released` when it was removed. */
export function release(setup: RoleWaitSetup, role: Role, trial: HeldTrial): Promise<ChangeEnd> {
  return setup.changes.change(role, async () => {
    const isReleased = await releaseHold(setup.db, { ...role, trialAt: trial.at });
    return isReleased ? { type: 'role.released' } : null;
  });
}

/**
 * Makes the hold due at once by the call's trial. Tells no event; a write that failed is told as
 * a fault. Never rejects.
 */
export async function giveBack(setup: RoleWaitSetup, role: Role, trial: HeldTrial): Promise<void> {
  const end = await setup.changes.change(role, async () => {
    await returnTrial(setup.db, { ...role, trialAt: trial.at, now: new Date(setup.clock()) });
    return null;
  });
  if (end.kind === 'not_written') {
    setup.onFault({
      message: `the trial of ${role.field} could not be given back: ${reasonOf(end.error)}`,
      cause: end.error,
    });
  }
}
