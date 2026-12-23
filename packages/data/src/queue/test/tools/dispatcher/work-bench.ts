import { setTimeout as delay, setImmediate as turn } from 'node:timers/promises';
import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import { eq, sql } from 'drizzle-orm';
import { expect, vi } from 'vitest';
import type { Database } from '../../../../database/index.ts';
import { jobs, runs, workspaces } from '../../../../database/index.ts';
import type { EventStore, HubEvent, NewEvent } from '../../../../events/index.ts';
import { EventHub } from '../../../../events/index.ts';
import type { Run } from '../../../../runs/index.ts';
import { createRunControl } from '../../../../runs/index.ts';
import { createQueue } from '../../../store/queue.ts';
import { newTerm, pass } from '../../../tools/dispatcher/pass/pass.ts';
import { HEARTBEAT_SILENT, runJob, unthrowing } from '../../../tools/dispatcher/run-job.ts';
import { DEFAULT_TIMING } from '../../../tools/dispatcher/timing.ts';
import { createRegistry } from '../../../tools/registry.ts';
import type {
  DispatcherTiming,
  Fault,
  FaultSink,
  JobRun,
  JobRunEnd,
  JobRunner,
  PassSetup,
  RoleWait,
} from '../../../types/dispatcher.ts';
import type { JobKind, JobOutcome } from '../../../types/kinds.ts';
import type { Claimed, Job, Queue } from '../../../types/queue.ts';
import type { QueueDatabase } from '../../../types/queue-database.ts';
import { LEASE_MS as DATABASE_LEASE_MS } from '../../queue-database.ts';

// How often until looks, and how long it looks before it gives up.
const UNTIL_POLL_MS = 5;
const UNTIL_LIMIT_MS = 5000;

// The workspace and the attempt of the stand-in's job.
const STAND_IN_WORKSPACE = '00000000-0000-4000-8000-000000000001';
const STAND_IN_ATTEMPT = '00000000-0000-4000-8000-000000000002';

// The answers of the stand-in queue to an attempt that owns its job, and to a pass's look for a
// job that must run alone: there is none.
const OWNING_ANSWERS: Partial<Queue> = {
  heartbeat: async () => true,
  checkpoint: async () => true,
  handBack: async () => true,
  complete: async () => 'done',
  split: async () => [1, 2],
  fail: async (_claimed, _errorClass, options) => (options.retry ? 'queued' : 'failed'),
  anyClaimable: async () => false,
};

// The job runs only send events: a read of them back is a mistake of the test.
function readNothing(): never {
  throw new Error('the job runs read no events back');
}

/**
 * A hub whose store keeps every stored event, in order, in `stored`, and whose listener keeps
 * every event sent, fleeting ones included, in `heard`. After refuse(error) the store refuses
 * each event with the error. After hold() each insert waits until the function hold gave is
 * called, then goes on as the store answers at that time.
 */
export function recordingHub(): {
  hub: EventHub;
  stored: NewEvent[];
  heard: HubEvent[];
  refuse: (error: Error) => void;
  hold: () => () => void;
} {
  const stored: NewEvent[] = [];
  const heard: HubEvent[] = [];
  let refusal: Error | null = null;
  let held: Promise<void> | null = null;
  const store: EventStore = {
    insert: async (event) => {
      if (held !== null) {
        await held;
      }
      if (refusal !== null) {
        throw refusal;
      }
      stored.push(event);
      return { id: stored.length, createdAt: Date.now() };
    },
    page: readNothing,
    bounds: readNothing,
  };
  const hub = new EventHub(store);
  hub.subscribe((event) => {
    heard.push(event);
  });
  const refuse = (error: Error): void => {
    refusal = error;
  };
  const hold = (): (() => void) => {
    const released = Promise.withResolvers<void>();
    held = released.promise;
    return () => {
      held = null;
      released.resolve();
    };
  };
  return { hub, stored, heard, refuse, hold };
}

/**
 * A list of faults and the sink that adds to it. A fault that comes after its test has ended goes
 * to that test's list, not to the next one's.
 */
export function faultList(): { faults: Fault[]; onFault: FaultSink } {
  const faults: Fault[] = [];
  return { faults, onFault: (fault) => faults.push(fault) };
}

/** The faults other than a beat's silence: under a short lease a slow beat is told, and rightly. */
export function withoutSilence(faults: readonly Fault[]): Fault[] {
  return faults.filter((fault) => !fault.message.includes(`: ${HEARTBEAT_SILENT} for `));
}

/**
 * Resolves once the check holds; throws with what it waited for when it does not within the limit
 * given, 5 s when none is.
 */
export async function until(
  check: () => boolean | Promise<boolean>,
  what: string,
  limitMs = UNTIL_LIMIT_MS,
): Promise<void> {
  const deadline = performance.now() + limitMs;
  while (!(await check())) {
    if (performance.now() >= deadline) {
      throw new Error(`waited ${limitMs} ms for ${what}`);
    }
    await delay(UNTIL_POLL_MS);
  }
}

/** A kind of the name whose work is the function, with its split or role when given. */
export function kindOf(
  name: string,
  work: JobKind['work'],
  more: Pick<JobKind, 'role' | 'split'> = {},
): JobKind {
  return { name, work, ...more };
}

/**
 * A gate that holds a job in its work: the work passes it and waits there until the test opens
 * it. isEntered tells the test that the work has come to the gate. Open it in a finally.
 */
export function gate(): { pass: () => Promise<void>; open: () => void; isEntered: () => boolean } {
  const opened = Promise.withResolvers<void>();
  let isEntered = false;
  return {
    pass: () => {
      isEntered = true;
      return opened.promise;
    },
    open: () => opened.resolve(),
    isEntered: () => isEntered,
  };
}

/**
 * A queue with no database: every call is kept in `calls`, in order, and gets the answer scripted
 * for its operation, else the answer of an attempt that owns its job.
 */
export function standInQueue(answers: Partial<Queue> = {}): {
  queue: Queue;
  calls: { operation: keyof Queue; args: readonly unknown[] }[];
} {
  const calls: ReturnType<typeof standInQueue>['calls'] = [];
  const scripted: Partial<Queue> = { ...OWNING_ANSWERS, ...answers };
  const operation = <K extends keyof Queue>(name: K): Queue[K] => {
    const called = (...args: unknown[]): unknown => {
      calls.push({ operation: name, args });
      const answer = scripted[name] as ((...given: unknown[]) => unknown) | undefined;
      if (answer === undefined) {
        throw new Error(`a job's run does not call ${name}`);
      }
      return answer(...args);
    };
    return called as Queue[K];
  };
  const queue: Queue = {
    enqueue: operation('enqueue'),
    requeue: operation('requeue'),
    requeueUnlessActive: operation('requeueUnlessActive'),
    standing: operation('standing'),
    claim: operation('claim'),
    heartbeat: operation('heartbeat'),
    checkpoint: operation('checkpoint'),
    handBack: operation('handBack'),
    complete: operation('complete'),
    split: operation('split'),
    fail: operation('fail'),
    cancel: operation('cancel'),
    counts: operation('counts'),
    anyActive: operation('anyActive'),
    anyClaimable: operation('anyClaimable'),
    takeLead: operation('takeLead'),
  };
  return { queue, calls };
}

/** A claim on a job of kind 'stand-in' with the attempts given, this one counted. */
export function standInClaimed(attempts = 1): Claimed {
  const job: Job = {
    id: 1,
    workspaceId: STAND_IN_WORKSPACE,
    projectId: null,
    runId: null,
    kind: 'stand-in',
    scope: 'stand-in',
    priority: 100,
    status: 'running',
    attemptId: STAND_IN_ATTEMPT,
    leaseUntil: new Date(0),
    attempts,
    workerDeaths: 0,
    errorClass: null,
    closedReason: null,
    basis: null,
    checkpoint: null,
    parentId: null,
    runAgain: false,
    runAgainBasis: null,
    costUsd: 0,
    createdAt: new Date(0),
    finishedAt: null,
  };
  return { job, attemptId: STAND_IN_ATTEMPT };
}

/** The role's hold as a provider gives it: the role waits, unless it is on trial with its jobs. */
export function waitOf(field: ModelField, onTrial?: { failedJobIds: number[] }): RoleWait {
  return { field, isWaiting: onTrial === undefined, failedJobIds: onTrial?.failedJobIds ?? [] };
}

/** A run of the claimed job by the kind that is neither stopped nor paused, unless given. */
export function runOf(claimed: Claimed, kind: JobKind, more: Partial<JobRun> = {}): JobRun {
  return {
    claimed,
    kind,
    signal: new AbortController().signal,
    shouldHandBack: () => false,
    ...more,
  };
}

/** The stand-in runner's lease: its beats, a third of it apart, come every 100 ms of fake time. */
export const LEASE_MS = 300;

/** How long a work of the stand-in runner may go on after its abort, in fake time. */
export const LIMIT_MS = 1000;

/** The stand-in runner: the queue, the hub and the sink given, with its lease and its limit. */
export function runner(queue: Queue, hub: EventHub, onFault: FaultSink): JobRunner {
  return { queue, hub, leaseMs: LEASE_MS, abortLimitMs: LIMIT_MS, onFault };
}

/**
 * Starts the run; isSettled tells whether runJob has resolved, and ended what it resolved to,
 * undefined until then.
 */
export function started(
  jobRunner: JobRunner,
  run: JobRun,
): { isSettled: () => boolean; ended: () => JobRunEnd | undefined } {
  let isSettled = false;
  let ended: JobRunEnd | undefined;
  void runJob(jobRunner, run).then((end) => {
    isSettled = true;
    ended = end;
  });
  return { isSettled: () => isSettled, ended: () => ended };
}

/** Moves fake time on, then lets every step that waits for no timer be taken. */
export async function advance(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  // The queue's answers and the run's steps after them wait for no timer: one turn takes them all.
  await turn();
}

// The calls the stand-in queue kept.
type QueueCalls = ReturnType<typeof standInQueue>['calls'];

/** The calls of the operation the stand-in queue kept, in order. */
export function callsOf(calls: QueueCalls, operation: keyof Queue): QueueCalls {
  return calls.filter((call) => call.operation === operation);
}

/** A work that never ends: it does not hear its signal. */
export function endless(): Promise<JobOutcome> {
  return new Promise<JobOutcome>(() => {});
}

/** The fault of a job given up: the limit and what is dropped, and who aborted it as its cause. */
export function givenUpFault(jobId: number, cause: unknown): Fault {
  const message = expect.stringContaining(
    `its work did not end within ${LIMIT_MS} ms of its abort; ` +
      "the job is to be handed back if it is still this attempt's, " +
      'and what its work answers or spends later is dropped',
  );
  return { where: 'job', message, cause, jobId };
}

/** Every rejection nobody handled while the test's function ran, heard after two turns. */
export async function unhandledDuring(run: () => Promise<void>): Promise<unknown[]> {
  const rejections: unknown[] = [];
  const onRejection = (reason: unknown): void => {
    rejections.push(reason);
  };
  process.on('unhandledRejection', onRejection);
  try {
    await run();
    // A rejection nobody handles is told after the turn it was made in.
    await turn();
    await turn();
  } finally {
    process.off('unhandledRejection', onRejection);
  }
  return rejections;
}

/** The longest a test of the pass waits for a state: long, so that a loaded machine passes. */
export const PASS_WAIT_MS = 30_000;

/**
 * How many waits of PASS_WAIT_MS the timeout of a test of the pass covers. The longest row has
 * five, its passUntil calls counted; a row with more passes a timeout of its own. The afterEach
 * hooks pass the same timeout, and settle has two waits.
 */
const PASS_WAITS_AT_MOST = 6;

/** The timeout of a test of the pass: past its waits, so that a wait fails with its reason. */
export const PASS_TEST_TIMEOUT_MS = PASS_WAITS_AT_MOST * PASS_WAIT_MS + 10_000;

/** For beforeEach of a test file of the pass: no run, no job and no attempt is left. */
export async function emptyWork(db: Database): Promise<void> {
  await db.execute(sql`truncate ${runs}, ${jobs} restart identity cascade`);
}

/** The run's row as it stands. */
export async function runRow(db: Database, id: number): Promise<Run> {
  const [row] = await db.select().from(runs).where(eq(runs.id, id));
  if (row === undefined) {
    throw new Error(`there is no run ${id}`);
  }
  return row;
}

/**
 * A kind whose work passes the gate when one is given and is then done with a write that counts
 * its job in `written`: a job done twice counts 2.
 */
export function countingKind(
  name: string,
  held?: { pass: () => Promise<void> },
  more: Pick<JobKind, 'role'> = {},
): { kind: JobKind; written: Map<number, number> } {
  const written = new Map<number, number>();
  const kind = kindOf(
    name,
    async (context) => {
      await held?.pass();
      const { id } = context.claimed.job;
      return {
        kind: 'done',
        write: async () => {
          written.set(id, (written.get(id) ?? 0) + 1);
        },
      };
    },
    more,
  );
  return { kind, written };
}

/**
 * A pass's setup and term over the test database: the real queue on a clock the test moves, the
 * real run control, a recording hub and the registry of the kinds given. Every claim's answer, the
 * job's id or null, is kept in `claims`; setup.isLeading reads `lead`. A test scripts a part by
 * replacing its field of setup.
 */
export function passBench(
  database: QueueDatabase,
  kinds: readonly JobKind[],
  timing: Partial<Pick<DispatcherTiming, 'abortLimitMs' | 'limitsWaitMs' | 'callLimitMs'>> = {},
) {
  const { db } = database;
  let movedMs = 0;
  const now = (): number => Date.now() + movedMs;
  const queue = createQueue(db, now);
  const { hub, stored, heard } = recordingHub();
  const { faults, onFault } = faultList();
  const control = createRunControl({ db, hub, now });
  const registry = createRegistry(kinds);
  const claims: (number | null)[] = [];
  const lead = { isLeading: true };
  const claim: Queue['claim'] = async (...args) => {
    const claimed = await queue.claim(...args);
    claims.push(claimed?.job.id ?? null);
    return claimed;
  };
  const abortLimitMs = timing.abortLimitMs ?? DEFAULT_TIMING.abortLimitMs;
  const setup: PassSetup = {
    queue: { ...queue, claim },
    control,
    registry,
    runner: { queue, hub, leaseMs: DATABASE_LEASE_MS, abortLimitMs, onFault: unthrowing(onFault) },
    limits: async () => ({}),
    waiting: async () => [],
    limitsWaitMs: timing.limitsWaitMs ?? DEFAULT_TIMING.limitsWaitMs,
    callLimitMs: timing.callLimitMs ?? DEFAULT_TIMING.callLimitMs,
    worker: 'loop',
    busy: new Set(),
    isLeading: () => lead.isLeading,
    nudge: () => {},
  };
  const term = newTerm(registry);
  return {
    setup,
    term,
    queue,
    control,
    stored,
    heard,
    faults,
    claims,
    lead,
    moveClock: (ms: number): void => {
      movedMs += ms;
    },
    /** Starts a run of the workspace, by its owner. */
    startRun: async (workspaceId: string): Promise<Run> => {
      const [workspace] = await db
        .select({ ownerId: workspaces.ownerId })
        .from(workspaces)
        .where(eq(workspaces.id, workspaceId));
      if (workspace === undefined) {
        throw new Error(`there is no workspace ${workspaceId}`);
      }
      return await control.start({ workspaceId, startedBy: workspace.ownerId });
    },
    /** Passes, one after the other, until the check holds. */
    passUntil: (check: () => boolean | Promise<boolean>, what: string): Promise<void> =>
      until(
        async () => {
          await pass(setup, term);
          return await check();
        },
        what,
        PASS_WAIT_MS,
      ),
    /** Waits until every job's run has resolved and every work given up has ended. */
    settle: async (): Promise<void> => {
      await Promise.all(term.inHand.values());
      await until(() => setup.busy.size === 0, 'every work given up to end', PASS_WAIT_MS);
    },
  };
}
