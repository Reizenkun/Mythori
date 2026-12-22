import { WORK_CHANNEL } from '@mythori/shared/schemas/events.ts';
import { reasonOf } from '../../errors/index.ts';
import type { EventHub, HubEvent } from '../../events/index.ts';
import { EventNotStoredError, EventOutcomeUnknownError } from '../../events/index.ts';
import type { ChangeEnd, HoldChanges, HoldEvent, Role } from '../types/role-holds.ts';

/** How long a change waits for its event to be stored before it goes on without it. */
export const HOLD_EVENT_WAIT_MS = 15_000;
/** How long a change waits for the role's changes before it to end. */
export const HOLD_TURN_WAIT_MS = 30_000;

/** Where a role's events go, and who hears of one that is not known to be stored. */
interface HoldChangesSetup {
  hub: Pick<EventHub, 'publish'>;
  onFault: (fault: { message: string; cause: unknown }) => void;
}

/**
 * The changes of the holds, one at a time for each role: a write, then its event. Two at once
 * could be stored in one order and told in the other, and the screen would show a role waiting
 * that was released.
 */
export function createHoldChanges(setup: HoldChangesSetup): HoldChanges {
  // The last change of each role that has one, ended when it and all before it have.
  const tails = new Map<string, Promise<void>>();

  const change: HoldChanges['change'] = (role, write) => {
    // Copied before any wait: a caller that changes its role meanwhile moves no event.
    const { workspaceId, field } = role;
    const key = `${workspaceId} ${field}`;
    const end = Promise.withResolvers<ChangeEnd>();
    let isDropped = false;
    const turnLimit = setTimeout(() => {
      isDropped = true;
      const words = `the hold of ${field} of workspace ${workspaceId} did not get its turn within ${HOLD_TURN_WAIT_MS} ms`;
      end.resolve({ kind: 'not_written', error: new Error(words) });
    }, HOLD_TURN_WAIT_MS);
    const previous = tails.get(key) ?? Promise.resolve();
    const tail = previous.then(async () => {
      // The turn has come: from here on the limit can drop the change no more.
      clearTimeout(turnLimit);
      if (!isDropped) {
        end.resolve(await run(setup, { workspaceId, field }, write));
      }
    });
    tails.set(key, tail);
    void tail.then(() => {
      if (tails.get(key) === tail) {
        tails.delete(key);
      }
    });
    return end.promise;
  };

  return { change, open: () => tails.size };
}

/**
 * Tells `role.released` of a role whose hold a save of its settings removed, or a check of its
 * service that passed. It is told beside the role's line of changes: against a call's event of the
 * same role the order is not kept, and a client reads the snapshot again. Waits HOLD_EVENT_WAIT_MS
 * at most; an event not known to be stored by then is a fault. Never rejects.
 */
export function tellReleased(setup: HoldChangesSetup, role: Role): Promise<void> {
  return tellEvent(setup, role, { type: 'role.released' });
}

/** The change itself. What the write threw goes to the caller, who tells it: no fault here. */
async function run(
  setup: HoldChangesSetup,
  role: Role,
  write: () => Promise<HoldEvent | null>,
): Promise<ChangeEnd> {
  let event: HoldEvent | null;
  try {
    event = await write();
  } catch (error) {
    return { kind: 'not_written', error };
  }
  if (event !== null) {
    await tellEvent(setup, role, event);
  }
  return { kind: 'done' };
}

/**
 * Publishes the event, waiting for HOLD_EVENT_WAIT_MS at most. One not known to be stored by then is
 * a fault: the store refused it, its commit brought no success, or no answer came in time. After
 * the last two it may be stored all the same.
 */
async function tellEvent(setup: HoldChangesSetup, role: Role, event: HoldEvent): Promise<void> {
  const what = `the event ${event.type} of ${role.field}`;
  const late = Promise.withResolvers<'late'>();
  const timer = setTimeout(() => late.resolve('late'), HOLD_EVENT_WAIT_MS);
  try {
    const published = publish(setup.hub, role, event);
    // The race handles a rejection that comes after the limit: nothing else hears it.
    const end = await Promise.race([published.then(() => 'stored' as const), late.promise]);
    if (end === 'late') {
      const why = `no answer came within ${HOLD_EVENT_WAIT_MS} ms; it may still be stored later`;
      tellFault(setup, `${what} may not have been stored: ${why}`, undefined);
    }
  } catch (error) {
    tellFault(setup, `${what} ${outcomeOf(error)}`, error);
  } finally {
    clearTimeout(timer);
  }
}

/** What became of an event whose publish rejected, and why. */
function outcomeOf(error: unknown): string {
  if (error instanceof EventOutcomeUnknownError) {
    return `may not have been stored: ${error.why}`;
  }
  // The message of the store's refusal names the outcome too: its reason alone is taken.
  const why = error instanceof EventNotStoredError ? error.why : reasonOf(error);
  return `was not stored: ${why}`;
}

function publish(
  hub: HoldChangesSetup['hub'],
  { workspaceId, field }: Role,
  event: HoldEvent,
): Promise<HubEvent> {
  const where = { workspaceId, channel: WORK_CHANNEL };
  return event.type === 'role.hold'
    ? hub.publish({ ...where, type: event.type, payload: { field, reason: event.reason } })
    : hub.publish({ ...where, type: event.type, payload: { field } });
}

function tellFault(setup: HoldChangesSetup, message: string, cause: unknown): void {
  try {
    // An async sink fails by a rejection, which nothing else hears.
    Promise.resolve(setup.onFault({ message, cause })).catch(() => undefined);
  } catch {
    // The hold is written all the same, and a sink that throws has nobody to be told to.
  }
}
