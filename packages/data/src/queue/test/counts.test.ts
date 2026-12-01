import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import type { Database } from '../../database/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../test-database/index.ts';
import { createQueue } from '../store/queue.ts';
import type { JobFilter, Queue } from '../types/queue.ts';
import type { QueueDatabase } from '../types/queue-database.ts';
import { closeQueueDatabase, emptyQueue, LEASE_MS, openQueueDatabase } from './queue-database.ts';

const NOW_MS = 1_000_000;
const EVERY_JOB: JobFilter = {};
const NO_JOBS = { queued: 0, running: 0, done: 0, failed: 0, cancelled: 0, superseded: 0 };

let database: QueueDatabase;
let db: Database;
let queue: Queue;

beforeAll(async () => {
  database = await openQueueDatabase();
  db = database.db;
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeQueueDatabase, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  await emptyQueue(db);
  queue = createQueue(db, () => NOW_MS);
});

test('an empty queue counts 0 at each of the six statuses', async () => {
  expect(await queue.counts(EVERY_JOB)).toEqual(NO_JOBS);
});

test('counts the jobs of the workspace named', async () => {
  await queue.enqueue(database.job('translate', 'a'));
  await queue.enqueue(database.job('translate', 'b'));
  await queue.claim('w', { workspaceId: database.workspaceId }, LEASE_MS);
  const workspaceId = database.otherWorkspaceId;
  await queue.enqueue(database.job('translate', 'a', { workspaceId }));
  expect(await queue.counts({ workspaceId: database.workspaceId })).toEqual({
    ...NO_JOBS,
    queued: 1,
    running: 1,
  });
  expect(await queue.counts({ workspaceId })).toEqual({ ...NO_JOBS, queued: 1 });
  expect(await queue.counts(EVERY_JOB)).toEqual({ ...NO_JOBS, queued: 2, running: 1 });
});

test('counts the jobs of the kinds named', async () => {
  await queue.enqueue(database.job('translate', 'a'));
  await queue.enqueue(database.job('translate', 'b'));
  await queue.enqueue(database.job('analyze', 'a'));
  expect(await queue.counts({ kinds: ['analyze'] })).toEqual({ ...NO_JOBS, queued: 1 });
  expect(await queue.counts({ kinds: ['translate', 'analyze'] })).toEqual({
    ...NO_JOBS,
    queued: 3,
  });
});
