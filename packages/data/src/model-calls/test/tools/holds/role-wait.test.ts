import { setImmediate as turn } from 'node:timers/promises';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Database } from '../../../../database/index.ts';
import { roleHolds } from '../../../../database/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../../../test-database/index.ts';
import { holdOf } from '../../../store/role-holds.ts';
import { createHoldChanges } from '../../../tools/hold-changes.ts';
import { FIRST_PAUSE_MS, TRIAL_BEAT_MS, TRIAL_MS } from '../../../tools/hold-rule.ts';
import { enter, giveBack, hold, release } from '../../../tools/role-wait.ts';
import type { CallFault } from '../../../types/model-calls.ts';
import type { ChangeEnd, HoldChanges, HoldEvent, Role } from '../../../types/role-holds.ts';
import type { HeldTrial, RoleWaitSetup } from '../../../types/role-wait.ts';
import { closeCallsDatabase, openCallsDatabase } from '../../calls-database.ts';

// How a call keeps the trial it took. The changes given to the tool only note what was asked: a
// test runs each write itself and ends each change itself, so it decides the order of everything.
//
// Only the interval is faked, and no test here uses vi.waitFor: with faked timers it moves them on
// by its own interval at every look, and here that is the beat's clock.

const T = Date.parse('2026-12-01T10:00:00.123Z');
const SECOND_MS = 1_000;
const TEST_TIMEOUT_MS = 60_000;
/** The limit of the hook that writes the hold each test begins with. */
const HOLD_WRITTEN_LIMIT_MS = 30_000;

const DONE: ChangeEnd = { kind: 'done' };
const NOT_KEPT = 'the trial of strong could not be kept: ';
/** What is told of a beat that has not ended when the next one is due. */
const SILENT: CallFault = {
  message: `the extension of the trial of strong has not answered for ${TRIAL_BEAT_MS} ms`,
  cause: undefined,
};

/** A change the tool asked for: its write, not run yet, and its end, not settled yet. */
interface AskedChange {
  write: () => Promise<HoldEvent | null>;
  end: PromiseWithResolvers<ChangeEnd>;
}

const clock = { now: T };
const faults: CallFault[] = [];
const asked: AskedChange[] = [];

let db: Database;
let role: Role;
let setup: RoleWaitSetup;

beforeAll(async () => {
  const opened = await openCallsDatabase();
  db = opened.db;
  role = { workspaceId: opened.workspaceId, field: 'strong' };
  const change: HoldChanges['change'] = (_role, write) => {
    const end = Promise.withResolvers<ChangeEnd>();
    asked.push({ write, end });
    return end.promise;
  };
  const changes: HoldChanges = { change, open: () => asked.length };
  const onFault = (fault: CallFault): void => {
    faults.push(fault);
  };
  setup = { db, changes, clock: () => clock.now, onFault };
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeCallsDatabase, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  clock.now = T;
  asked.splice(0);
  await db.delete(roleHolds);
  const due = { reason: 'transient', detail: null, since: at(0), retryAt: at(0) } as const;
  await db.insert(roleHolds).values({ ...role, ...due });
}, HOLD_WRITTEN_LIMIT_MS);

afterEach(() => {
  const left = vi.getTimerCount();
  // Before any look at what is left: a failed test leaves no faked timer to the next one.
  vi.useRealTimers();
  const told = faults.splice(0);
  expect(left).toBe(0);
  expect(told).toEqual([]);
});

function unused(): never {
  throw new Error('the beat of a trial tells no event');
}

function at(ms: number): Date {
  return new Date(T + ms);
}

/** Takes the trial of the hold that is due; none given is an error. */
async function trialTaken(using = setup): Promise<HeldTrial> {
  const entry = await enter(using, role);
  if (entry.kind === 'waits' || entry.trial === null) {
    throw new Error('the trial of a due hold was not given');
  }
  return entry.trial;
}

/** The change asked as that one, counted from 0; none is an error. */
function changeAt(index: number): AskedChange {
  const change = asked[index];
  if (change === undefined) {
    throw new Error(`${asked.length} changes were asked, and none has the index ${index}`);
  }
  return change;
}

/** Moves the beat's clock on by the time between two beats. */
function nextBeat(): void {
  vi.advanceTimersByTime(TRIAL_BEAT_MS);
}

async function storedRetryAt(): Promise<Date | null | undefined> {
  return (await holdOf(db, role))?.retryAt;
}

/** The writes one of which ends every trial, at the clock's TRIAL_BEAT_MS, and what each leaves. */
const LAST_WRITES: {
  name: string;
  last: (trial: HeldTrial) => Promise<unknown>;
  event: HoldEvent | null;
  /** The time of the hold after it; undefined when it is gone. */
  retryAt: Date | undefined;
}[] = [
  {
    name: 'hold',
    last: (trial) => {
      const why = { reason: 'transient', detail: null, leastPauseMs: FIRST_PAUSE_MS } as const;
      return hold(setup, role, trial, { ...why, generation: 0 });
    },
    event: { type: 'role.hold', reason: 'transient' },
    // The hold is as old as one beat, and lasts as long again.
    retryAt: at(2 * TRIAL_BEAT_MS),
  },
  {
    name: 'release',
    last: (trial) => release(setup, role, trial),
    event: { type: 'role.released' },
    retryAt: undefined,
  },
  {
    name: 'return',
    last: (trial) => giveBack(setup, role, trial),
    event: null,
    retryAt: at(TRIAL_BEAT_MS),
  },
];

describe('a call that comes to its role', { timeout: TEST_TIMEOUT_MS }, () => {
  test('with no hold goes, and keeps no trial', async () => {
    await db.delete(roleHolds);
    expect(await enter(setup, role)).toEqual({ kind: 'go', trial: null });
    expect(vi.getTimerCount()).toBe(0);
  });

  test('whose hold stands waits, and keeps no trial', async () => {
    clock.now = T - 1;
    expect(await enter(setup, role)).toEqual({ kind: 'waits', reason: 'transient' });
    expect(vi.getTimerCount()).toBe(0);
  });

  test('whose hold is due takes the trial and keeps it, and asks nothing yet', async () => {
    const trial = await trialTaken();
    expect(trial.at).toEqual(at(TRIAL_MS));
    expect(vi.getTimerCount()).toBe(1);
    expect(asked).toEqual([]);
    trial.stop();
  });

  test('whose hold comes due while it is read takes the trial, from that later time', async () => {
    clock.now = T - 1;
    const taking = trialTaken();
    // The reading of the hold has not ended yet.
    clock.now = T + SECOND_MS;
    const trial = await taking;
    expect(trial.at).toEqual(at(SECOND_MS + TRIAL_MS));
    trial.stop();
  });
});

test('a hold of settings saved since the call read them tells no event, and says so', {
  timeout: TEST_TIMEOUT_MS,
}, async () => {
  const why = { reason: 'transient', detail: null, leastPauseMs: FIRST_PAUSE_MS } as const;
  // The field was never saved: its count is 0.
  const holding = hold(setup, role, null, { ...why, generation: 1 });
  expect(await changeAt(0).write()).toBeNull();
  changeAt(0).end.resolve(DONE);
  expect(await holding).toEqual({ kind: 'saved_since' });
  expect(await storedRetryAt()).toEqual(at(0));
});

describe('the beat of a trial', { timeout: TEST_TIMEOUT_MS }, () => {
  test('moves its end on from the time of its turn, and the trial has the new end at once', async () => {
    const trial = await trialTaken();
    nextBeat();
    expect(asked).toHaveLength(1);
    // The turn comes after the asking: the end counts from the turn.
    clock.now = T + TRIAL_BEAT_MS;
    expect(await changeAt(0).write()).toBeNull();
    // Read before the change has ended: a write behind this one runs before that is known.
    expect(trial.at).toEqual(at(TRIAL_BEAT_MS + TRIAL_MS));
    expect(await storedRetryAt()).toEqual(trial.at);
    trial.stop();
    changeAt(0).end.resolve(DONE);
  });

  test.each(LAST_WRITES)(
    'under way when the call ends: the $name behind it names the new end',
    async ({ last, event, retryAt }) => {
      const trial = await trialTaken();
      clock.now = T + TRIAL_BEAT_MS;
      nextBeat();
      const beating = changeAt(0).write();
      const ending = last(trial);
      expect(await beating).toBeNull();
      expect(await changeAt(1).write()).toEqual(event);
      expect(await storedRetryAt()).toEqual(retryAt);
      changeAt(0).end.resolve(DONE);
      changeAt(1).end.resolve(DONE);
      await ending;
    },
  );

  test('asked and not begun when the trial ends writes nothing', async () => {
    const trial = await trialTaken();
    nextBeat();
    const giving = giveBack(setup, role, trial);
    clock.now = T + TRIAL_BEAT_MS + 5 * SECOND_MS;
    expect(await changeAt(0).write()).toBeNull();
    expect(await storedRetryAt()).toEqual(at(TRIAL_MS));
    expect(await changeAt(1).write()).toBeNull();
    expect(await storedRetryAt()).toEqual(new Date(clock.now));
    changeAt(0).end.resolve(DONE);
    changeAt(1).end.resolve(DONE);
    await giving;
  });

  test('asks one extension at a time, and the next once the last has ended', async () => {
    const trial = await trialTaken();
    nextBeat();
    nextBeat();
    nextBeat();
    expect(asked).toHaveLength(1);
    expect(faults.splice(0)).toEqual([SILENT]);
    changeAt(0).end.resolve(DONE);
    await turn();
    nextBeat();
    expect(asked).toHaveLength(2);
    trial.stop();
    changeAt(1).end.resolve(DONE);
  });

  test('the store does not answer is told once, and so is the next such beat', async () => {
    const changes = createHoldChanges({ hub: { publish: unused }, onFault: setup.onFault });
    const kept: RoleWaitSetup = { ...setup, changes };
    const trial = await trialTaken(kept);
    // From here on the store answers only when the test lets it.
    const answers: PromiseWithResolvers<Date>[] = [];
    const transaction = (): Promise<Date> => {
      const answer = Promise.withResolvers<Date>();
      answers.push(answer);
      return answer.promise;
    };
    kept.db = { transaction } as unknown as Database;
    nextBeat();
    await turn();
    expect(answers).toHaveLength(1);
    expect(faults).toEqual([]);
    nextBeat();
    expect(faults).toEqual([SILENT]);
    nextBeat();
    expect(faults).toEqual([SILENT]);
    answers[0]?.resolve(at(TRIAL_BEAT_MS + TRIAL_MS));
    await turn();
    nextBeat();
    await turn();
    expect(answers).toHaveLength(2);
    expect(faults).toEqual([SILENT]);
    nextBeat();
    expect(faults.splice(0)).toEqual([SILENT, SILENT]);
    trial.stop();
    answers[1]?.resolve(at(TRIAL_BEAT_MS + TRIAL_MS));
  });

  test('that could not be written is told, and the next one comes', async () => {
    const trial = await trialTaken();
    nextBeat();
    const error = new Error('the turn did not come');
    changeAt(0).end.resolve({ kind: 'not_written', error });
    await turn();
    const told = faults.splice(0);
    expect(told).toHaveLength(1);
    expect(told[0]?.message.startsWith(NOT_KEPT)).toBe(true);
    expect(told[0]?.cause).toBe(error);
    expect(vi.getTimerCount()).toBe(1);
    nextBeat();
    expect(asked).toHaveLength(2);
    trial.stop();
    changeAt(1).end.resolve(DONE);
  });

  test('that finds the hold moved on by another call stops, and the release is refused', async () => {
    const trial = await trialTaken();
    const othersEnd = at(5 * TRIAL_MS);
    await db.update(roleHolds).set({ retryAt: othersEnd });
    nextBeat();
    expect(await changeAt(0).write()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    expect(trial.at).toEqual(at(TRIAL_MS));
    changeAt(0).end.resolve(DONE);
    const releasing = release(setup, role, trial);
    expect(await changeAt(1).write()).toBeNull();
    expect(await storedRetryAt()).toEqual(othersEnd);
    changeAt(1).end.resolve(DONE);
    expect(await releasing).toEqual(DONE);
  });

  test.each(LAST_WRITES)('ends before the $name asks for its turn', async ({ last }) => {
    const trial = await trialTaken();
    const ending = last(trial);
    expect(vi.getTimerCount()).toBe(0);
    expect(asked).toHaveLength(1);
    nextBeat();
    nextBeat();
    nextBeat();
    expect(asked).toHaveLength(1);
    await changeAt(0).write();
    changeAt(0).end.resolve(DONE);
    await ending;
  });

  test('stopped twice is stopped once, and asks nothing more', async () => {
    const trial = await trialTaken();
    trial.stop();
    trial.stop();
    expect(vi.getTimerCount()).toBe(0);
    nextBeat();
    expect(asked).toEqual([]);
  });
});
