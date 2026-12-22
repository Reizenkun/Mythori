import { eq, sql } from 'drizzle-orm';
import { workspaces } from '../../../../../database/index.ts';
import type { HubEvent } from '../../../../../events/index.ts';
import type { Run, RunControl } from '../../../../../runs/index.ts';
import { createRunControl } from '../../../../../runs/index.ts';
import { createQueue } from '../../../../store/queue.ts';
import { startLoop } from '../../../../tools/dispatcher/loop.ts';
import { aborted } from '../../../../tools/dispatcher/waits.ts';
import { createRegistry } from '../../../../tools/registry.ts';
import type { DispatcherTiming, Loop, LoopSetup } from '../../../../types/dispatcher.ts';
import type { JobKind } from '../../../../types/kinds.ts';
import type { LeadLock } from '../../../../types/lead.ts';
import type { Queue } from '../../../../types/queue.ts';
import type { QueueDatabase } from '../../../../types/queue-database.ts';
import { faultList, gate, kindOf, PASS_WAIT_MS, recordingHub, until } from '../work-bench.ts';

/** The timings of the bench's loops where the test gives none: short rests, a long drain. */
const BENCH_TIMING: Partial<DispatcherTiming> = {
  lookAgainMs: 20,
  leadRetryMs: 20,
  drainLimitMs: 30_000,
};

/**
 * The timeout of a test of the loop and of its afterEach: 240 s, eight waits of PASS_WAIT_MS, and
 * 10 s more, so that a wait that runs out fails with its own reason, not with the timeout. A row's
 * limits are summed: each until up to PASS_WAIT_MS, each stop up to the drain limit and
 * STOP_MARGIN_MS. A row whose sum passes 240 s passes a timeout of its own. The afterEach hook has
 * the same timeout for stopAll, which takes up to 70 s: a stop of up to 40 s, then a wait of 30 s
 * for the jobs begun.
 */
export const LOOP_TEST_TIMEOUT_MS = 8 * PASS_WAIT_MS + 10_000;

// How many round trips to the database a test makes before it says that nothing more happened.
const ROUND_TRIPS = 3;

type Gate = ReturnType<typeof gate>;

/** How many times a job was told to have left work. */
function endedCount(heard: readonly HubEvent[]): number {
  return heard.filter((event) => event.type === 'job.ended').length;
}

/** The lead the test takes for itself on the queue; throws when it is not free. */
export async function takenLead(queue: Queue): Promise<LeadLock> {
  const lead = await queue.takeLead(() => {});
  if (lead === null) {
    throw new Error('the lead was not free');
  }
  return lead;
}

/**
 * A kind of the name and of the junior role whose works count themselves in and wait for the gate
 * or their abort, whichever comes first: aborted, a work throws its abort; let through, it is done
 * with a write that counts its job in `written`.
 */
export function gatedKind(
  name: string,
  held: Gate,
): { kind: JobKind; entered: () => number; written: Map<number, number> } {
  let entered = 0;
  const written = new Map<number, number>();
  const kind = kindOf(
    name,
    async (context) => {
      entered += 1;
      await Promise.race([held.pass(), aborted(context.signal)]);
      context.signal.throwIfAborted();
      const { id } = context.claimed.job;
      return {
        kind: 'done',
        write: async () => {
          written.set(id, (written.get(id) ?? 0) + 1);
        },
      };
    },
    { role: 'junior' },
  );
  return { kind, entered: () => entered, written };
}

/** What isHeld() of a lock of the lead that the test broke throws. */
export const BROKEN_LEAD = 'the test broke the lock of the lead';

/**
 * The lock, but its isHeld() throws BROKEN_LEAD once the test has broken it; its return waits at
 * the gate the test holds it at, if any, before it calls the lock's, and is counted, with the jobs
 * it gave, once the lock answers it; its release waits at the gate the test holds it at, if any, before the lock's.
 */
function breakable(
  lock: LeadLock,
  given: { isBroken: boolean },
  holds: { returning?: Gate; release?: Gate },
  counted: { returns: number; jobsReturned: number },
): LeadLock {
  return {
    isHeld: () => {
      if (given.isBroken) {
        throw new Error(BROKEN_LEAD);
      }
      return lock.isHeld();
    },
    returnAbandoned: async (exceptIds) => {
      // Copied before the gate: a caller that changes its list meanwhile does not change it.
      const leftOut = [...(exceptIds ?? [])];
      await holds.returning?.pass();
      const returned = await lock.returnAbandoned(leftOut);
      counted.returns += 1;
      counted.jobsReturned += returned.length;
      return returned;
    },
    release: async () => {
      await holds.release?.pass();
      await lock.release();
    },
  };
}

/**
 * Loops over the test database: the real queue and run control, a recording hub, a fault list and
 * the registry of the kinds given. Its wrappers count the passes, as calls of control.live, the
 * passes whose read of the live runs was answered, the claims that found no job, the tries at the
 * lead and the returns of the jobs left running that were answered; they keep the ids of the jobs
 * claimed and handed back, in order, and the last try's onLost, and can hold control.live,
 * queue.handBack, the lock's return and the release of the lead at a gate, which stopAll opens.
 * The locks of the lead they give can be broken. Each loop started is a worker of its own, loop-1
 * the first. Call stopAll in afterEach.
 */
export function loopBench(
  database: QueueDatabase,
  kinds: readonly JobKind[],
  more: {
    timing?: Partial<DispatcherTiming>;
    limits?: LoopSetup['limits'];
    waiting?: LoopSetup['waiting'];
  } = {},
) {
  const { db } = database;
  const queue = createQueue(db);
  const { hub, heard } = recordingHub();
  const { faults, onFault } = faultList();
  const control = createRunControl({ db, hub });
  const registry = createRegistry(kinds);
  const counted = { passes: 0, reads: 0, nones: 0, takes: 0, returns: 0, jobsReturned: 0 };
  const claims: number[] = [];
  const handBacks: number[] = [];
  const holds: { live?: Gate; handBack?: Gate; returning?: Gate; release?: Gate } = {};
  const gates: Gate[] = [];
  const loops: Loop[] = [];
  const setups: LoopSetup[] = [];
  // What the last try at the lead was given to hear the lead's loss with.
  let lastOnLost: ((reason: string) => void) | null = null;
  // Whether each lock of the lead given is broken, the last given last; and whether the next is.
  const locks: { isBroken: boolean }[] = [];
  let isNextBroken = false;
  const benchQueue: Queue = {
    ...queue,
    takeLead: async (onLost) => {
      counted.takes += 1;
      lastOnLost = onLost;
      const lock = await queue.takeLead(onLost);
      if (lock === null) {
        return null;
      }
      // Read once the lock is given: breakNextLead breaks the first lock given after it.
      const given = { isBroken: isNextBroken };
      isNextBroken = false;
      locks.push(given);
      return breakable(lock, given, holds, counted);
    },
    claim: async (...args) => {
      const claimed = await queue.claim(...args);
      if (claimed === null) {
        counted.nones += 1;
      } else {
        claims.push(claimed.job.id);
      }
      return claimed;
    },
    handBack: async (claimed, usage) => {
      handBacks.push(claimed.job.id);
      await holds.handBack?.pass();
      return await queue.handBack(claimed, usage);
    },
  };
  const benchControl: RunControl = {
    ...control,
    live: async () => {
      counted.passes += 1;
      await holds.live?.pass();
      const live = await control.live();
      counted.reads += 1;
      return live;
    },
  };
  // A gate that stopAll opens.
  const held = (): Gate => {
    const made = gate();
    gates.push(made);
    return made;
  };
  const roundTrips = async (): Promise<void> => {
    for (let trip = 0; trip < ROUND_TRIPS; trip += 1) {
      await db.execute(sql`select 1`);
    }
  };
  return {
    /** The queue with no wrapper: what the test adds or takes through it is not counted. */
    queue,
    control,
    hub,
    heard,
    faults,
    claims,
    handBacks,
    /** The setups given to the loops started, in order. */
    setups,
    /** How many passes began, in every loop of the bench. */
    passes: (): number => counted.passes,
    /** How many passes had their read of the live runs answered, in every loop of the bench. */
    reads: (): number => counted.reads,
    /** How many claims found no job, in every loop of the bench. */
    nones: (): number => counted.nones,
    /** How many tries at the lead were made, in every loop of the bench. */
    takes: (): number => counted.takes,
    /** How many returns of the jobs left running were answered, in every loop of the bench. */
    returns: (): number => counted.returns,
    /**
     * Tells the loop that made the last try at the lead that its lead was lost, as the lock tells
     * the end of its session. The lock itself stays held until the loop releases it.
     */
    loseLead: (reason: string): void => {
      if (lastOnLost === null) {
        throw new Error('no loop has tried to take the lead');
      }
      lastOnLost(reason);
    },
    /** Makes isHeld() of the last lock of the lead given throw from now on; release still works. */
    breakLead: (): void => {
      const last = locks.at(-1);
      if (last === undefined) {
        throw new Error('no lock of the lead was given');
      }
      last.isBroken = true;
    },
    /** Makes isHeld() of the next lock of the lead given throw from the start. */
    breakNextLead: (): void => {
      isNextBroken = true;
    },
    /** Holds every call of control.live at a gate from now on, until it is opened. */
    holdLive: (): Gate => {
      holds.live = held();
      return holds.live;
    },
    /** Holds every call of queue.handBack at a gate from now on, until it is opened. */
    holdHandBack: (): Gate => {
      holds.handBack = held();
      return holds.handBack;
    },
    /**
     * Holds every return of the jobs left running at a gate from now on, until it is opened: before
     * the lock's own returnAbandoned is called.
     */
    holdReturn: (): Gate => {
      holds.returning = held();
      return holds.returning;
    },
    /** Holds every release of a lock of the lead the bench gave at a gate from now on. */
    holdRelease: (): Gate => {
      holds.release = held();
      return holds.release;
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
    /** Starts a loop on the bench's queue and control, as a worker of its own. */
    start: (): Loop => {
      const setup: LoopSetup = {
        queue: benchQueue,
        control: benchControl,
        registry,
        hub,
        limits: more.limits ?? (async () => ({})),
        waiting: more.waiting ?? (async () => []),
        worker: `loop-${loops.length + 1}`,
        onFault,
        timing: { ...BENCH_TIMING, ...more.timing },
      };
      setups.push(setup);
      const loop = startLoop(setup);
      loops.push(loop);
      return loop;
    },
    roundTrips,
    /** Waits until the count has stood still over three round trips to the database; gives it. */
    standing: async (read: () => number, what: string): Promise<number> => {
      let seen = read();
      await until(
        async () => {
          const before = seen;
          await roundTrips();
          seen = read();
          return seen === before;
        },
        what,
        PASS_WAIT_MS,
      );
      return seen;
    },
    /**
     * For afterEach: opens every gate, stops every loop, and waits for every job begun to end: each
     * job claimed and each job a return gave back is told once to have left work.
     */
    stopAll: async (): Promise<void> => {
      for (const each of gates) {
        each.open();
      }
      await Promise.all(loops.map((loop) => loop.stop()));
      await until(
        () => endedCount(heard) === claims.length + counted.jobsReturned,
        'every job begun to end',
        PASS_WAIT_MS,
      );
    },
  };
}
