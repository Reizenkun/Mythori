import { setTimeout as delay } from 'node:timers/promises';
import { events, roleHolds } from '@mythori/data/database/index.ts';
import type { TestDatabase } from '@mythori/data/test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '@mythori/data/test-database/index.ts';
import { startServiceStub } from '@mythori/data/test-service/index.ts';
import { RUN_PATH, runSnapshot } from '@mythori/shared/contract/run-api.ts';
import { eventKinds, WORK_CHANNEL } from '@mythori/shared/schemas/events.ts';
import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import type { ModelService } from '@mythori/shared/types/model-services.ts';
import { and, desc, eq, gt } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { liveBackend } from './live-backend.ts';

// A save of a role's settings, or a check of its service that passes, over the program's own
// routes: the hold is gone from the run's snapshot with the answer, and the event of it reaches
// the database after.

const SERVICES = '/api/model-services';
const CHOICES = '/api/model-choices';
// The rows of a save ask no service: these addresses are only stored. The row of the check asks a
// stub of its own.
const FIRST_ADDRESS = 'http://127.0.0.1:9/v1';
const SECOND_ADDRESS = 'http://127.0.0.1:10/v1';
// Shaped like a service's key.
const KEY = 'sk-test-0123456789abcdefghijkl';

const HOUR_MS = 3_600_000;
/** How long the requests of one test may take together: seconds each, on a loaded machine. */
const REQUESTS_LIMIT_MS = 30_000;
/** The check may ask the service for as long. */
const CHECK_ASKS_LIMIT_MS = 20_000;
/** How long an event may take to be stored after the answer to its save. */
const EVENT_SHOWN_WAIT_MS = 30_000;
const EVENT_POLL_MS = 20;
/** Longer than both, so that a wait that ran out says what it waited for. */
const TEST_TIMEOUT_MS = REQUESTS_LIMIT_MS + EVENT_SHOWN_WAIT_MS + 20_000;

let database: TestDatabase;
let backend: Awaited<ReturnType<typeof liveBackend>>;

beforeAll(async () => {
  database = await openTestDatabase();
  backend = await liveBackend(database);
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await backend?.close();
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS + TEST_TIMEOUT_MS);

afterEach(() => {
  expect(backend.journal.splice(0)).toEqual([]);
});

/** Asks the backend within the time one test's requests have left; any answer but 200 is an error. */
type Ask = (method: string, path: string, body?: unknown) => Promise<unknown>;

function asker(limitMs = REQUESTS_LIMIT_MS): Ask {
  const deadline = performance.now() + limitMs;
  return async (method, path, body) => {
    const left = Math.max(1, Math.ceil(deadline - performance.now()));
    const answer = await fetch(`${backend.baseUrl}${path}`, {
      method,
      headers: { ...backend.headers, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(left),
    });
    const text = await answer.text();
    if (answer.status !== 200) {
      throw new Error(`${method} ${path} answered ${answer.status}: ${text}`);
    }
    return JSON.parse(text);
  };
}

async function aService(ask: Ask, baseUrl = FIRST_ADDRESS): Promise<string> {
  const service = { name: 'service', kind: 'openai-compatible', baseUrl };
  return ((await ask('POST', SERVICES, { ...service, apiKey: KEY })) as ModelService).id;
}

/** A hold of the field whose time to try again is an hour ahead. */
async function aHold(field: ModelField): Promise<void> {
  const retryAt = new Date(Date.now() + HOUR_MS);
  const hold = { workspaceId: database.workspaceId, field, reason: 'fatal_config', retryAt };
  await database.db.insert(roleHolds).values(hold);
}

async function waitingFields(ask: Ask): Promise<ModelField[]> {
  return runSnapshot.parse(await ask('GET', RUN_PATH)).holds.map((hold) => hold.field);
}

/** The id of the newest stored event, 0 when there is none. */
async function newestEvent(): Promise<number> {
  const [row] = await database.db
    .select({ id: events.id })
    .from(events)
    .orderBy(desc(events.id))
    .limit(1);
  return row?.id ?? 0;
}

/** Resolves once a `role.released` of the field newer than that event is stored. */
async function untilReleased(field: ModelField, after: number): Promise<void> {
  const deadline = performance.now() + EVENT_SHOWN_WAIT_MS;
  for (;;) {
    const rows = await database.db
      .select()
      .from(events)
      .where(
        and(
          eq(events.workspaceId, database.workspaceId),
          eq(events.channel, WORK_CHANNEL),
          eq(events.type, 'role.released'),
          gt(events.id, after),
        ),
      );
    const fields = rows.map((row) => eventKinds['role.released'].payload.parse(row.payload).field);
    if (fields.includes(field)) {
      return;
    }
    if (performance.now() >= deadline) {
      throw new Error(`no role.released of ${field} was stored within ${EVENT_SHOWN_WAIT_MS} ms`);
    }
    await delay(EVENT_POLL_MS);
  }
}

describe('a role that waits', { timeout: TEST_TIMEOUT_MS }, () => {
  test('waits no longer once its service has a new address and key, and an event tells it', async () => {
    const ask = asker();
    const serviceId = await aService(ask);
    await ask('PUT', `${CHOICES}/strong`, { serviceId, modelId: 'model-a', params: {} });
    await aHold('strong');
    expect(await waitingFields(ask)).toEqual(['strong']);
    const before = await newestEvent();
    await ask('PATCH', `${SERVICES}/${serviceId}`, { baseUrl: SECOND_ADDRESS, apiKey: KEY });
    expect(await waitingFields(ask)).toEqual([]);
    await untilReleased('strong', before);
  });

  test('waits no longer once its model choice is saved, and an event tells it', async () => {
    const ask = asker();
    const serviceId = await aService(ask);
    await aHold('middle');
    expect(await waitingFields(ask)).toEqual(['middle']);
    const before = await newestEvent();
    await ask('PUT', `${CHOICES}/middle`, { serviceId, modelId: 'model-a', params: {} });
    expect(await waitingFields(ask)).toEqual([]);
    await untilReleased('middle', before);
  });

  test('waits no longer once a check of its service passes, and an event tells it', {
    timeout: TEST_TIMEOUT_MS + CHECK_ASKS_LIMIT_MS,
  }, async () => {
    const stub = await startServiceStub({ apiKey: KEY, models: [{ id: 'model-a' }] });
    try {
      const ask = asker(REQUESTS_LIMIT_MS + CHECK_ASKS_LIMIT_MS);
      const serviceId = await aService(ask, stub.baseUrl);
      await ask('PUT', `${CHOICES}/junior`, { serviceId, modelId: 'model-a', params: {} });
      await aHold('junior');
      expect(await waitingFields(ask)).toEqual(['junior']);
      const before = await newestEvent();
      const checked = await ask('POST', `${SERVICES}/${serviceId}/check`);
      expect(checked).toMatchObject({ status: 'ok' });
      expect(await waitingFields(ask)).toEqual([]);
      await untilReleased('junior', before);
    } finally {
      await stub.close();
    }
  });
});
