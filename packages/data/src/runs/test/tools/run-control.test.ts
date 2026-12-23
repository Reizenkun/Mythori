import { randomUUIDv7 } from 'node:crypto';
import { WORK_CHANNEL } from '@mythori/shared/schemas/events.ts';
import type { RunState } from '@mythori/shared/types/runs.ts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { runs } from '../../../database/index.ts';
import type { EventStore, NewEvent } from '../../../events/index.ts';
import { EventHub } from '../../../events/index.ts';
import {
  HELD_TEST_TIMEOUT_MS,
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../test-database/index.ts';
import { EndNotAnnouncedError } from '../../tools/end-not-announced.ts';
import { createRunControl } from '../../tools/run-control.ts';
import type { NewRun, Run, RunControl } from '../../types/runs.ts';
import type { RunsDatabase } from '../../types/runs-database.ts';
import {
  closeRunsDatabase,
  emptyRuns,
  failingHub,
  heldWorkspace,
  openRunsDatabase,
  recordingHub,
} from '../runs-database.ts';

const START_MS = 1_000_000;
const STARTS_AT_ONCE = 8;
/** PostgreSQL's code for a lock that could not be had within the time allowed. */
const LOCK_NOT_AVAILABLE = '55P03';
// Not the runs' own limit: one shortened by mistake would move the tests' bound with it.
const ROW_WAIT_MS = 5000;

let database: RunsDatabase;
let db: Database;
let clock: number;
let published: NewEvent[];
let control: RunControl;

beforeAll(async () => {
  database = await openRunsDatabase();
  db = database.db;
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(closeRunsDatabase, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  await emptyRuns(db);
  clock = START_MS;
  const recording = recordingHub();
  published = recording.published;
  control = createRunControl({ db, hub: recording.hub, now: () => clock });
}, TEST_ROWS_TIMEOUT_MS);

/** A run of the test database's own workspace, started by its user. */
function ownRun(): NewRun {
  return { workspaceId: database.workspaceId, startedBy: database.userId };
}

/** The event the control announces a run's new state with. */
function stateEvent(run: Run, state: RunState): NewEvent {
  return {
    workspaceId: run.workspaceId,
    channel: WORK_CHANNEL,
    type: 'run.state',
    payload: { runId: run.id, state },
  };
}

async function runRow(id: number): Promise<Run> {
  const [row] = await db.select().from(runs).where(eq(runs.id, id));
  if (row === undefined) {
    throw new Error(`there is no run ${id}`);
  }
  return row;
}

/** A hub over the store that refuses the events of the type with the error, and passes the rest on. */
function refusingHub(store: EventStore, type: string, error: Error): EventHub {
  return new EventHub({
    ...store,
    insert: (event) => (event.type === type ? Promise.reject(error) : store.insert(event)),
  });
}

/** Writes the state on the run's row itself, past the control. */
async function setState(id: number, state: RunState): Promise<void> {
  await db.update(runs).set({ state }).where(eq(runs.id, id));
}

describe('start', () => {
  test('makes a running run and announces it', async () => {
    const run = await control.start(ownRun());
    expect(await runRow(run.id)).toEqual({
      id: run.id,
      workspaceId: database.workspaceId,
      projectId: null,
      state: 'running',
      scope: null,
      startedBy: database.userId,
      startedAt: new Date(START_MS),
      endedAt: null,
      report: null,
    });
    expect(run).toEqual(await runRow(run.id));
    expect(published).toEqual([stateEvent(run, 'running')]);
  });

  test.each<RunState>(['running', 'paused', 'stopping'])(
    'a second start returns the %s run unchanged, with no event',
    async (state) => {
      const first = await control.start(ownRun());
      await setState(first.id, state);
      const before = await runRow(first.id);
      const second = await control.start(ownRun());
      expect(second).toEqual(before);
      expect(await db.$count(runs)).toBe(1);
      expect(published).toEqual([stateEvent(first, 'running')]);
    },
  );

  test('eight starts at once make one run, and each of them returns it', async () => {
    const starts = Array.from({ length: STARTS_AT_ONCE }, () => control.start(ownRun()));
    const started = await Promise.all(starts);
    const rows = await db.select().from(runs);
    expect(rows).toHaveLength(1);
    const ids = started.map((run) => run.id);
    expect(ids).toEqual(ids.map(() => rows[0]?.id));
    expect(published).toHaveLength(1);
  });

  test('a start in another workspace makes that workspace a run of its own', async () => {
    const own = await control.start(ownRun());
    const workspaceId = database.otherWorkspaceId;
    const other = await control.start({ workspaceId, startedBy: database.userId });
    expect(other.id).not.toBe(own.id);
    expect(other).toMatchObject({ workspaceId, state: 'running' });
    expect(await control.liveOf(database.workspaceId)).toEqual(own);
  });

  test('a start after the run ended makes a new run', async () => {
    const ended = await control.start(ownRun());
    await setState(ended.id, 'ended');
    const next = await control.start(ownRun());
    expect(next.id).not.toBe(ended.id);
    expect(next.state).toBe('running');
    expect((await runRow(ended.id)).state).toBe('ended');
  });

  test('a start for a workspace that is not there is refused, and makes no run', async () => {
    const workspaceId = randomUUIDv7();
    await expect(control.start({ workspaceId, startedBy: database.userId })).rejects.toThrow(
      workspaceId,
    );
    expect(await db.$count(runs)).toBe(0);
    expect(published).toEqual([]);
  });

  test('starts the run given at the call, though the caller changes it meanwhile', async () => {
    const given = ownRun();
    const starting = control.start(given);
    given.workspaceId = database.otherWorkspaceId;
    // A user that is not there: a run started by it would be refused.
    given.startedBy = randomUUIDv7();
    const run = await starting;
    expect(run).toMatchObject({ workspaceId: database.workspaceId, startedBy: database.userId });
    expect(await control.liveOf(database.otherWorkspaceId)).toBeNull();
  });

  test('a start waits for a held workspace row five seconds at most', {
    timeout: HELD_TEST_TIMEOUT_MS,
  }, async () => {
    const held = heldWorkspace(db, database.workspaceId);
    try {
      await held.locked;
      const startedMs = performance.now();
      await expect(control.start(ownRun())).rejects.toHaveProperty(
        'cause.code',
        LOCK_NOT_AVAILABLE,
      );
      expect(performance.now() - startedMs).toBeGreaterThanOrEqual(ROW_WAIT_MS);
    } finally {
      held.release();
      await held.done;
    }
    expect(await db.$count(runs)).toBe(0);
    expect(published).toEqual([]);
  });
});

describe('pause', () => {
  test('pauses a running run and announces it once', async () => {
    const run = await control.start(ownRun());
    const paused = await control.pause(database.workspaceId);
    expect(paused).toEqual({ ...run, state: 'paused' });
    expect(await runRow(run.id)).toEqual(paused);
    expect(await control.pause(database.workspaceId)).toEqual(paused);
    expect(published).toEqual([stateEvent(run, 'running'), stateEvent(run, 'paused')]);
  });

  test('gives null when the workspace has no run', async () => {
    expect(await control.pause(database.workspaceId)).toBeNull();
    expect(published).toEqual([]);
  });
});

describe('resume', () => {
  test('continuing with nothing paused starts nothing', async () => {
    expect(await control.resume(database.workspaceId)).toBeNull();
    expect(await db.$count(runs)).toBe(0);
    const run = await control.start(ownRun());
    expect(await control.resume(database.workspaceId)).toEqual(run);
    expect(published).toEqual([stateEvent(run, 'running')]);
  });

  test('a pause after continuing cancels the continuation', async () => {
    const run = await control.start(ownRun());
    await control.pause(database.workspaceId);
    expect(await control.resume(database.workspaceId)).toMatchObject({ state: 'running' });
    expect(await control.pause(database.workspaceId)).toMatchObject({ state: 'paused' });
    expect((await runRow(run.id)).state).toBe('paused');
    expect(published).toEqual([
      stateEvent(run, 'running'),
      stateEvent(run, 'paused'),
      stateEvent(run, 'running'),
      stateEvent(run, 'paused'),
    ]);
  });
});

describe('stop', () => {
  test.each<RunState>(['running', 'paused'])('stops a %s run', async (state) => {
    const run = await control.start(ownRun());
    await setState(run.id, state);
    const stopped = await control.stop(database.workspaceId);
    expect(stopped).toEqual({ ...run, state: 'stopping' });
    expect(await runRow(run.id)).toEqual(stopped);
    expect(published).toEqual([stateEvent(run, 'running'), stateEvent(run, 'stopping')]);
  });

  test('a second stop leaves the run as it is, and no run gives null', async () => {
    expect(await control.stop(database.workspaceId)).toBeNull();
    const run = await control.start(ownRun());
    const stopped = await control.stop(database.workspaceId);
    expect(await control.stop(database.workspaceId)).toEqual(stopped);
    expect(published).toEqual([stateEvent(run, 'running'), stateEvent(run, 'stopping')]);
  });
});

test('the state survives a restart', async () => {
  const ended = await control.start(ownRun());
  await setState(ended.id, 'ended');
  const own = await control.start(ownRun());
  await control.pause(database.workspaceId);
  const workspaceId = database.otherWorkspaceId;
  const other = await control.start({ workspaceId, startedBy: database.userId });
  const restarted = createRunControl({ db, hub: recordingHub().hub, now: () => clock });
  expect(await restarted.liveOf(database.workspaceId)).toMatchObject({
    id: own.id,
    state: 'paused',
  });
  expect(await restarted.resume(database.workspaceId)).toMatchObject({
    id: own.id,
    state: 'running',
  });
  expect((await restarted.live()).map((run) => run.id)).toEqual([own.id, other.id]);
});

test('a publish that fails fails the call, and the change stays written', async () => {
  const refused = new Error('the events could not be written');
  const failing = createRunControl({ db, hub: failingHub(refused), now: () => clock });
  await expect(failing.start(ownRun())).rejects.toBe(refused);
  const run = await control.liveOf(database.workspaceId);
  expect(run).toMatchObject({ state: 'running' });
  await expect(failing.pause(database.workspaceId)).rejects.toBe(refused);
  expect(await control.liveOf(database.workspaceId)).toEqual({ ...run, state: 'paused' });
});

describe('an end that is written but not announced', () => {
  test('an end whose state cannot be announced says so, and the end stays written', async () => {
    const run = await control.start(ownRun());
    const refused = new Error('the events could not be written');
    const failing = createRunControl({ db, hub: failingHub(refused), now: () => clock });

    const ending = failing.end(run.id);

    await expect(ending).rejects.toBeInstanceOf(EndNotAnnouncedError);
    const row = await runRow(run.id);
    expect(row.state).toBe('ended');
    await expect(ending).rejects.toMatchObject({
      what: 'state',
      cause: refused,
      message: `run ${run.id} ended, but its state and its report were not announced: ${refused.message}`,
      ended: { run: row },
    });
  });

  test('an end whose report cannot be announced says so, after its state was', async () => {
    const run = await control.start(ownRun());
    const refused = new Error('the report could not be written');
    const recording = recordingHub();
    const hub = refusingHub(recording.hub.store, 'run.report', refused);
    const failing = createRunControl({ db, hub, now: () => clock });

    const ending = failing.end(run.id);

    await expect(ending).rejects.toBeInstanceOf(EndNotAnnouncedError);
    await expect(ending).rejects.toMatchObject({
      what: 'report',
      cause: refused,
      message: `run ${run.id} ended, but its report was not announced: ${refused.message}`,
    });
    expect((await runRow(run.id)).state).toBe('ended');
    expect(recording.published).toEqual([stateEvent(run, 'ended')]);
  });
});
