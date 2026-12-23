import type { Database } from '../../database/index.ts';
import type { Clock, Queue, QueueStore } from '../types/queue.ts';
import { cancel } from './cancel.ts';
import { claim, heartbeat } from './claim.ts';
import { anyActive, anyClaimable, counts } from './counts.ts';
import { enqueue, readStanding, requeue, requeueUnlessActive } from './enqueue.ts';
import { checkpoint, complete, fail, handBack } from './finish.ts';
import { takeLead } from './lead/lead-lock.ts';
import { split } from './split.ts';

/**
 * The queue of jobs over a database. Its times come from the clock: a test moves it, and the
 * database's own clock is not read.
 */
export function createQueue(db: Database, now: Clock = Date.now): Queue {
  const store: QueueStore = { db, now };
  return {
    enqueue: (job) => enqueue(store, job),
    requeue: (job) => requeue(store, job),
    requeueUnlessActive: (job) => requeueUnlessActive(store, job),
    standing: (key) => readStanding(store, key),
    claim: (worker, filter, leaseMs, runId) => claim(store, { worker, runId }, filter, leaseMs),
    heartbeat: (claimed, leaseMs) => heartbeat(store, claimed, leaseMs),
    checkpoint: (claimed, where, write) => checkpoint(store, claimed, where, write),
    handBack: (claimed, usage) => handBack(store, claimed, usage),
    complete: (claimed, write, usage) => complete(store, claimed, write, usage),
    split: (claimed, scopes, usage) => split(store, claimed, scopes, usage),
    fail: (claimed, errorClass, options) => fail(store, claimed, errorClass, options),
    cancel: (jobId) => cancel(store, jobId),
    counts: (filter) => counts(store, filter),
    anyActive: (filter) => anyActive(store, filter),
    anyClaimable: (filter) => anyClaimable(store, filter),
    takeLead: (onLost) => takeLead(store, onLost),
  };
}
