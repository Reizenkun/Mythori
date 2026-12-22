import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import type { EventHub } from '../../events/index.ts';
import type { Run, RunControl } from '../../runs/index.ts';
import type { JobKind, KindRegistry } from './kinds.ts';
import type { Claimed, Job, Queue } from './queue.ts';

/**
 * Something that went wrong beside the jobs' own ends, for the program's journal: where it
 * happened, what happened, the error behind it, and the job it touched.
 */
export interface Fault {
  where: 'lead' | 'pass' | 'job' | 'event' | 'stop';
  message: string;
  cause?: unknown;
  jobId?: number;
}

/**
 * Takes a fault for the program's journal. Never throws: whoever makes the sink catches what its
 * own writing throws. A caller drops a throw and goes on, so that fault is lost.
 */
export type FaultSink = (fault: Fault) => void;

/**
 * What runs the jobs: the queue they are recorded in, the hub they are announced on, the lease,
 * and the limit on a work after its abort.
 */
export interface JobRunner {
  queue: Queue;
  hub: EventHub;
  leaseMs: number;
  /**
   * How long a job's work may go on after its signal was aborted before the job is given up: a
   * whole number of milliseconds from 0 to 2,147,483,647, which the loop checks when it is made.
   */
  abortLimitMs: number;
  onFault: FaultSink;
}

/** One claimed job to run, with its kind and the run's own signal and pause. */
export interface JobRun {
  claimed: Claimed;
  kind: JobKind;
  signal: AbortSignal;
  shouldHandBack(): boolean;
}

/** How a job's run ended, for the loop. */
export interface JobRunEnd {
  /**
   * Resolves when a work that was given up has ended, however it ended, and never rejects; null
   * when the work was heard to its end or never begun. It stays pending for as long as the work
   * runs, for ever when the work never ends.
   */
  unheard: Promise<void> | null;
}

/** How long the loop leases, rests, waits and drains, in milliseconds. */
export interface DispatcherTiming {
  /** A claimed job's lease; its heartbeat comes every third of it. */
  leaseMs: number;
  /** How long the loop rests between two passes when nothing nudges it. */
  lookAgainMs: number;
  /** How long the loop rests before it tries again to take the lead. */
  leadRetryMs: number;
  /** Given to every job's run as its abort limit; 0 is allowed. Shorter than the drain limit. */
  abortLimitMs: number;
  /**
   * How long a pass waits for the limits of one workspace, and for each reading of its roles that
   * wait.
   */
  limitsWaitMs: number;
  /**
   * How long a call of the pass to the database may take before it is told as a fault; the pass
   * waits on. Counted from the call, not from a stop: with the defaults it is longer than the
   * drain limit, so a call held at a stop can be told after the stop has resolved.
   */
  callLimitMs: number;
  /**
   * How long a stop waits for the jobs in hand to end; longer than the abort limit, and at most
   * 2,147,473,647 ms: the stop waits for it and STOP_MARGIN_MS more, and no timer waits longer.
   */
  drainLimitMs: number;
}

/** The calls at once each role may make in a workspace; a role left out has the default. */
export type RoleLimits = Partial<Record<ModelField, number>>;

/** One model role's hold as the loop needs it. */
export interface RoleWait {
  field: ModelField;
  /** Its time to try again is ahead: no job of the role is claimed. */
  isWaiting: boolean;
  /** The jobs whose calls failed while the hold stands, oldest first. */
  failedJobIds: readonly number[];
}

/** The holds of a workspace's model roles as they are now; a role with none is left out. */
export type WaitingRoles = (workspaceId: string) => Promise<readonly RoleWait[]>;

/** A role whose hold no longer waits: one job at a time tries it. */
export interface RoleOnTrial {
  field: ModelField;
  /** The jobs whose calls failed while the hold stands, or the newest of them when they are many. */
  jobIds: readonly number[];
}

/**
 * The places of the jobs in hand. A place is counted per workspace and per role; a kind with no
 * role has places of its own, as many as the default.
 */
export interface Slots {
  /** Takes a place for the claimed job of the kind, in the job's workspace and run. */
  take(job: Job, kind: JobKind): void;
  /** Frees the job's place; nothing when it holds none. */
  leave(jobId: number): void;
  /** The registered kinds that still have a place in the workspace under the limits. */
  freeKinds(workspaceId: string, limits: RoleLimits): string[];
  /** How many jobs of the run are in hand. */
  countOf(runId: number): number;
  /** The ids of the run's jobs in hand. */
  jobsOf(runId: number): number[];
  /** How many jobs are in hand in all. */
  size(): number;
  /** Whether a job that must run alone is in hand. */
  hasAlone(): boolean;
}

/** One term of leading: its places, its abort, the runs as last read, the jobs in hand. */
export interface Term {
  slots: Slots;
  /** Aborted when the term ends: the loop stops, or this program no longer leads the queue. */
  abort: AbortController;
  /** The state of each live run as the last pass read it: a job of a run not running hands back. */
  runStates: Map<number, Run['state']>;
  /** Each run's own abort, made with its first job of the term and aborted when it stops. */
  runAborts: Map<number, AbortController>;
  /** The runs of jobs started in this term that have not resolved yet. */
  inHand: Map<number, Promise<void>>;
}

/** What a pass of the loop works with. */
export interface PassSetup {
  queue: Queue;
  control: RunControl;
  registry: KindRegistry;
  /** What runs the jobs. Its sink, which also takes the pass's own faults, never throws. */
  runner: JobRunner;
  /** The calls at once each role may make in the workspace. */
  limits: (workspaceId: string) => Promise<RoleLimits>;
  /**
   * The holds of the workspace's roles as they are now. The pass asks before the looks for a job
   * that must run alone of each run and before each ordinary claim, and leaves out the kinds of the
   * roles that wait. A role whose hold no longer waits is tried by one job at a time, one whose call
   * has not failed while the hold stands when it has one. A job the look found is claimed on the
   * look's answer. When no kind in question has a role it does not ask.
   */
  waiting: WaitingRoles;
  /**
   * How long a pass waits for the limits of one workspace, and for each reading of its roles that
   * wait.
   */
  limitsWaitMs: number;
  /** How long a call of the pass may take before it is told as a fault. */
  callLimitMs: number;
  /** The worker the jobs are claimed for. */
  worker: string;
  /** Every job this process still has a work for: a claim leaves them out. */
  busy: Set<number>;
  /** Whether this program still leads the queue. */
  isLeading(): boolean;
  /** Asks the loop for another pass. */
  nudge(): void;
}

/** What the loop that leads the queue works with. */
export interface LoopSetup {
  queue: Queue;
  control: RunControl;
  registry: KindRegistry;
  hub: EventHub;
  /** The calls at once each role may make in the workspace. */
  limits: (workspaceId: string) => Promise<RoleLimits>;
  /**
   * The holds of the workspace's roles as they are now. The loop asks before the looks for a job
   * that must run alone of each run and before each ordinary claim, and on that answer claims no job
   * of a role that waits. A role whose hold no longer waits is tried by one job at a time, one whose
   * call has not failed while the hold stands when it has one. A job the look found is claimed on
   * the look's answer. When no kind in question has a role it does not ask.
   */
  waiting: WaitingRoles;
  /** The worker the jobs are claimed for: one name for one start of the program. */
  worker: string;
  /**
   * It may be called after `stop()` has resolved: for a call of a pass, a job's run or a release
   * of the lead that is still out then.
   */
  onFault: FaultSink;
  timing?: Partial<DispatcherTiming>;
}

/** The loop that leads the queue for this program. */
export interface Loop {
  /**
   * True while this program holds the lead, has returned the jobs left running, and its term is
   * not aborted.
   */
  isLeading(): boolean;
  /**
   * Asks for another pass without waiting for the rest between passes to end. It does not shorten
   * a wait for the lead.
   */
  nudge(): void;
  /**
   * Asks the loop to stop and waits for its end. The current term is aborted, so its jobs in hand
   * hand themselves back; the term waits for them no longer than the drain limit, counted from
   * when it sees the abort, and gives the lead up. If its cycle throws before it has begun to give
   * the lead up, which takes a fault in the program itself, the term waits for its jobs anew, no
   * longer than the drain limit counted from the failure, and then gives the lead up. The stop
   * itself waits no longer than the drain limit and STOP_MARGIN_MS for the loop's end, whatever
   * the term does. Past that it writes a 'stop' fault and gives the lead up itself when nobody
   * has, waiting for that no longer than STOP_MARGIN_MS more, and resolves, though the loop may
   * still be running. It does not wait for the jobs of an earlier term that did not drain, nor for
   * a work that was given up. Never rejects; a second call returns the first call's promise. A job
   * still in hand when it resolves is read by inHand().
   */
  stop(): Promise<void>;
  /**
   * The ids of the jobs whose runs have not resolved, of every term of this loop: the oldest term
   * first, each term's in the order they were started. A new array at each call. A job whose work
   * was given up stays among them while its hand-back or its end is being written, and leaves once
   * its run has resolved, though the work itself may still go on. Not among them: a job claimed as
   * its pass ended, which is handed back without a run.
   */
  inHand(): number[];
}
