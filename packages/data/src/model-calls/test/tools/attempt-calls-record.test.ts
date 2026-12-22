import { setImmediate as turn } from 'node:timers/promises';
import { translationChunkOutput } from '@mythori/shared/schemas/translation.ts';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { jobs } from '../../../database/index.ts';
import type {
  ErrorClass,
  StructuredCallResult,
  structuredCall,
} from '../../../model-layer/index.ts';
import { KEY_MARK } from '../../../model-layer/index.ts';
import type { Claimed } from '../../../queue/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../../test-database/index.ts';
import { holdsPieceOf } from '../../../test-key-pieces/index.ts';
import { DETAIL_MAX_CHARACTERS, RESPONSE_MAX_CHARACTERS } from '../../tools/call-row.ts';
import { CUT_MARK } from '../../tools/logged-text.ts';
import type { CallsBench } from '../../types/calls-bench.ts';
import type { CallFault, RoleCall } from '../../types/model-calls.ts';
import { CLOCK_START_MS, closeCallsBench, openCallsBench } from '../calls-bench.ts';

// What is written of a call, and a write the database refuses. A stand-in answers in place of
// the call, so no request leaves.

// Shaped like a service's key.
const KEY = 'sk-test-0123456789abcdefghijkl';
/** Nothing listens there. */
const ADDRESS = 'http://127.0.0.1:9/v1';

/** PostgreSQL's code for a row whose key another row already holds. */
const UNIQUE_VIOLATION = '23505';
/** PostgreSQL's code for a row that names a row that is not there. */
const FOREIGN_KEY_VIOLATION = '23503';
const NOT_WRITTEN = 'a model call was made, and its record could not be written: ';

const TEST_TIMEOUT_MS = 60_000;
/** The limit of the hook that clears the holds and the choices in the database. */
const CLEARING_LIMIT_MS = 30_000;

/** How much of the key stands before the cut of a long text: over the shortest piece taken out. */
const KEY_HEAD_CHARACTERS = 12;

const RAW = 'No JSON here, only words.';
const ERROR_BODY = '{"error":{"message":"The workers are resting."}}';
const DETAIL = 'why it failed';
const REQUEST: RoleCall<typeof translationChunkOutput> = {
  field: 'strong',
  system: 'Translate each line.',
  user: '1. one',
  schema: translationChunkOutput,
};

let bench: CallsBench;
let claimed: Claimed;

beforeAll(async () => {
  bench = await openCallsBench();
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeCallsBench, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  bench.clock.now = CLOCK_START_MS;
  bench.events.splice(0);
  await bench.clearHolds();
  await bench.clearChoices();
  claimed = await bench.claimNew();
  await bench.choose('strong', await bench.aServiceAt(ADDRESS, KEY), 'model-a');
}, CLEARING_LIMIT_MS);

afterEach(() => {
  expect(bench.faults.splice(0)).toEqual([]);
});

/** A call in place of structuredCall that answers as given. */
function answering(
  answer: () => StructuredCallResult<unknown> | Promise<StructuredCallResult<unknown>>,
): typeof structuredCall {
  return (async () => answer()) as typeof structuredCall;
}

function failed(
  errorClass: ErrorClass,
  texts: { raw?: string; errorBody?: string; detail?: string } = {},
): StructuredCallResult<unknown> {
  const { detail = DETAIL, ...answered } = texts;
  return { kind: 'failed', classified: { errorClass, detail }, usage: { ms: 1 }, ...answered };
}

/** The one row a call that ended so leaves; its role waits unless the answer itself failed. */
async function rowOf(result: StructuredCallResult<unknown>, kind: 'waits' | 'failed' = 'waits') {
  const point = bench.calls(answering(() => result)).ofAttempt(claimed);
  expect(await point.call(REQUEST)).toMatchObject({ kind });
  const rows = await bench.rowsOf(claimed.attemptId);
  expect(rows).toHaveLength(1);
  return rows[0];
}

/** The job goes while its call is made, and the attempt with it: the row has nothing to stand on. */
const answeringWithoutJob = answering(async () => {
  await bench.db.delete(jobs).where(eq(jobs.id, claimed.job.id));
  return failed('transient');
});

describe('the texts of a row', { timeout: TEST_TIMEOUT_MS }, () => {
  test.each([
    {
      name: "the model's text, and the service's words after the detail",
      texts: { raw: RAW, errorBody: ERROR_BODY },
      response: RAW,
      errorDetail: `${DETAIL}\n${ERROR_BODY}`,
    },
    {
      name: "the service's body where there is no text",
      texts: { errorBody: ERROR_BODY },
      response: ERROR_BODY,
      errorDetail: DETAIL,
    },
    { name: 'nothing where nothing came', texts: {}, response: null, errorDetail: DETAIL },
  ])('$name', async ({ texts, response, errorDetail }) => {
    expect(await rowOf(failed('transient', texts))).toMatchObject({ response, errorDetail });
  });

  test("neither the text nor the detail holds the service's key", async () => {
    const texts = { errorBody: `body: ${KEY}`, detail: `detail: ${KEY}` };
    const row = await rowOf(failed('transient', texts));
    expect(row).toMatchObject({
      response: `body: ${KEY_MARK}`,
      errorDetail: `detail: ${KEY_MARK}`,
    });
    expect(holdsPieceOf(row, KEY)).toBe(false);
  });

  test("the service's words after some text are stored without the service's key", async () => {
    const texts = { raw: RAW, errorBody: `body: ${KEY}`, detail: 'detail' };
    const row = await rowOf(failed('transient', texts));
    expect(row).toMatchObject({ response: RAW, errorDetail: `detail\nbody: ${KEY_MARK}` });
    expect(holdsPieceOf(row, KEY)).toBe(false);
  });

  test('a long text cut inside the key is stored without the piece before the cut', async () => {
    const cutAt = RESPONSE_MAX_CHARACTERS - CUT_MARK.length;
    const raw = `${'a'.repeat(cutAt - KEY_HEAD_CHARACTERS)}${KEY}${'a'.repeat(100)}`;
    const row = await rowOf(failed('invalid_json', { raw }), 'failed');
    const response = row?.response ?? '';
    // Only the end is compared: a failure would print the whole text.
    expect(response.slice(-KEY_MARK.length - CUT_MARK.length)).toBe(`${KEY_MARK}${CUT_MARK}`);
    expect(response.length).toBeLessThanOrEqual(RESPONSE_MAX_CHARACTERS);
    expect(holdsPieceOf(row, KEY)).toBe(false);
  });

  test("the service's words cut inside the key are stored without the piece before the cut", async () => {
    const cutAt = DETAIL_MAX_CHARACTERS - CUT_MARK.length;
    // The detail and its line break stand before the service's words in the text that is cut.
    const padding = 'a'.repeat(cutAt - KEY_HEAD_CHARACTERS - `${DETAIL}\n`.length);
    const errorBody = `${padding}${KEY}${'a'.repeat(100)}`;
    const row = await rowOf(failed('transient', { raw: RAW, errorBody }));
    expect(row?.errorDetail).toBe(`${DETAIL}\n${padding}${KEY_MARK}${CUT_MARK}`);
    expect(holdsPieceOf(row, KEY)).toBe(false);
  });

  test('a null character, which the database refuses, does not cost the row', async () => {
    const row = await rowOf(failed('transient', { errorBody: 'before\u0000after' }));
    expect(row?.response).toMatch(/^before.after$/);
    expect(row?.response).not.toContain('\u0000');
  });
});

describe('a row the database refuses', { timeout: TEST_TIMEOUT_MS }, () => {
  test('is told, and the call and its count stand', async () => {
    const faults: CallFault[] = [];
    const calls = bench.calls(answeringWithoutJob, (fault) => faults.push(fault));
    const point = calls.ofAttempt(claimed);
    expect(await point.call(REQUEST)).toEqual({ kind: 'waits', reason: 'transient' });
    expect(faults).toHaveLength(1);
    expect(faults[0]?.message.startsWith(NOT_WRITTEN)).toBe(true);
    expect(faults[0]?.cause).toHaveProperty('cause.code', FOREIGN_KEY_VIOLATION);
    expect(point.usage()).toMatchObject({ calls: 1 });
  });

  test('is told for a second point of one attempt, whose numbers begin again', async () => {
    const faults: CallFault[] = [];
    const answers = [failed('refusal'), failed('truncated')];
    const call = answering(() => answers.shift() ?? failed('fatal_config'));
    const calls = bench.calls(call, (fault) => faults.push(fault));
    const first = calls.ofAttempt(claimed);
    const second = calls.ofAttempt(claimed);
    expect(await first.call(REQUEST)).toMatchObject({ classified: { errorClass: 'refusal' } });
    expect(await second.call(REQUEST)).toMatchObject({ classified: { errorClass: 'truncated' } });
    expect(await bench.rowsOf(claimed.attemptId)).toMatchObject([{ seq: 1, outcome: 'refusal' }]);
    expect(faults).toHaveLength(1);
    expect(faults[0]?.cause).toHaveProperty('cause.code', UNIQUE_VIOLATION);
  });

  // Plain functions, not vi.fn: a mock follows the promise it returns, which would then count as
  // handled.
  test.each<{ name: string; refuse: () => void }>([
    {
      name: 'throws',
      refuse: () => {
        throw new Error('the journal is closed');
      },
    },
    { name: 'gives a promise that rejects', refuse: () => Promise.reject(new Error('no journal')) },
  ])('leaves the result to its caller when the sink $name', async ({ refuse }) => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      let told = 0;
      const calls = bench.calls(answeringWithoutJob, () => {
        told += 1;
        return refuse();
      });
      expect(await calls.ofAttempt(claimed).call(REQUEST)).toMatchObject({ kind: 'waits' });
      // A rejection nobody handles is told after the turn it was made in.
      await turn();
      expect(told).toBe(1);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
