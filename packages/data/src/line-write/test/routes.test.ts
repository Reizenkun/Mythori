import { randomUUIDv7 } from 'node:crypto';
import {
  LINE_BUSY,
  LINE_CHANGED,
  LINE_CLOSED,
  LINE_NOT_FOUND,
  LINE_ORIGINAL_CHANGED,
  LINE_REFUSED,
  lineRefusedChecks,
  PROJECT_NOT_FOUND,
} from '@mythori/shared/contract/projects-api.ts';
import { LINES_CHANNEL } from '@mythori/shared/schemas/events.ts';
import { eq } from 'drizzle-orm';
import { type AnyElysia, Elysia } from 'elysia';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../../database/index.ts';
import { lines, takenConnections, workspaces } from '../../database/index.ts';
import type { EventListener, HubEvent } from '../../events/index.ts';
import { createEventStore, EventHub } from '../../events/index.ts';
import { invalidRequestAnswer } from '../../invalid-request/index.ts';
import type { TestDatabase } from '../../test-database/index.ts';
import {
  HELD_TEST_TIMEOUT_MS,
  heldLock,
  openTestDatabase,
  TEST_DATABASE_TIMEOUT_MS,
} from '../../test-database/index.ts';
import { lineWriteRoutes } from '../routes.ts';
import {
  expectWritten,
  humanWrite,
  LANGUAGE,
  newLine,
  newLineProject,
  rowsOf,
  SOURCE_REVISION,
  seedVersions,
} from './store/line-rows.ts';

type Project = Awaited<ReturnType<typeof newLineProject>>;

const TEXT = 'Повесть 이야기 🎐';
/** An edit of a line whose translation is its version 1. */
const EDIT = { language: LANGUAGE, text: TEXT, expectedSeq: 1, sourceRevision: SOURCE_REVISION };

let database: TestDatabase | undefined;
let db: Database;
let userId: string;
let project: Project;
let hub: EventHub;
let app: AnyElysia;
/** The events sent since the test began, and the faults the route told. */
const heard: HubEvent[] = [];
const faults: string[] = [];

beforeAll(async () => {
  database = await openTestDatabase();
  const { workspaceId } = database;
  ({ db, userId } = database);
  project = await newLineProject(database, workspaceId);
  hub = new EventHub(createEventStore(db));
  hub.subscribe((event) => heard.push(event));
  const onFault = ({ message }: { message: string }) => faults.push(message);
  const access = () => ({ db, hub, workspaceId, userId, onFault });
  app = new Elysia().use(invalidRequestAnswer()).use(lineWriteRoutes(access));
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

beforeEach(() => {
  heard.splice(0);
  faults.splice(0);
});

/** A line of the project whose translation is a model's, its version 1. */
async function translatedLine(
  values: Partial<typeof lines.$inferInsert> = {},
  of: Project = project,
): Promise<string> {
  const lineId = await newLine(db, of, values);
  const line = { projectId: of.projectId, lineId, language: LANGUAGE };
  await seedVersions({ db, userId }, line, [{ changedBy: 'model' }]);
  return lineId;
}

async function put(
  lineId: string,
  body: unknown,
  projectId: string = project.projectId,
): Promise<{ status: number; body: unknown }> {
  const path = `/api/projects/${projectId}/lines/${lineId}/translation`;
  const headers = { 'content-type': 'application/json' };
  const init = { method: 'PUT', headers, body: JSON.stringify(body) };
  const response = await app.handle(new Request(`http://localhost${path}`, init));
  return { status: response.status, body: await response.json() };
}

/** Sends the edit and checks that it was saved as the human's and answered with what stands now. */
async function saved(lineId: string, edit = EDIT): Promise<void> {
  const { text } = edit;
  const before = await rowsOf(db, lineId);
  const translation = { text, seq: 2, lastChangedBy: 'human' };
  expect(await put(lineId, edit)).toEqual({ status: 200, body: { translation } });
  const write = humanWrite(project, userId, lineId, 1, { text });
  expectWritten(before, await rowsOf(db, lineId), write, 2);
}

/** Sends the edit and checks that no row of the line changed and no page was told: the answer. */
async function refused(lineId: string, body: unknown, projectId?: string) {
  const before = await rowsOf(db, lineId);
  const answer = await put(lineId, body, projectId);
  expect(await rowsOf(db, lineId)).toEqual(before);
  expect(heard).toEqual([]);
  expect(faults).toEqual([]);
  return answer;
}

/** The answer to a body refused at the one field. */
function invalidAt(path: string) {
  const issues = [{ path, message: expect.any(String) }];
  return { status: 422, body: { error: { code: 'request.invalid', on: 'body', issues } } };
}

/** Does the work with one more listener of the hub. */
async function whileListening(listener: EventListener, work: () => Promise<void>): Promise<void> {
  const leave = hub.subscribe(listener);
  try {
    await work();
  } finally {
    leave();
  }
}

describe('an edit that is saved', () => {
  test("is answered with the translation as it stands, the account's user its author", async () => {
    await saved(await translatedLine());
    expect(faults).toEqual([]);
  });

  test('is told once it is committed: a page that reads at the event finds the text', async () => {
    const lineId = await translatedLine();
    const reads: Promise<(string | null)[]>[] = [];
    const taken: number[] = [];
    const read: EventListener = () => {
      // The transaction gives its connection back after its commit, never before it.
      taken.push(takenConnections(db));
      reads.push(rowsOf(db, lineId).then((rows) => rows.translations.map(({ text }) => text)));
    };
    await whileListening(read, () => saved(lineId));
    expect(taken).toEqual([0]);
    expect(await Promise.all(reads)).toEqual([[TEXT]]);
    const { projectId, sceneId } = project;
    const payload = { projectId, sceneId, language: LANGUAGE };
    expect(heard).toMatchObject([{ channel: LINES_CHANNEL, type: 'lines.changed', payload }]);
    expect(heard[0]?.payload).toEqual(payload);
  });

  test('names the project as the database does, however the path spells its id', async () => {
    const { projectId, sceneId } = project;
    const inCapitals = projectId.toUpperCase();
    expect(inCapitals).not.toBe(projectId);
    const answer = await put(await translatedLine(), EDIT, inCapitals);
    expect(answer.status).toBe(200);
    expect(heard.map(({ payload }) => payload)).toEqual([
      { projectId, sceneId, language: LANGUAGE },
    ]);
  });

  test('of a line without a scene tells no page', async () => {
    const lineId = await translatedLine({ sceneId: null });
    await saved(lineId);
    expect(heard).toEqual([]);
    expect(faults).toEqual([]);
  });

  test('stays saved when a listener throws, and the fault is told', async () => {
    const lineId = await translatedLine();
    const failing: EventListener = () => {
      throw new Error('the listener failed');
    };
    await whileListening(failing, () => saved(lineId));
    expect(faults).toEqual([expect.stringContaining('the listener failed')]);
  });
});

describe('an edit that is refused', () => {
  const removed = () => ({ removedInVersionId: project.versionId });
  const closed = () => ({ notTranslatedReason: 'a name of a file' });

  test.each<[string, object, () => Partial<typeof lines.$inferInsert>, string]>([
    ['of a line removed from the files', {}, removed, LINE_CLOSED],
    ['of a line that is not translated', {}, closed, LINE_CLOSED],
    [
      'of another original',
      { sourceRevision: SOURCE_REVISION + 1 },
      () => ({}),
      LINE_ORIGINAL_CHANGED,
    ],
    ['of another translation', { expectedSeq: 2 }, () => ({}), LINE_CHANGED],
    ['of a line seen with no translation', { expectedSeq: null }, () => ({}), LINE_CHANGED],
  ])('%s', async (_, changes, values, code) => {
    const lineId = await translatedLine(values());
    const answer = await refused(lineId, { ...EDIT, ...changes });
    expect(answer).toEqual({ status: 409, body: { error: { code } } });
  });

  test('of a line the project does not have', async () => {
    const answer = await refused(randomUUIDv7(), EDIT);
    expect(answer).toEqual({ status: 404, body: { error: { code: LINE_NOT_FOUND } } });
  });

  test('of a line another transaction holds for too long', {
    timeout: HELD_TEST_TIMEOUT_MS,
  }, async () => {
    const lineId = await translatedLine();
    const held = heldLock(db, async (transaction) => {
      await transaction.select().from(lines).where(eq(lines.id, lineId)).for('update');
    });
    try {
      await held.locked;
      const answer = await refused(lineId, EDIT);
      expect(answer).toEqual({ status: 409, body: { error: { code: LINE_BUSY } } });
    } finally {
      held.release();
      await held.done;
    }
  });

  test("in another workspace's project, as in one that is not there", async () => {
    const workspaceId = randomUUIDv7();
    await db.insert(workspaces).values({ id: workspaceId, name: '', ownerId: userId });
    const theirs = await newLineProject({ db, userId }, workspaceId);
    const lineId = await translatedLine({}, theirs);
    const notFound = { status: 404, body: { error: { code: PROJECT_NOT_FOUND } } };
    expect(await refused(lineId, EDIT, theirs.projectId)).toEqual(notFound);
    expect(await refused(lineId, EDIT, randomUUIDv7())).toEqual(notFound);
  });

  test.each<[string, object, string]>([
    ['with a language the project is not translated into', { language: 'de' }, 'language'],
    ['with a language that is no tag', { language: 'pt_BR' }, 'language'],
    ['with a blank text', { text: ' \n' }, 'text'],
    ['with a version no translation has', { expectedSeq: 0 }, 'expectedSeq'],
  ])('%s, at the field', async (_, changes, path) => {
    const lineId = await translatedLine();
    expect(await refused(lineId, { ...EDIT, ...changes })).toEqual(invalidAt(path));
  });
});

describe('an edit the checks of the write refuse', () => {
  const text = '집에 帰る';
  const checks = [{ code: 'line.source_left', found: '帰' }];

  test('is answered with what they found', async () => {
    const answer = await refused(await translatedLine(), { ...EDIT, text });
    expect(answer).toEqual({ status: 422, body: { error: { code: LINE_REFUSED, checks } } });
    expect(lineRefusedChecks.parse(checks)).toEqual(checks);
  });

  test('is saved as typed when the human keeps it against them', async () => {
    const kept = { ...EDIT, text, keptAgainst: ['line.source_left'] };
    await saved(await translatedLine(), kept);
    expect(faults).toEqual([]);
  });

  test('is refused still when he keeps it against another check', async () => {
    const other = { ...EDIT, text, keptAgainst: ['line.request_mark'] };
    const answer = await refused(await translatedLine(), other);
    expect(answer).toEqual({ status: 422, body: { error: { code: LINE_REFUSED, checks } } });
  });

  test('is no edit when it names a check there is none of', async () => {
    const unknown = { ...EDIT, text, keptAgainst: ['line.unknown'] };
    const answer = await refused(await translatedLine(), unknown);
    expect(answer).toEqual(invalidAt('keptAgainst.0'));
  });
});
