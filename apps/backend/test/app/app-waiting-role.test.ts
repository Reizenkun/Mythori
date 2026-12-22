import { randomUUIDv7 } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { modelChoices, modelServices } from '@mythori/data/database/index.ts';
import type { MasterKey } from '@mythori/data/keys/index.ts';
import { encryptServiceKey, randomMasterKey } from '@mythori/data/keys/index.ts';
import type { CallFault, ModelCalls, RoleCallResult } from '@mythori/data/model-calls/index.ts';
import { createModelCalls } from '@mythori/data/model-calls/index.ts';
import { KEY_MARK } from '@mythori/data/model-layer/index.ts';
import type { AttemptUsage, JobKind, JobOutcome } from '@mythori/data/queue/index.ts';
import type { TestDatabase } from '@mythori/data/test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '@mythori/data/test-database/index.ts';
import { holdsPieceOf } from '@mythori/data/test-key-pieces/index.ts';
import type { ServiceStub } from '@mythori/data/test-service/index.ts';
import { startServiceStub } from '@mythori/data/test-service/index.ts';
import { RUN_PATH, runSnapshot } from '@mythori/shared/contract/run-api.ts';
import { translationChunkOutput } from '@mythori/shared/schemas/translation.ts';
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest';
import { liveBackend } from './live-backend.ts';
import { addJob } from './progress-jobs.ts';

type LiveBackend = Awaited<ReturnType<typeof liveBackend>>;

// Made up, and shaped like a service's key.
const KEY = 'sk-test-0123456789abcdefghijkl';
const MODEL_ID = 'model-a';
const WORDS = 'The service refuses this request:';

// From the run's start to the hold on the page: the loop's lead and its pass, the claim, the call
// of the service and the hold's write, none of which the test controls.
const HOLD_SHOWN_WAIT_MS = 60_000;
const POLL_MS = 20;
// The answer to the run's start, inside the room the test has beside the wait for the hold.
const START_WAIT_MS = 20_000;
const TEST_TIMEOUT_MS = HOLD_SHOWN_WAIT_MS + 30_000;
// The listener's close and the loop's stop, which passes its loop by after 20 s, and room.
const CLOSING_TIMEOUT_MS = 70_000;

let database: TestDatabase;
let backend: LiveBackend | null = null;
let stub: ServiceStub | null = null;
// What the last chat request was sent with.
let seenAuthorization: string | null = null;

beforeAll(async () => {
  database = await openTestDatabase();
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

afterEach(async () => {
  try {
    await backend?.close();
  } finally {
    await stub?.close();
  }
}, CLOSING_TIMEOUT_MS);

/** A service that refuses every chat request and repeats in its words the key it was sent. */
function startRepeatingService(): Promise<ServiceStub> {
  return startServiceStub({
    apiKey: KEY,
    models: [{ id: MODEL_ID }],
    chat: ({ authorization }) => {
      seenAuthorization = authorization;
      return { kind: 'error', status: 400, message: `${WORDS} ${authorization}` };
    },
  });
}

/** Stores the service with its key, as the program keeps it, and chooses its model for `junior`. */
async function chooseForJunior(baseUrl: string, masterKey: MasterKey): Promise<void> {
  const { db, workspaceId } = database;
  const serviceId = randomUUIDv7();
  const key = encryptServiceKey(masterKey, KEY);
  await db.insert(modelServices).values({
    id: serviceId,
    workspaceId,
    name: 'service',
    kind: 'openai-compatible',
    baseUrl,
    keyCipher: key.cipher,
    keyHint: key.hint,
  });
  await db
    .insert(modelChoices)
    .values({ workspaceId, field: 'junior', serviceId, modelId: MODEL_ID });
}

function outcomeOf(result: RoleCallResult<unknown>, usage: AttemptUsage): JobOutcome {
  switch (result.kind) {
    case 'ok':
      return { kind: 'done', write: async () => undefined, usage };
    case 'waits':
    case 'aborted':
      return { kind: 'handBack', usage };
    case 'failed':
      return { kind: 'failed', errorClass: result.classified.errorClass, usage };
  }
}

/** A kind whose job makes one call of `junior` through the calling point given at that time. */
function callingKind(name: string, pointNow: () => ModelCalls | null): JobKind {
  return {
    name,
    role: 'junior',
    work: async ({ claimed, signal }) => {
      const calls = pointNow();
      if (calls === null) {
        throw new Error('the job began before its calling point was made');
      }
      const attempt = calls.ofAttempt(claimed);
      const result = await attempt.call({
        field: 'junior',
        system: 'Translate each line.',
        user: '1. one',
        schema: translationChunkOutput,
        signal,
      });
      return outcomeOf(result, attempt.usage());
    },
  };
}

async function startRun({ baseUrl, headers }: LiveBackend): Promise<void> {
  const answer = await fetch(`${baseUrl}${RUN_PATH}/start`, {
    method: 'POST',
    headers,
    signal: AbortSignal.timeout(START_WAIT_MS),
  });
  expect(answer.status).toBe(200);
}

/**
 * The text of the run's snapshot once it lists one hold. When it does not in time, the error tells
 * how many the last answer listed and never their text, which may hold the key.
 */
async function untilHoldShown({ baseUrl, headers }: LiveBackend): Promise<string> {
  // One limit for the whole wait: each request and each reading of a body has what is left of it.
  const limit = AbortSignal.timeout(HOLD_SHOWN_WAIT_MS);
  let last = 'no answer came';
  try {
    for (;;) {
      const answer = await fetch(`${baseUrl}${RUN_PATH}`, { headers, signal: limit });
      const text = await answer.text();
      expect(answer.status).toBe(200);
      const { holds } = runSnapshot.parse(JSON.parse(text));
      if (holds.length === 1) {
        return text;
      }
      last = `the last answer listed ${holds.length}`;
      await delay(POLL_MS, undefined, { signal: limit });
    }
  } catch (error) {
    if (!limit.aborted) {
      throw error;
    }
    throw new Error(
      `waited ${HOLD_SHOWN_WAIT_MS} ms for the snapshot to list one waiting role: ${last}`,
    );
  }
}

test("a key the service repeats in its answer comes neither into the role's hold nor out of the run's snapshot", {
  timeout: TEST_TIMEOUT_MS,
}, async () => {
  const masterKey = randomMasterKey();
  const faults: CallFault[] = [];
  stub = await startRepeatingService();
  await chooseForJunior(stub.baseUrl, masterKey);
  const job = await addJob(database, 'scope-1');
  let calls: ModelCalls | null = null;
  const kind = callingKind(job.kind, () => calls);
  const served = await liveBackend(database, {
    kinds: [kind],
    limits: async () => ({ junior: 1 }),
  });
  backend = served;
  calls = createModelCalls({
    db: database.db,
    masterKey,
    hub: served.data.hub,
    onFault: (fault) => {
      faults.push(fault);
    },
  });

  await startRun(served);
  const text = await untilHoldShown(served);

  // Compared to a boolean here and below: a failure prints no key.
  expect(seenAuthorization === `Bearer ${KEY}`).toBe(true);
  const [hold] = runSnapshot.parse(JSON.parse(text)).holds;
  expect({ field: hold?.field, reason: hold?.reason }).toEqual({
    field: 'junior',
    reason: 'fatal_config',
  });
  expect({
    isWordKept: hold?.detail?.includes(WORDS),
    isKeyMarked: hold?.detail?.includes(KEY_MARK),
    isKeyShown: holdsPieceOf(text, KEY),
  }).toEqual({ isWordKept: true, isKeyMarked: true, isKeyShown: false });
  expect(holdsPieceOf(served.journal.join('\n'), KEY)).toBe(false);
  expect(faults.map(({ message }) => message)).toEqual([]);
});
