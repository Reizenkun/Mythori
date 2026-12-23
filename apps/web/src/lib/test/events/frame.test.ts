import { eventKinds } from '@mythori/shared/schemas/events.ts';
import type { EventPayload, EventType } from '@mythori/shared/types/events.ts';
import { createParser, type EventSourceMessage } from 'eventsource-parser';
import { describe, expect, test } from 'vitest';
import { toFrame } from '../../tools/events/frame.ts';

const CREATED_AT = 1796185571949;
const JOB = { id: 7, kind: 'translate', scope: 'scene' };

// A valid payload of every type the stream knows.
const PAYLOADS: { [T in EventType]: EventPayload<T> } = {
  'job.started': JOB,
  'job.progress': JOB,
  'job.ended': JOB,
  'job.failed': { ...JOB, code: 'timeout', isFinal: false },
  'job.split': { id: 7, halves: [8, 9] },
  'run.state': { runId: 3, state: 'paused' },
  'run.report': {
    runId: 3,
    report: {
      jobs: 12,
      done: 9,
      failed: 2,
      stale: 1,
      split: 0,
      cancelled: 0,
      waiting: 0,
      running: 0,
      left: 0,
      unlisted: 0,
      reasons: [
        { of: 'failed', errorClass: 'transient', reason: null, count: 2 },
        { of: 'stale', errorClass: null, reason: 'the source line changed', count: 1 },
      ],
    },
  },
  'role.hold': { field: 'middle', reason: 'the service refused the key' },
  'role.released': { field: 'middle' },
  'lines.changed': { projectId: 'project-1', sceneId: 'scene-1', language: 'pt-BR' },
};

// The messages the parser reads from a stream's text, as the client gets them.
function messagesOf(wire: string): EventSourceMessage[] {
  const messages: EventSourceMessage[] = [];
  const parser = createParser({
    onEvent: (message) => {
      messages.push(message);
    },
  });
  parser.feed(`${wire}\n\n`);
  return messages;
}

function eventMessage(envelope: unknown, event?: string): EventSourceMessage {
  return { event, data: JSON.stringify(envelope) };
}

function envelopeOf(type: string, id: number | null, payload: unknown) {
  return { id, channel: 'work', type, payload, createdAt: CREATED_AT };
}

describe('toFrame', () => {
  test('a ping is a ping, whatever its data', () => {
    expect(toFrame({ event: 'ping', data: 'not a time' })).toEqual({ kind: 'ping' });
  });

  test.each(['expired', 'unknown', 'unreadable'])('a reset for %s gives its reason', (reason) => {
    const message = { event: 'events.reset', data: JSON.stringify({ reason }) };

    expect(toFrame(message)).toEqual({ kind: 'reset', reason });
  });

  test.each([
    { name: 'a reason it does not know', data: JSON.stringify({ reason: 'gone' }) },
    { name: 'data that is not JSON', data: 'expired' },
  ])('a reset with $name is unreadable', ({ data }) => {
    expect(toFrame({ event: 'events.reset', data })).toEqual({ kind: 'unreadable' });
  });

  test('a stored and a fleeting event in their wire shape', () => {
    const stored = `id: 1\nevent: job.failed\ndata: {"id":1,"channel":"work","type":"job.failed","payload":{"id":7,"kind":"translate","scope":"scene","code":"timeout","isFinal":false},"createdAt":${CREATED_AT}}`;
    const fleeting = `event: job.started\ndata: {"id":null,"channel":"work","type":"job.started","payload":{"id":7,"kind":"translate","scope":"scene"},"createdAt":${CREATED_AT}}`;

    expect(messagesOf(`${stored}\n\n${fleeting}`).map(toFrame)).toEqual([
      { kind: 'event', event: envelopeOf('job.failed', 1, PAYLOADS['job.failed']) },
      { kind: 'event', event: envelopeOf('job.started', null, JOB) },
    ]);
  });

  test.each(Object.keys(PAYLOADS) as EventType[])(
    'a %s with a valid payload is an event',
    (type) => {
      const id = eventKinds[type].isStored ? 11 : null;
      const envelope = envelopeOf(type, id, PAYLOADS[type]);

      expect(toFrame(eventMessage(envelope, type))).toEqual({ kind: 'event', event: envelope });
    },
  );

  test('a stored event whose payload its schema refuses is unread, with its id', () => {
    const envelope = envelopeOf('job.failed', 5, { ...JOB, isFinal: false });

    expect(toFrame(eventMessage(envelope, 'job.failed'))).toEqual({ kind: 'unread', id: 5 });
  });

  test('a fleeting event whose payload its schema refuses is unread, with no id', () => {
    const envelope = envelopeOf('job.started', null, { id: 7, kind: 'translate' });

    expect(toFrame(eventMessage(envelope, 'job.started'))).toEqual({ kind: 'unread', id: null });
  });

  test.each([
    { name: 'a stored event', id: 12 },
    { name: 'a fleeting event', id: null },
  ])('$name of a type it does not know is unread, with its id', ({ id }) => {
    const envelope = envelopeOf('job.renamed', id, { id: 7 });

    expect(toFrame(eventMessage(envelope, 'job.renamed'))).toEqual({ kind: 'unread', id });
  });

  test('the type constructor is unread, not a key of every object', () => {
    const envelope = envelopeOf('constructor', 13, {});

    expect(toFrame(eventMessage(envelope, 'constructor'))).toEqual({ kind: 'unread', id: 13 });
  });

  test('event data that is not JSON is unreadable', () => {
    expect(toFrame({ event: 'job.started', data: '{"id":' })).toEqual({ kind: 'unreadable' });
  });

  test.each([
    { name: 'no channel', envelope: { id: 1, type: 'job.started', payload: JOB, createdAt: 1 } },
    { name: 'an id in a string', envelope: { ...envelopeOf('job.started', null, JOB), id: '1' } },
    { name: 'no time', envelope: { id: null, channel: 'work', type: 'job.started', payload: JOB } },
  ])('an envelope with $name is unreadable', ({ envelope }) => {
    expect(toFrame(eventMessage(envelope, 'job.started'))).toEqual({ kind: 'unreadable' });
  });

  test('a frame with no event name is read as an event', () => {
    const envelope = envelopeOf('job.ended', null, JOB);

    expect(toFrame(eventMessage(envelope))).toEqual({ kind: 'event', event: envelope });
  });
});
