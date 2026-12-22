import { randomUUIDv7 } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { jobAttempts, jobs } from '../../../database/index.ts';
import type { Claimed, Queue } from '../../../queue/index.ts';
import { createQueue } from '../../../queue/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../../test-database/index.ts';
import { createUsageSum } from '../../tools/usage-sum.ts';
import type { CallFacts } from '../../types/model-calls.ts';
import { closeCallsDatabase, openCallsDatabase } from '../calls-database.ts';

/** The largest number the columns of the counts hold. */
const COLUMN_MAX = 2_147_483_647;
const PRICED = {
  serviceId: randomUUIDv7(),
  modelId: 'model-a',
  pricing: { input: 3, output: 15, cacheRead: 0.5 },
};
const UNPRICED = { ...PRICED, pricing: null };
const FREE = { ...PRICED, pricing: { input: 0, output: 0, cacheRead: 0 } };

let db: Database;
let claimNew: () => Promise<Claimed>;
let queue: Queue;
let claimed: Claimed;

beforeAll(async () => {
  ({ db, claimNew } = await openCallsDatabase());
  queue = createQueue(db);
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeCallsDatabase, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  // A job handed back waits in the queue, where the next claim would take it before a new one.
  await db.delete(jobs);
  claimed = await claimNew();
});

function aCall(fields: Pick<CallFacts, 'model' | 'usage'>): CallFacts {
  const call = { attemptId: claimed.attemptId, seq: 1, field: 'junior' } as const;
  return { ...call, ...fields, outcome: 'ok', isRepaired: false };
}

/** The attempt's record, once the attempt has handed its job back with the sum of the calls. */
async function recordOf(calls: readonly CallFacts[]) {
  const sum = createUsageSum();
  for (const call of calls) {
    sum.add(call);
  }
  expect(await queue.handBack(claimed, sum.total())).toBe(true);
  const [row] = await db
    .select()
    .from(jobAttempts)
    .where(eq(jobAttempts.attemptId, claimed.attemptId));
  return row;
}

test('a sum of tokens over what its column holds does not refuse the end of the attempt', async () => {
  const usage = {
    inputTokens: COLUMN_MAX,
    cachedInputTokens: COLUMN_MAX,
    outputTokens: COLUMN_MAX,
    ms: 1,
  };
  const call = aCall({ model: PRICED, usage });
  expect(await recordOf([call, call])).toMatchObject({
    status: 'ok',
    inputTokens: COLUMN_MAX,
    cachedInputTokens: COLUMN_MAX,
    outputTokens: COLUMN_MAX,
    calls: 2,
  });
});

test('counts and a cost no call gave are recorded as unknown', async () => {
  const call = aCall({ model: UNPRICED, usage: { ms: 1 } });
  expect(await recordOf([call])).toMatchObject({
    status: 'ok',
    inputTokens: null,
    cachedInputTokens: null,
    outputTokens: null,
    costUsd: null,
    calls: 1,
  });
});

test('a cost of 0 is recorded beside counts that are unknown', async () => {
  const call = aCall({ model: FREE, usage: { ms: 1 } });
  expect(await recordOf([call])).toMatchObject({
    status: 'ok',
    inputTokens: null,
    cachedInputTokens: null,
    outputTokens: null,
    costUsd: 0,
    calls: 1,
  });
});

test('counts are recorded beside a cost that is unknown', async () => {
  const usage = { inputTokens: 10, cachedInputTokens: 4, outputTokens: 3, ms: 1 };
  expect(await recordOf([aCall({ model: UNPRICED, usage })])).toMatchObject({
    status: 'ok',
    inputTokens: 10,
    cachedInputTokens: 4,
    outputTokens: 3,
    costUsd: null,
    calls: 1,
  });
});
