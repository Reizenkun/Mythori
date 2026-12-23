import { randomUUIDv7 } from 'node:crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { TEST_ROWS_TIMEOUT_MS } from '../../../test-database/index.ts';
import { openServerDatabase } from '../../store/open.ts';
import { users, workspaces } from '../../store/schema/accounts.ts';
import { events } from '../../store/schema/events.ts';
import {
  modelChoices,
  modelServiceModels,
  modelServices,
  roleHolds,
} from '../../store/schema/model-services.ts';
import { settings } from '../../store/schema/settings.ts';
import { jobAttempts, jobs, modelCalls, runs } from '../../store/schema/work.ts';
import type { Database, OpenDatabase } from '../../types/database.ts';
import type { TestServer } from '../../types/test-server.ts';
import {
  CHECK_VIOLATION,
  FOREIGN_KEY_VIOLATION,
  sqlState,
  UNIQUE_VIOLATION,
} from '../sql-state.ts';
import {
  DATABASE_TEST_TIMEOUT_MS,
  removeTemporaryDataFoldersAfter,
} from '../temporary-data-folder.ts';
import { startTestServer } from '../test-server.ts';

// Typed as never: the column's own type would refuse it before the database could.
const NOT_A_WORD = 'not-a-word' as never;
// No row has these.
const MISSING_UUID = randomUUIDv7();
const MISSING_ID = 999_999_999;
// A closed job that still stands on its scope: only a superseded one steps aside.
const CLOSED_STANDING_STATUSES = ['done', 'failed', 'cancelled'] as const;

/** The rows the tests hang their own rows on. */
interface Place {
  userId: string;
  workspaceId: string;
  serviceId: string;
  jobId: number;
  attemptId: string;
}

type Statement = () => PromiseLike<unknown>;

let testServer: TestServer;
let database: OpenDatabase | undefined;
let db: Database;
let place: Place;
let callNumber = 0;

// Each insert below gives only the fields its table requires, and takes others to change.
async function newUser(email: string | null = null): Promise<string> {
  const id = randomUUIDv7();
  await db.insert(users).values({ id, name: '', email });
  return id;
}

function insertWorkspace(values: Partial<typeof workspaces.$inferInsert> = {}) {
  return db
    .insert(workspaces)
    .values({ id: randomUUIDv7(), name: '', ownerId: place.userId, ...values });
}

async function newWorkspace(): Promise<string> {
  const id = randomUUIDv7();
  await insertWorkspace({ id, ownerId: await newUser() });
  return id;
}

function insertService(values: Partial<typeof modelServices.$inferInsert> = {}) {
  const id = randomUUIDv7();
  return db
    .insert(modelServices)
    .values({ id, workspaceId: place.workspaceId, name: '', kind: 'openai', ...values });
}

async function newService(workspaceId: string): Promise<string> {
  const id = randomUUIDv7();
  await insertService({ id, workspaceId });
  return id;
}

function insertListedModel(values: Partial<typeof modelServiceModels.$inferInsert> = {}) {
  const listed = { modelId: 'model', info: {}, listVersion: 1, fetchedAt: new Date() };
  return db.insert(modelServiceModels).values({ serviceId: place.serviceId, ...listed, ...values });
}

function insertChoice(values: Partial<typeof modelChoices.$inferInsert> = {}) {
  return db
    .insert(modelChoices)
    .values({ workspaceId: place.workspaceId, field: 'junior', ...values });
}

function insertHold(values: Partial<typeof roleHolds.$inferInsert> = {}) {
  const hold = { workspaceId: place.workspaceId, field: 'junior', reason: 'reason' } as const;
  return db.insert(roleHolds).values({ ...hold, ...values });
}

function insertRun(values: Partial<typeof runs.$inferInsert> = {}) {
  const run = {
    workspaceId: place.workspaceId,
    state: 'running',
    startedBy: place.userId,
  } as const;
  return db.insert(runs).values({ ...run, ...values });
}

async function newRun(workspaceId: string): Promise<number> {
  const [row] = await insertRun({ workspaceId }).returning({ id: runs.id });
  if (row === undefined) {
    throw new Error('the run was not inserted');
  }
  return row.id;
}

async function newJob(values: Partial<typeof jobs.$inferInsert> = {}): Promise<number> {
  const workspaceId = values.workspaceId ?? place.workspaceId;
  const [row] = await db
    .insert(jobs)
    .values({ kind: 'kind', scope: 'scope', status: 'queued', ...values, workspaceId })
    .returning({ id: jobs.id });
  if (row === undefined) {
    throw new Error('the job was not inserted');
  }
  return row.id;
}

function insertAttempt(values: Partial<typeof jobAttempts.$inferInsert> = {}) {
  const attempt = { jobId: place.jobId, worker: 'worker', status: 'running' } as const;
  return db.insert(jobAttempts).values({ attemptId: randomUUIDv7(), ...attempt, ...values });
}

async function newAttempt(jobId: number): Promise<string> {
  const attemptId = randomUUIDv7();
  await insertAttempt({ attemptId, jobId });
  return attemptId;
}

/** A call of its own number, so that no two calls of an attempt meet on their key by chance. */
function callValues(attemptId: string): typeof modelCalls.$inferInsert {
  callNumber += 1;
  const model = { serviceId: place.serviceId, modelId: 'model' };
  return { attemptId, seq: callNumber, field: 'junior', ...model, outcome: 'ok', ms: 1 };
}

function insertEvent(values: Partial<typeof events.$inferInsert> = {}) {
  const event = { workspaceId: place.workspaceId, channel: 'channel', type: 'type', payload: {} };
  return db.insert(events).values({ ...event, ...values });
}

beforeAll(async () => {
  testServer = await startTestServer();
  database = await openServerDatabase(await testServer.newDatabase(), () => {});
  db = database.db;
  const userId = await newUser();
  const workspaceId = randomUUIDv7();
  await db.insert(workspaces).values({ id: workspaceId, name: '', ownerId: userId });
  // The inserts read the place, so it is filled as its rows are made.
  place = { userId, workspaceId, serviceId: '', jobId: 0, attemptId: '' };
  place.serviceId = await newService(workspaceId);
  place.jobId = await newJob({ kind: 'place' });
  place.attemptId = await newAttempt(place.jobId);
}, DATABASE_TEST_TIMEOUT_MS);

afterAll(async () => {
  await removeTemporaryDataFoldersAfter(...[() => database?.close(), () => testServer?.stop()]);
}, DATABASE_TEST_TIMEOUT_MS);

describe('the smallest row of each table, and the defaults it gives back', () => {
  test('users', async () => {
    const id = randomUUIDv7();
    const [row] = await db.insert(users).values({ id, name: '' }).returning();
    expect(row).toEqual({
      id,
      name: '',
      email: null,
      emailVerified: false,
      image: null,
      createdAt: expect.any(Date),
      updatedAt: expect.any(Date),
    });
  });

  test('workspaces', async () => {
    const [row] = await insertWorkspace().returning();
    const given = { id: expect.any(String), name: '', ownerId: place.userId };
    expect(row).toEqual({ ...given, createdAt: expect.any(Date) });
  });

  test('settings', async () => {
    const values = { scopeType: 'app', key: 'smallest', value: { nested: [1, 'two'] } } as const;
    const [row] = await db.insert(settings).values(values).returning();
    expect(row).toEqual({ ...values, scopeId: '', updatedAt: expect.any(Date) });
  });

  test('model_services, which takes an empty structured mode', async () => {
    const [row] = await insertService().returning();
    expect(row).toEqual({
      id: expect.any(String),
      workspaceId: place.workspaceId,
      name: '',
      kind: 'openai',
      baseUrl: null,
      keyCipher: null,
      keyHint: null,
      headers: {},
      structuredMode: null,
      enabled: true,
      status: 'unchecked',
      statusDetail: null,
      checkedAt: null,
      createdAt: expect.any(Date),
    });
  });

  test('model_service_models', async () => {
    const fetchedAt = new Date();
    const values = { modelId: 'smallest', info: { context: 1000 }, fetchedAt };
    const [row] = await insertListedModel(values).returning();
    expect(row).toEqual({ ...values, serviceId: place.serviceId, listVersion: 1 });
  });

  test('model_choices', async () => {
    const [row] = await insertChoice({ field: 'strong' }).returning();
    const given = { workspaceId: place.workspaceId, field: 'strong' };
    expect(row).toEqual({ ...given, serviceId: null, modelId: null, params: {}, generation: 0 });
  });

  test('role_holds', async () => {
    const [row] = await insertHold({ field: 'strong' }).returning();
    const given = { workspaceId: place.workspaceId, field: 'strong', reason: 'reason' };
    expect(row).toEqual({ ...given, detail: null, since: expect.any(Date), retryAt: null });
  });

  test('runs', async () => {
    const [row] = await insertRun().returning();
    expect(row).toEqual({
      id: expect.any(Number),
      workspaceId: place.workspaceId,
      projectId: null,
      state: 'running',
      scope: null,
      startedBy: place.userId,
      startedAt: expect.any(Date),
      endedAt: null,
      report: null,
    });
  });

  test('jobs', async () => {
    const values = { workspaceId: place.workspaceId, kind: 'smallest', scope: 'scope' };
    const [row] = await db
      .insert(jobs)
      .values({ ...values, status: 'queued' })
      .returning();
    expect(row).toEqual({
      ...values,
      id: expect.any(Number),
      projectId: null,
      runId: null,
      priority: 100,
      status: 'queued',
      attemptId: null,
      leaseUntil: null,
      attempts: 0,
      workerDeaths: 0,
      errorClass: null,
      closedReason: null,
      basis: null,
      checkpoint: null,
      parentId: null,
      runAgain: false,
      runAgainBasis: null,
      costUsd: 0,
      createdAt: expect.any(Date),
      finishedAt: null,
    });
  });

  test('job_attempts, whose counts and cost stay empty until recorded', async () => {
    const [row] = await insertAttempt().returning();
    expect(row).toEqual({
      attemptId: expect.any(String),
      jobId: place.jobId,
      worker: 'worker',
      status: 'running',
      errorClass: null,
      serviceId: null,
      modelId: null,
      inputTokens: null,
      cachedInputTokens: null,
      outputTokens: null,
      costUsd: null,
      calls: null,
      unreadable: null,
      repaired: null,
      startedAt: expect.any(Date),
      endedAt: null,
    });
  });

  test('model_calls, whose time the database fills', async () => {
    const values = callValues(place.attemptId);
    const [row] = await db.insert(modelCalls).values(values).returning();
    expect(row).toEqual({
      ...values,
      id: expect.any(Number),
      repaired: false,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      response: null,
      errorDetail: null,
      createdAt: expect.any(Date),
    });
  });

  test('events', async () => {
    const payload = { nested: [1, 'two'] };
    const [row] = await insertEvent({ payload }).returning();
    const given = { workspaceId: place.workspaceId, channel: 'channel', type: 'type', payload };
    expect(row).toEqual({ ...given, id: expect.any(Number), createdAt: expect.any(Date) });
  });
});

describe('a word outside its list is refused', () => {
  const setting = { key: 'refused', value: 1 };

  test.each<[string, Statement]>([
    [
      'settings.scope_type',
      () => db.insert(settings).values({ ...setting, scopeType: NOT_A_WORD, scopeId: 'id' }),
    ],
    [
      'settings: a setting of the whole program with an id',
      () => db.insert(settings).values({ ...setting, scopeType: 'app', scopeId: 'id' }),
    ],
    [
      'settings: a setting of a user without one',
      () => db.insert(settings).values({ ...setting, scopeType: 'user' }),
    ],
    ['model_services.kind', () => insertService({ kind: NOT_A_WORD })],
    ['model_services.structured_mode', () => insertService({ structuredMode: NOT_A_WORD })],
    ['model_services.status', () => insertService({ status: NOT_A_WORD })],
    ['model_choices.field', () => insertChoice({ field: NOT_A_WORD })],
    ['role_holds.field', () => insertHold({ field: NOT_A_WORD })],
    ['runs.state', () => insertRun({ state: NOT_A_WORD })],
    ['jobs.status', () => newJob({ kind: 'refused', status: NOT_A_WORD })],
    ['job_attempts.status', () => insertAttempt({ status: NOT_A_WORD })],
    [
      'model_calls.field',
      () => db.insert(modelCalls).values({ ...callValues(place.attemptId), field: NOT_A_WORD }),
    ],
  ])('%s', async (_name, statement) => {
    expect(await sqlState(statement())).toBe(CHECK_VIOLATION);
  });
});

describe('a key is held by one row', () => {
  test('settings: the same scope and key, while another scope takes the same key', async () => {
    const values = {
      scopeType: 'workspace',
      scopeId: place.workspaceId,
      key: 'once',
      value: 1,
    } as const;
    const otherScope = { ...values, scopeType: 'user', scopeId: place.userId } as const;
    expect(await sqlState(db.insert(settings).values(values))).toBe('ok');
    expect(await sqlState(db.insert(settings).values(values))).toBe(UNIQUE_VIOLATION);
    expect(await sqlState(db.insert(settings).values(otherScope))).toBe('ok');
  });

  test.each<[string, Statement]>([
    ['model_service_models', () => insertListedModel({ modelId: 'once' })],
    ['model_choices', () => insertChoice({ field: 'middle' })],
    ['role_holds', () => insertHold({ field: 'middle' })],
  ])('%s', async (_name, statement) => {
    expect(await sqlState(statement())).toBe('ok');
    expect(await sqlState(statement())).toBe(UNIQUE_VIOLATION);
  });

  test('model_calls: the same attempt and number', async () => {
    const values = callValues(place.attemptId);
    expect(await sqlState(db.insert(modelCalls).values(values))).toBe('ok');
    expect(await sqlState(db.insert(modelCalls).values(values))).toBe(UNIQUE_VIOLATION);
  });

  test('users: the same email, while two users have none', async () => {
    expect(await sqlState(newUser('one@example.com'))).toBe('ok');
    expect(await sqlState(newUser('one@example.com'))).toBe(UNIQUE_VIOLATION);
    expect(await sqlState(newUser())).toBe('ok');
    expect(await sqlState(newUser())).toBe('ok');
  });
});

describe('a row that names a row that is not there is refused', () => {
  test.each<[string, Statement]>([
    ['workspaces.owner_id', () => insertWorkspace({ ownerId: MISSING_UUID })],
    ['model_services.workspace_id', () => insertService({ workspaceId: MISSING_UUID })],
    ['model_choices.workspace_id', () => insertChoice({ workspaceId: MISSING_UUID })],
    ['role_holds.workspace_id', () => insertHold({ workspaceId: MISSING_UUID })],
    ['runs.workspace_id', () => insertRun({ workspaceId: MISSING_UUID })],
    ['jobs.workspace_id', () => newJob({ workspaceId: MISSING_UUID })],
    ['events.workspace_id', () => insertEvent({ workspaceId: MISSING_UUID })],
    ['runs.started_by', () => insertRun({ startedBy: MISSING_UUID })],
    ['jobs.run_id', () => newJob({ kind: 'missing run', runId: MISSING_ID })],
    ['jobs.parent_id', () => newJob({ kind: 'missing parent', parentId: MISSING_ID })],
    [
      'model_choices.service_id',
      () => insertChoice({ field: 'uncensored', serviceId: MISSING_UUID }),
    ],
  ])('%s', async (_name, statement) => {
    expect(await sqlState(statement())).toBe(FOREIGN_KEY_VIOLATION);
  });
});

describe('a row stays inside its workspace', () => {
  test("a choice is refused another workspace's service, and takes its own or none", async () => {
    const workspaceId = await newWorkspace();
    const otherService = await newService(await newWorkspace());
    const ownService = await newService(workspaceId);
    const otherChoice = insertChoice({ workspaceId, serviceId: otherService });
    expect(await sqlState(otherChoice)).toBe(FOREIGN_KEY_VIOLATION);
    expect(await sqlState(insertChoice({ workspaceId, serviceId: ownService }))).toBe('ok');
    expect(await sqlState(insertChoice({ workspaceId, field: 'middle' }))).toBe('ok');
  });

  test('a chosen service cannot be moved to another workspace', async () => {
    const workspaceId = await newWorkspace();
    const serviceId = await newService(workspaceId);
    await insertChoice({ workspaceId, serviceId });
    const otherWorkspace = await newWorkspace();
    const move = db
      .update(modelServices)
      .set({ workspaceId: otherWorkspace })
      .where(eq(modelServices.id, serviceId));
    expect(await sqlState(move)).toBe(FOREIGN_KEY_VIOLATION);
  });

  test("a job is refused another workspace's run, and takes its own or none", async () => {
    const workspaceId = await newWorkspace();
    const otherRun = await newRun(await newWorkspace());
    const ownRun = await newRun(workspaceId);
    const otherRunJob = newJob({ workspaceId, kind: 'other run', runId: otherRun });
    expect(await sqlState(otherRunJob)).toBe(FOREIGN_KEY_VIOLATION);
    expect(await sqlState(newJob({ workspaceId, kind: 'own run', runId: ownRun }))).toBe('ok');
    expect(await sqlState(newJob({ workspaceId, kind: 'no run' }))).toBe('ok');
  });
});

describe('deletes', () => {
  test('a job takes its attempts and their calls with it', async () => {
    const jobId = await newJob({ kind: 'deleted' });
    const attemptId = await newAttempt(jobId);
    await db.insert(modelCalls).values(callValues(attemptId));
    await db.delete(jobs).where(eq(jobs.id, jobId));
    expect(await db.$count(jobAttempts, eq(jobAttempts.jobId, jobId))).toBe(0);
    expect(await db.$count(modelCalls, eq(modelCalls.attemptId, attemptId))).toBe(0);
  });

  test('a service takes its model list with it', async () => {
    const serviceId = await newService(place.workspaceId);
    await insertListedModel({ serviceId });
    await db.delete(modelServices).where(eq(modelServices.id, serviceId));
    const listed = await db.$count(modelServiceModels, eq(modelServiceModels.serviceId, serviceId));
    expect(listed).toBe(0);
  });

  test('a chosen service is refused until the choice is cleared', async () => {
    const workspaceId = await newWorkspace();
    const serviceId = await newService(workspaceId);
    await insertChoice({ workspaceId, serviceId, modelId: 'model' });
    const deleteService = () => db.delete(modelServices).where(eq(modelServices.id, serviceId));
    expect(await sqlState(deleteService())).toBe(FOREIGN_KEY_VIOLATION);
    const choice = eq(modelChoices.workspaceId, workspaceId);
    await db.update(modelChoices).set({ serviceId: null, modelId: null }).where(choice);
    expect(await sqlState(deleteService())).toBe('ok');
  });

  test('a split job is refused while its half exists, and goes with it in one statement', async () => {
    const parentId = await newJob({ kind: 'split', status: 'superseded' });
    const halfId = await newJob({ kind: 'split', scope: 'half', parentId });
    const parentAlone = db.delete(jobs).where(eq(jobs.id, parentId));
    expect(await sqlState(parentAlone)).toBe(FOREIGN_KEY_VIOLATION);
    const both = db.delete(jobs).where(inArray(jobs.id, [parentId, halfId]));
    expect(await sqlState(both)).toBe('ok');
  });
});

describe('one standing job per scope', () => {
  let workspaceId: string;

  function addJob(values: Partial<typeof jobs.$inferInsert> = {}): Promise<string> {
    return sqlState(newJob({ workspaceId, ...values }));
  }

  beforeAll(async () => {
    workspaceId = await newWorkspace();
  }, TEST_ROWS_TIMEOUT_MS);

  test('refuses a second queued job with an empty project', async () => {
    expect(await addJob({ kind: 'empty project' })).toBe('ok');
    expect(await addJob({ kind: 'empty project' })).toBe(UNIQUE_VIOLATION);
  });

  test('refuses a running job beside a queued one', async () => {
    expect(await addJob({ kind: 'running beside' })).toBe('ok');
    expect(await addJob({ kind: 'running beside', status: 'running' })).toBe(UNIQUE_VIOLATION);
  });

  test('refuses the same project twice', async () => {
    const projectId = randomUUIDv7();
    expect(await addJob({ kind: 'same project', projectId })).toBe('ok');
    expect(await addJob({ kind: 'same project', projectId })).toBe(UNIQUE_VIOLATION);
  });

  test('takes another project, another kind, another scope and another workspace', async () => {
    expect(await addJob({ kind: 'beside' })).toBe('ok');
    expect(await addJob({ kind: 'beside', projectId: randomUUIDv7() })).toBe('ok');
    expect(await addJob({ kind: 'beside, another kind' })).toBe('ok');
    expect(await addJob({ kind: 'beside', scope: 'another scope' })).toBe('ok');
    const otherWorkspace = await newWorkspace();
    expect(await sqlState(newJob({ kind: 'beside', workspaceId: otherWorkspace }))).toBe('ok');
  });

  test.each(CLOSED_STANDING_STATUSES)('refuses a new job beside a %s one', async (status) => {
    const kind = `after ${status}`;
    expect(await addJob({ kind, status })).toBe('ok');
    expect(await addJob({ kind })).toBe(UNIQUE_VIOLATION);
  });

  test('takes a new job beside a superseded one', async () => {
    expect(await addJob({ kind: 'after superseded', status: 'superseded' })).toBe('ok');
    expect(await addJob({ kind: 'after superseded' })).toBe('ok');
  });

  test('refuses two done jobs on one scope, and takes two superseded ones', async () => {
    expect(await addJob({ kind: 'done twice', status: 'done' })).toBe('ok');
    expect(await addJob({ kind: 'done twice', status: 'done' })).toBe(UNIQUE_VIOLATION);
    expect(await addJob({ kind: 'superseded twice', status: 'superseded' })).toBe('ok');
    expect(await addJob({ kind: 'superseded twice', status: 'superseded' })).toBe('ok');
  });

  test('refuses a superseded job set back to done beside a standing one', async () => {
    const supersededId = await newJob({ workspaceId, kind: 'set back', status: 'superseded' });
    expect(await addJob({ kind: 'set back' })).toBe('ok');
    const setBack = db.update(jobs).set({ status: 'done' }).where(eq(jobs.id, supersededId));
    expect(await sqlState(setBack)).toBe(UNIQUE_VIOLATION);
  });

  test('an insert that does nothing on a conflict adds no row', async () => {
    const values = { workspaceId, kind: 'conflict', scope: 'scope', status: 'queued' } as const;
    await db.insert(jobs).values(values);
    await db.insert(jobs).values(values).onConflictDoNothing();
    const sameScope = sql`${jobs.workspaceId} = ${workspaceId} and ${jobs.kind} = 'conflict'`;
    expect(await db.$count(jobs, sameScope)).toBe(1);
  });
});

describe('costs', () => {
  test('a sum is exact in the database, and each cost is a number in code', async () => {
    const attemptId = await newAttempt(place.jobId);
    await db.insert(modelCalls).values({ ...callValues(attemptId), costUsd: 0.1 });
    await db.insert(modelCalls).values({ ...callValues(attemptId), costUsd: 0.2 });
    const ofAttempt = eq(modelCalls.attemptId, attemptId);
    const total = sql<string>`sum(${modelCalls.costUsd})::text`;
    const [sum] = await db.select({ total }).from(modelCalls).where(ofAttempt);
    expect(sum?.total).toBe('0.3');
    const costs = await db
      .select({ costUsd: modelCalls.costUsd })
      .from(modelCalls)
      .where(ofAttempt)
      .orderBy(modelCalls.seq);
    expect(costs).toEqual([{ costUsd: 0.1 }, { costUsd: 0.2 }]);
  });

  test('an attempt takes its cost and its counts later, by an update', async () => {
    const attemptId = await newAttempt(place.jobId);
    const spent = {
      inputTokens: 100,
      cachedInputTokens: 20,
      outputTokens: 50,
      costUsd: 0.25,
      calls: 2,
      unreadable: 1,
      repaired: 1,
    };
    const [row] = await db
      .update(jobAttempts)
      .set(spent)
      .where(eq(jobAttempts.attemptId, attemptId))
      .returning();
    expect(row).toMatchObject(spent);
  });
});
