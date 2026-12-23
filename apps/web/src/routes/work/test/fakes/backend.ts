import { eventKinds } from '@mythori/shared/schemas/events.ts';
import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import type { RunReport, RunSnapshot, RunStateAnswer } from '@mythori/shared/types/runs.ts';
import { fakeStream, stubFetch } from '../../../../lib/test/fakes/fake-fetch.ts';
import { pass } from './clock.ts';

const EVENTS_URL = 'http://127.0.0.1:4100/api/events';
const RUN_URL = 'http://127.0.0.1:4100/api/run';

const CREATED_AT = 1_796_185_571_949;

export const PING = `event: ping\ndata: ${CREATED_AT}\n\n`;

type FetchCall = Parameters<Parameters<typeof stubFetch>[0]>[0];

function workFrame(id: number | null, type: string, payload: unknown): string {
  const event = { id, channel: 'work', type, payload, createdAt: CREATED_AT };
  const idLine = id === null ? '' : `id: ${id}\n`;
  return `${idLine}event: ${type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/** A frame of the work channel; without an id its event may be stored or not. */
export function pausedFrame(id: number | null): string {
  return workFrame(id, 'run.state', { runId: 1, state: 'paused' });
}

/** The frame that brings the counts of a run at its end. */
export function reportFrame(id: number, report: RunReport): string {
  return workFrame(id, 'run.report', { runId: 1, report });
}

// The four below go through the schema of their event: the page reads its snapshot again on a
// frame it cannot read too, so a wrong one would pass for a right one.

/** The frame that tells of a model that began to wait, or whose wait was renewed. */
export function holdFrame(id: number, field: ModelField, reason: string): string {
  const { payload } = eventKinds['role.hold'];
  return workFrame(id, 'role.hold', payload.parse({ field, reason }));
}

/** The frame that tells of a model that stopped waiting. */
export function releasedFrame(id: number, field: ModelField): string {
  const { payload } = eventKinds['role.released'];
  return workFrame(id, 'role.released', payload.parse({ field }));
}

/** The frame of a job that started: its event is not stored and has no id. */
export function startedFrame(job: RunSnapshot['jobsAtWork'][number]): string {
  return workFrame(null, 'job.started', eventKinds['job.started'].payload.parse(job));
}

/** The frame of a job that ended: not stored and with no id, as that of its start. */
export function endedFrame(job: RunSnapshot['jobsAtWork'][number]): string {
  return workFrame(null, 'job.ended', eventKinds['job.ended'].payload.parse(job));
}

// Calls that stay out until the test answers them.
function heldCalls() {
  const calls: { call: FetchCall; answer: PromiseWithResolvers<Response> }[] = [];
  return {
    calls,
    take: (call: FetchCall): Promise<Response> => {
      const answer = Promise.withResolvers<Response>();
      calls.push({ call, answer });
      return answer.promise;
    },
    /** Answers one call, the first being 0; an error is an answer that never came. */
    give: async (index: number, response: Response | Error): Promise<void> => {
      const held = calls[index];
      if (held === undefined) {
        throw new Error(`${calls.length} calls were made, and ${index} is not among them`);
      }
      if (response instanceof Error) {
        held.answer.reject(response);
      } else {
        held.answer.resolve(response);
      }
      await pass(0);
    },
  };
}

function refusal(httpStatus: number, code: string): Response {
  return Response.json({ error: { code } }, { status: httpStatus });
}

/**
 * The backend behind the page: the test answers each reading and each command, and writes the
 * stream as it goes.
 */
export function backend() {
  const readings = heldCalls();
  const commands = heldCalls();
  const streams: { call: FetchCall; body: ReturnType<typeof fakeStream> }[] = [];
  stubFetch((call) => {
    if (call.url === EVENTS_URL) {
      const body = fakeStream(call);
      streams.push({ call, body });
      return body.response;
    }
    if (call.url === RUN_URL && call.method === 'GET') {
      return readings.take(call);
    }
    if (call.url.startsWith(`${RUN_URL}/`) && call.method === 'POST') {
      return commands.take(call);
    }
    throw new Error(`The page has no call ${call.method} ${call.url}`);
  });
  return {
    readings: readings.calls,
    commands: commands.calls,
    streams,
    give: readings.give,
    good: (index: number, snapshot: RunSnapshot) => readings.give(index, Response.json(snapshot)),
    fail: (index: number) => readings.give(index, new TypeError('fetch failed')),
    refuse: (index: number, code: string) => readings.give(index, refusal(500, code)),
    done: (index: number, answer: RunStateAnswer) => commands.give(index, Response.json(answer)),
    conflict: (index: number, code: string) => commands.give(index, refusal(409, code)),
    /** Writes frames into the newest connection of the stream. */
    send: async (...frames: string[]): Promise<void> => {
      for (const frame of frames) {
        streams.at(-1)?.body.send(frame);
      }
      await pass(0);
    },
  };
}
