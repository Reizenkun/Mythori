import { RUN_NONE, RUN_PATH, runSnapshot } from '@mythori/shared/contract/run-api.ts';
import { WORK_CHANNEL } from '@mythori/shared/schemas/events.ts';
import type { RunAction, RunSnapshot, RunState } from '@mythori/shared/types/runs.ts';
import { asc, eq, sql } from 'drizzle-orm';
import { type AnyElysia, Elysia } from 'elysia';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../database/index.ts';
import { events, roleHolds, runs } from '../../database/index.ts';
import type { EventStore } from '../../events/index.ts';
import { createEventStore, EventHub } from '../../events/index.ts';
import { invalidRequestAnswer } from '../../invalid-request/index.ts';
import { TEST_DATABASE_TIMEOUT_MS } from '../../test-database/index.ts';
import { unexpectedErrorAnswer } from '../../unexpected-error/index.ts';
import { runsRoutes } from '../routes.ts';
import { createRunControl } from '../tools/run-control.ts';
import type { Run, RunsAccess } from '../types/runs.ts';
import type { RunsDatabase } from '../types/runs-database.ts';
import { closeRunsDatabase, emptyRuns, openRunsDatabase } from './runs-database.ts';

// A few requests and queries: milliseconds on a quiet machine, seconds under the load of a full run.
const ROUTE_TEST_TIMEOUT_MS = 60_000;

const NO_LIVE_RUN = { status: 409, body: { error: { code: RUN_NONE } } };
const UNEXPECTED = { status: 500, body: { error: { code: 'server.unexpected' } } };

let database: RunsDatabase;
let db: Database;
let store: EventStore;
let access: RunsAccess;
let journal: string[];

beforeAll(async () => {
  database = await openRunsDatabase();
  db = database.db;
  store = createEventStore(db);
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeRunsDatabase, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  await emptyRuns(db);
  await db.execute(sql`truncate ${events} restart identity`);
  access = accessOver(store);
  journal = [];
}, TEST_DATABASE_TIMEOUT_MS);

/** What the routes serve the test database's own workspace from, its events kept by the store. */
function accessOver(eventStore: EventStore): RunsAccess {
  const { workspaceId, userId } = database;
  const hub = new EventHub(eventStore);
  return { db, control: createRunControl({ db, hub }), hub, workspaceId, userId };
}

/** The routes behind the hooks the backend puts before them. */
function appOver(served: RunsAccess): AnyElysia {
  return new Elysia()
    .use(unexpectedErrorAnswer((text) => void journal.push(text)))
    .use(invalidRequestAnswer())
    .use(runsRoutes(() => served));
}

interface Answer {
  status: number;
  body: unknown;
}

async function send(method: string, path: string, served: RunsAccess = access): Promise<Answer> {
  const response = await appOver(served).handle(new Request(`http://localhost${path}`, { method }));
  return { status: response.status, body: await response.json() };
}

function post(action: string, served?: RunsAccess): Promise<Answer> {
  return send('POST', `${RUN_PATH}/${action}`, served);
}

async function snapshot(served?: RunsAccess): Promise<RunSnapshot> {
  const answer = await send('GET', RUN_PATH, served);
  expect(answer.status).toBe(200);
  return answer.body as RunSnapshot;
}

/** Every run of the database, the oldest first. */
function runRows(): Promise<Run[]> {
  return db.select().from(runs).orderBy(asc(runs.id));
}

/** The workspace's one run, brought to the state. */
async function runAt(state: RunState): Promise<Run> {
  const { control, workspaceId, userId } = access;
  const run = await control.start({ workspaceId, startedBy: userId });
  await db.update(runs).set({ state }).where(eq(runs.id, run.id));
  return { ...run, state };
}

describe('POST /api/run/:action', { timeout: ROUTE_TEST_TIMEOUT_MS }, () => {
  // Every action from every state a workspace's run can stand at: this table and the four tests after it.
  test.each<{ before: RunState; action: RunAction; after: RunState }>([
    { before: 'running', action: 'start', after: 'running' },
    { before: 'running', action: 'pause', after: 'paused' },
    { before: 'running', action: 'resume', after: 'running' },
    { before: 'running', action: 'stop', after: 'stopping' },
    { before: 'paused', action: 'start', after: 'paused' },
    { before: 'paused', action: 'pause', after: 'paused' },
    { before: 'paused', action: 'resume', after: 'running' },
    { before: 'paused', action: 'stop', after: 'stopping' },
    { before: 'stopping', action: 'start', after: 'stopping' },
    { before: 'stopping', action: 'pause', after: 'stopping' },
    { before: 'stopping', action: 'resume', after: 'stopping' },
    { before: 'stopping', action: 'stop', after: 'stopping' },
  ])('$action answers a $before run with $after, the same run', async (row) => {
    const run = await runAt(row.before);
    const answer = await post(row.action);
    expect(answer).toEqual({ status: 200, body: { runId: run.id, state: row.after } });
    expect(await runRows()).toEqual([{ ...run, state: row.after }]);
  });

  test('start makes the first run of a workspace', async () => {
    const answer = await post('start');
    expect(answer).toEqual({ status: 200, body: { runId: 1, state: 'running' } });
    const { workspaceId, userId } = database;
    expect(await runRows()).toMatchObject([
      { id: 1, workspaceId, startedBy: userId, state: 'running' },
    ]);
  });

  test('start makes a new run once the last one has ended', async () => {
    const ended = await runAt('ended');
    const answer = await post('start');
    expect(answer).toEqual({ status: 200, body: { runId: ended.id + 1, state: 'running' } });
    expect(await runRows()).toMatchObject([
      { id: ended.id, state: 'ended' },
      { id: ended.id + 1, state: 'running' },
    ]);
  });

  test.each(['pause', 'resume', 'stop'])('%s is refused before the first run', async (action) => {
    expect(await post(action)).toEqual(NO_LIVE_RUN);
    expect(await runRows()).toEqual([]);
  });

  test.each(['pause', 'resume', 'stop'])('%s is refused once the run has ended', async (action) => {
    const ended = await runAt('ended');
    expect(await post(action)).toEqual(NO_LIVE_RUN);
    expect(await runRows()).toEqual([ended]);
  });

  test('an action there is not is refused as an invalid request', async () => {
    const answer = await post('end');
    expect(answer.status).toBe(422);
    expect(answer.body).toMatchObject({ error: { code: 'request.invalid', on: 'params' } });
    expect(await runRows()).toEqual([]);
  });

  test('a change whose event is not stored answers 500, and the snapshot shows it', async () => {
    const refused = 'the events could not be written';
    const failing = accessOver({ ...store, insert: () => Promise.reject(new Error(refused)) });
    expect(await post('start', failing)).toEqual(UNEXPECTED);
    expect(journal).toEqual([expect.stringContaining(refused)]);
    expect(await snapshot()).toMatchObject({ lastEventId: 0, run: { state: 'running' } });
  });
});

describe('GET /api/run', { timeout: ROUTE_TEST_TIMEOUT_MS }, () => {
  test('answers a workspace that never had a run', async () => {
    expect(await snapshot()).toEqual({ lastEventId: 0, run: null, jobsAtWork: [], holds: [] });
  });

  test('answers the run with the id of the newest event', async () => {
    await post('start');
    await post('pause');
    expect(await snapshot()).toMatchObject({ lastEventId: 2, run: { id: 1, state: 'paused' } });
  });

  test('answers the waiting roles with the id of the event that told of one', async () => {
    const { workspaceId } = database;
    const hold = { field: 'junior', reason: 'transient' } as const;
    await db.insert(roleHolds).values({ workspaceId, ...hold });
    await access.hub.publish({
      workspaceId,
      channel: WORK_CHANNEL,
      type: 'role.hold',
      payload: hold,
    });
    const answer = await snapshot();
    expect(answer).toMatchObject({ lastEventId: 1, holds: [hold] });
    expect(runSnapshot.parse(answer)).toEqual(answer);
  });

  test('names no event newer than its reading of the run', async () => {
    const { control, workspaceId, userId } = access;
    const bounds: EventStore['bounds'] = async () => {
      const earlier = await store.bounds();
      await control.start({ workspaceId, startedBy: userId });
      return earlier;
    };
    const answer = await snapshot(accessOver({ ...store, bounds }));
    expect(answer).toMatchObject({ lastEventId: 0, run: { id: 1, state: 'running' } });
    expect((await store.bounds())?.newest).toBe(1);
  });

  test('is of the workspace named at the call, though the access changes meanwhile', async () => {
    await post('start');
    const bounds: EventStore['bounds'] = async () => {
      const read = await store.bounds();
      changing.workspaceId = database.otherWorkspaceId;
      return read;
    };
    const changing = accessOver({ ...store, bounds });
    expect(await snapshot(changing)).toMatchObject({ run: { id: 1 } });
  });

  test('an ended run whose stored report does not read answers 500, and the journal names the run', async () => {
    const run = await runAt('ended');
    await db
      .update(runs)
      .set({ report: { jobs: 'many' } })
      .where(eq(runs.id, run.id));
    expect(await send('GET', RUN_PATH)).toEqual(UNEXPECTED);
    expect(journal).toEqual([
      expect.stringContaining(`the stored report of run ${run.id} does not read`),
    ]);
  });
});
