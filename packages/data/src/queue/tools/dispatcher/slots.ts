import type { RoleLimits, Slots } from '../../types/dispatcher.ts';
import type { JobKind, KindRegistry } from '../../types/kinds.ts';
import { ALONE_FROM_WORKER_DEATHS } from './run-job.ts';

/** The calls at once of a role whose workspace gives it no limit, and of a kind with no role. */
export const DEFAULT_AT_ONCE = 2;

/** The most calls at once a role makes in a workspace. */
export const MAX_AT_ONCE = 16;

/**
 * The limit given, rounded and held from 1 to MAX_AT_ONCE; DEFAULT_AT_ONCE when it is not a number
 * or is NaN: left out, or of another type than the limits of a workspace promise.
 */
export function atOnce(limit: unknown): number {
  if (typeof limit !== 'number' || Number.isNaN(limit)) {
    return DEFAULT_AT_ONCE;
  }
  return Math.min(MAX_AT_ONCE, Math.max(1, Math.round(limit)));
}

/**
 * A job in hand as it was taken: where its place is counted, its run, and whether it must run
 * alone.
 */
interface Held {
  workspaceId: string;
  place: string;
  runId: number | null;
  isAlone: boolean;
}

// The place a kind's jobs take: its role's, or its own when it has none. The first word keeps a
// kind named as a role from taking that role's places.
function placeOf(kind: JobKind): string {
  return kind.role === undefined ? `kind ${kind.name}` : `role ${kind.role}`;
}

function limitOf(kind: JobKind, limits: RoleLimits): number {
  return kind.role === undefined ? DEFAULT_AT_ONCE : atOnce(limits[kind.role]);
}

/** The places of the registry's kinds, with no job in hand. */
export function createSlots(registry: KindRegistry): Slots {
  const held = new Map<number, Held>();
  const jobsOf = (runId: number): number[] =>
    [...held].filter(([, job]) => job.runId === runId).map(([jobId]) => jobId);
  return {
    take: (job, kind) => {
      held.set(job.id, {
        workspaceId: job.workspaceId,
        place: placeOf(kind),
        runId: job.runId,
        isAlone: job.workerDeaths >= ALONE_FROM_WORKER_DEATHS,
      });
    },
    leave: (jobId) => {
      held.delete(jobId);
    },
    freeKinds: (workspaceId, limits) => {
      const taken = new Map<string, number>();
      for (const job of held.values()) {
        if (job.workspaceId === workspaceId) {
          taken.set(job.place, (taken.get(job.place) ?? 0) + 1);
        }
      }
      return registry.names().filter((name) => {
        const kind = registry.kind(name);
        return kind !== undefined && (taken.get(placeOf(kind)) ?? 0) < limitOf(kind, limits);
      });
    },
    countOf: (runId) => jobsOf(runId).length,
    jobsOf,
    size: () => held.size,
    hasAlone: () => [...held.values()].some((job) => job.isAlone),
  };
}
