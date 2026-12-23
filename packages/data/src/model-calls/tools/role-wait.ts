import { reasonOf } from '../../errors/index.ts';
import {
  extendTrial,
  holdOf,
  placeHold,
  releaseHold,
  returnTrial,
  takeTrial,
} from '../store/role-holds.ts';
import type { ChangeEnd, Role } from '../types/role-holds.ts';
import type { Entry, HeldTrial, HoldCause, HoldEnd, RoleWaitSetup } from '../types/role-wait.ts';
import { isStanding, TRIAL_BEAT_MS, TRIAL_MS } from './hold-rule.ts';

/**
 * Reads the role's hold; takes the trial of one that is due and keeps it until its `stop`. Throws
 * what the database refuses.
 */
export async function enter(setup: RoleWaitSetup, role: Role): Promise<Entry> {
  const hold = await holdOf(setup.db, role);
  if (hold === null) {
    return { kind: 'go', trial: null };
  }
  // Read once the hold is there: one that came due while it was read makes no call wait.
  const now = new Date(setup.clock());
  if (isStanding(hold, now)) {
    return { kind: 'waits', reason: hold.reason };
  }
  const trialAt = await takeTrial(setup.db, { ...role, now, forMs: TRIAL_MS });
  if (trialAt === null) {
    // Another call was first and has the trial, or the hold was released meanwhile: then this
    // call waits for nothing, and the job's next one finds the role free.
    return { kind: 'waits', reason: hold.reason };
  }
  return { kind: 'go', trial: keptTrial(setup, role, trialAt) };
}

/**
 * The trial, its end moved on every TRIAL_BEAT_MS until its `stop`: a call can last far longer
 * than a trial taken once. The extensions take their turns among the role's changes, so a write of
 * the call asked after one reads the time it left. None is asked while the last one has not ended:
 * a beat due meanwhile is a fault, once for the extension that waits. An extension that reached the
 * database while its answer was lost leaves the hold with an end the call does not know: the
 * keeping stops, and the hold stands until that end.
 */
function keptTrial(setup: RoleWaitSetup, role: Role, trialAt: Date): HeldTrial {
  let isStopped = false;
  let isBeatUnderWay = false;
  // Whether the beat that waits was told as one that has not answered.
  let isSilenceTold = false;
  const extend = async (): Promise<null> => {
    if (isStopped) {
      return null;
    }
    const now = new Date(setup.clock());
    const extension = { ...role, trialAt: trial.at, now, forMs: TRIAL_MS };
    const movedTo = await extendTrial(setup.db, extension);
    if (movedTo === null) {
      // The hold has moved on or is gone. The call's release or return changes nothing then; its
      // hold is still written where none is left, or over one that is due, unless the field's
      // settings were saved since the call read them.
      trial.stop();
    } else {
      // Also after a stop that came meanwhile: the hold carries this time now, and the call's last
      // write must name it.
      trial.at = movedTo;
    }
    return null;
  };
  const beat = async (): Promise<void> => {
    isBeatUnderWay = true;
    isSilenceTold = false;
    const end = await setup.changes.change(role, extend);
    isBeatUnderWay = false;
    if (end.kind === 'not_written') {
      setup.onFault({
        message: `the trial of ${role.field} could not be kept: ${reasonOf(end.error)}`,
        cause: end.error,
      });
    }
  };
  const timer = setInterval(() => {
    if (!isBeatUnderWay) {
      void beat();
    } else if (!isSilenceTold) {
      isSilenceTold = true;
      const what = `the extension of the trial of ${role.field}`;
      const message = `${what} has not answered for ${TRIAL_BEAT_MS} ms`;
      setup.onFault({ message, cause: undefined });
    }
  }, TRIAL_BEAT_MS);
  const trial: HeldTrial = {
    at: trialAt,
    stop: () => {
      isStopped = true;
      clearInterval(timer);
    },
  };
  return trial;
}

/**
 * Writes the hold, over the call's own trial when it holds one, and tells `role.hold` when a row
 * was written. The keeping of the trial ends before the write's turn is asked, here and in the two
 * other last writes: no extension comes after them.
 */
export async function hold(
  setup: RoleWaitSetup,
  role: Role,
  trial: HeldTrial | null,
  cause: HoldCause,
): Promise<HoldEnd> {
  trial?.stop();
  let isSavedSince = false;
  const end = await setup.changes.change(role, async () => {
    const now = new Date(setup.clock());
    const placed = await placeHold(setup.db, { ...role, ...cause, now, trialAt: trial?.at });
    if (placed === 'saved_since') {
      isSavedSince = true;
      return null;
    }
    return placed === null ? null : { type: 'role.hold', reason: placed.reason };
  });
  return isSavedSince ? { kind: 'saved_since' } : end;
}

/** Removes the hold by the call's trial and tells `role.released` when it was removed. */
export function release(setup: RoleWaitSetup, role: Role, trial: HeldTrial): Promise<ChangeEnd> {
  trial.stop();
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
  trial.stop();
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
