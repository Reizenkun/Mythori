import { events } from '@mythori/data/database/index.ts';
import type { EventInput } from '@mythori/data/events/index.ts';
import type { TestDatabase } from '@mythori/data/test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '@mythori/data/test-database/index.ts';
import { readFrames } from '@mythori/data/test-stream/index.ts';
import { WORK_CHANNEL } from '@mythori/shared/schemas/events.ts';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { FRAME_WAIT_MS, liveBackend, SOCKET_TEST_TIMEOUT_MS } from './live-backend.ts';

type LiveBackend = Awaited<ReturnType<typeof liveBackend>>;

const EVENTS_PATH = '/api/events';
const PING = 'ping';
const RESET_EVENT = 'events.reset';
const OLD_EVENTS = 5;
// The table emptied, the old events stored, and the backend's start on them.
const BACKEND_START_TIMEOUT_MS = 60_000;
// The listener's close and the loop's stop, which passes its loop by after 20 s, and room.
const BACKEND_CLOSE_TIMEOUT_MS = 60_000;

let database: TestDatabase;
// The backend of the test, opened on the old events.
let backend: LiveBackend;
// Ends the stream a test opened, whatever came of the test.
let leave = new AbortController();

function jobFailed(): EventInput<'job.failed'> {
  const payload = { id: 7, kind: 'translate', scope: 'scene', code: 'timeout', isFinal: false };
  const { workspaceId } = database;
  return { workspaceId, channel: WORK_CHANNEL, type: 'job.failed', payload };
}

/** The value of the frame's line of this name; empty when the frame has none. */
function lineOf(frame: string, name: string): string {
  const start = `${name}: `;
  const line = frame.split('\n').find((each) => each.startsWith(start));
  return line?.slice(start.length) ?? '';
}

/** What a frame is: a ping, a reset with its reason, or the id of an event. */
function nameOf(frame: string): string | number {
  const event = lineOf(frame, 'event');
  if (event === PING) {
    return PING;
  }
  if (event === RESET_EVENT) {
    return `reset:${JSON.parse(lineOf(frame, 'data')).reason}`;
  }
  return Number(lineOf(frame, 'id'));
}

/** What came after the first frame, by name; the pings of a quiet stream are left out. */
function toldAfterFirst(frames: readonly string[]): (string | number)[] {
  return frames
    .slice(1)
    .map(nameOf)
    .filter((name) => name !== PING);
}

/** What the promise gives; rejects with what did not come when the limit passes first. */
async function within<T>(promise: Promise<T>, what: string): Promise<T> {
  const late = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    late.reject(new Error(`${what} did not come within ${FRAME_WAIT_MS} ms`));
  }, FRAME_WAIT_MS);
  try {
    return await Promise.race([promise, late.promise]);
  } finally {
    clearTimeout(timer);
  }
}

/** Five events a month old, with the ids 1 to 5, and nothing else in the table. */
async function storeOldEvents(): Promise<void> {
  const { db } = database;
  await db.execute(sql`truncate ${events} restart identity`);
  const createdAt = sql`now() - interval '30 days'`;
  await db
    .insert(events)
    .values(Array.from({ length: OLD_EVENTS }, () => ({ ...jobFailed(), createdAt })));
}

/** The frames of the backend's stream for a client that sends this position, if any. */
async function openStream({ baseUrl, headers }: LiveBackend, position: number | null) {
  const sent = position === null ? headers : { ...headers, 'last-event-id': String(position) };
  const asking = fetch(`${baseUrl}${EVENTS_PATH}`, { headers: sent, signal: leave.signal });
  const answer = await within(asking, 'the head of the stream');
  expect(answer.status).toBe(200);
  return readFrames(answer);
}

beforeAll(async () => {
  database = await openTestDatabase();
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

beforeEach(async () => {
  leave = new AbortController();
  await storeOldEvents();
  backend = await liveBackend(database);
}, BACKEND_START_TIMEOUT_MS);

afterEach(async () => {
  leave.abort();
  await backend?.close();
}, BACKEND_CLOSE_TIMEOUT_MS);

describe('a backend opened on events that are all a month old', {
  timeout: SOCKET_TEST_TIMEOUT_MS,
}, () => {
  test('keeps the newest one alone, and tells nothing of the removal', async () => {
    const left = await database.db.select({ id: events.id }).from(events);
    expect(left).toEqual([{ id: OLD_EVENTS }]);
    expect(backend.journal.filter((line) => line.includes('old events'))).toEqual([]);
  });

  test.each([
    { sent: 'no position', position: null, missed: [] },
    { sent: 'the position of the event that stayed', position: 5, missed: [] },
    { sent: 'the position right before it', position: 4, missed: [5] },
    { sent: 'a position whose next event is gone', position: 3, missed: ['reset:expired'] },
  ])(
    'sends what was missed or a reset, then the new event, to a client with $sent',
    async ({ position, missed }) => {
      const frames = await openStream(backend, position);
      const [first] = await frames.until(
        (read) => read.length > 0 && toldAfterFirst(read).length >= missed.length,
        FRAME_WAIT_MS,
      );
      expect(nameOf(first ?? '')).toBe(PING);
      await backend.data.hub.publish(jobFailed());
      const read = await frames.until(
        (sofar) => toldAfterFirst(sofar).length > missed.length,
        FRAME_WAIT_MS,
      );
      expect(toldAfterFirst(read)).toEqual([...missed, OLD_EVENTS + 1]);
    },
  );
});
