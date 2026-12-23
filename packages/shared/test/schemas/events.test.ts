import { describe, expect, expectTypeOf, test } from 'vitest';
import { eventKinds, eventsQuery, eventsReset, streamEvent } from '../../src/schemas/events.ts';
import type { EventType, FleetingEventType, StoredEventType } from '../../src/types/events.ts';

interface PayloadCase {
  type: EventType;
  accepted: unknown;
  rejected: unknown;
}

const job = { id: 7, kind: 'translate', scope: 'scene' };

const report = {
  jobs: 3,
  done: 2,
  failed: 1,
  stale: 0,
  split: 0,
  cancelled: 0,
  waiting: 0,
  running: 0,
  left: 0,
  unlisted: 0,
  reasons: [{ of: 'failed', errorClass: 'transient', reason: null, count: 1 }],
};

// Each rejected payload lacks one field or gives one a value of the wrong type.
const payloadCases: PayloadCase[] = [
  { type: 'job.started', accepted: job, rejected: { kind: 'translate', scope: 'scene' } },
  { type: 'job.progress', accepted: job, rejected: { ...job, id: '7' } },
  { type: 'job.ended', accepted: job, rejected: { id: 7, kind: 'translate' } },
  {
    type: 'job.failed',
    accepted: { ...job, code: 'timeout', isFinal: true },
    rejected: { ...job, code: 'timeout' },
  },
  { type: 'job.split', accepted: { id: 7, halves: [8, 9] }, rejected: { id: 7, halves: [8] } },
  {
    type: 'run.state',
    accepted: { runId: 1, state: 'paused' },
    rejected: { runId: 1, state: 'sleeping' },
  },
  {
    type: 'run.report',
    accepted: { runId: 1, report },
    rejected: { runId: 1, report: { lines: 40 } },
  },
  {
    type: 'role.hold',
    accepted: { field: 'strong', reason: 'quota' },
    rejected: { field: 'strong' },
  },
  {
    type: 'role.released',
    accepted: { field: 'extraction_agent' },
    rejected: { field: 'assistant' },
  },
  {
    type: 'lines.changed',
    accepted: { projectId: 'project-1', sceneId: 'scene-1', language: 'pt-BR' },
    rejected: { projectId: 'project-1', sceneId: 'scene-1' },
  },
];

const STORED_TYPES: StoredEventType[] = [
  'job.failed',
  'job.split',
  'run.state',
  'run.report',
  'role.hold',
  'role.released',
];

const FLEETING_TYPES: FleetingEventType[] = [
  'job.started',
  'job.progress',
  'job.ended',
  'lines.changed',
];

describe('event payloads', () => {
  test.each(payloadCases)('$type accepts a payload with its fields', ({ type, accepted }) => {
    expect(eventKinds[type].payload.safeParse(accepted).success).toBe(true);
  });

  test.each(payloadCases)(
    '$type rejects a payload with a field missing or mistyped',
    ({ type, rejected }) => {
      expect(eventKinds[type].payload.safeParse(rejected).success).toBe(false);
    },
  );
});

describe('stored and fleeting events', () => {
  test('the compiler sees six stored types and four fleeting ones', () => {
    expectTypeOf<StoredEventType>().toEqualTypeOf<
      'job.failed' | 'job.split' | 'run.state' | 'run.report' | 'role.hold' | 'role.released'
    >();
    expectTypeOf<FleetingEventType>().toEqualTypeOf<
      'job.started' | 'job.progress' | 'job.ended' | 'lines.changed'
    >();
  });

  test('the table marks the same six as stored and the same four as fleeting', () => {
    const stored: string[] = [];
    const fleeting: string[] = [];
    for (const [type, kind] of Object.entries(eventKinds)) {
      if (kind.isStored) {
        stored.push(type);
      } else {
        fleeting.push(type);
      }
    }
    expect(stored).toEqual(STORED_TYPES);
    expect(fleeting).toEqual(FLEETING_TYPES);
  });
});

describe('streamEvent', () => {
  const event = {
    channel: 'work',
    type: 'job.started',
    payload: job,
    createdAt: 1_700_000_000_000,
  };

  test('accepts a fleeting event with no id and a stored one with a positive id', () => {
    expect(streamEvent.safeParse({ ...event, id: null }).success).toBe(true);
    expect(streamEvent.safeParse({ ...event, id: 1 }).success).toBe(true);
  });

  test('rejects an id of 0 or one that is not whole', () => {
    expect(streamEvent.safeParse({ ...event, id: 0 }).success).toBe(false);
    expect(streamEvent.safeParse({ ...event, id: 1.5 }).success).toBe(false);
  });
});

describe('eventsReset', () => {
  test.each(['expired', 'unknown', 'unreadable'])('accepts the reason %s', (reason) => {
    expect(eventsReset.safeParse({ reason }).success).toBe(true);
  });

  test('rejects any other reason', () => {
    expect(eventsReset.safeParse({ reason: 'stale' }).success).toBe(false);
  });
});

describe('eventsQuery', () => {
  test.each([
    { name: 'no channels', query: {} },
    { name: 'a string', query: { channels: 'work,project-1' } },
    { name: 'a list of strings', query: { channels: ['work', 'project-1'] } },
  ])('accepts $name', ({ query }) => {
    expect(eventsQuery.safeParse(query).success).toBe(true);
  });

  test.each([
    { name: 'a number', query: { channels: 7 } },
    { name: 'a list holding a number', query: { channels: ['work', 7] } },
    { name: 'a string with a null character', query: { channels: 'a\u0000' } },
    { name: 'a list with a null character in one', query: { channels: ['a', 'b\u0000'] } },
  ])('refuses $name', ({ query }) => {
    expect(eventsQuery.safeParse(query).success).toBe(false);
  });
});
