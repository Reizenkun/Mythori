import { serviceKind } from '@mythori/shared/schemas/model-services.ts';
import { translationChunkOutput } from '@mythori/shared/schemas/translation.ts';
import type { ServiceKind } from '@mythori/shared/types/model-services.ts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { holdsPieceOf } from '../../../../test-key-pieces/index.ts';
import { createLanguageModel } from '../../../clients/provider-factory.ts';
import { STOPPED_DETAIL, structuredCall } from '../../../clients/structured-call.ts';
import { KEY_MARK } from '../../../tools/key-free.ts';
import { resetGates } from '../../../tools/service-gate.ts';
import type { StructuredCallResult } from '../../../types/structured-call.ts';

// What a failed call keeps of an answer that began with status 200, through the real SDK, for each
// kind of service: the SDK reads each kind's stream in a way of its own, and drops some of it.

// Made up, shaped like a service's.
const KEY = 'sk-canary-4f9a1c7e2b8d6a3f5c0e';

const PARTIAL = 'PARTIAL';
const WORDS = 'the provider gave up on';
const MESSAGE = `${WORDS} ${KEY}`;

// The call's own limit ends first, so a call that hangs fails by its class and not by the test's.
const CALL_LIMIT_MS = 30_000;
const TEST_TIMEOUT_MS = 40_000;

// The limit of a call whose timer a test holds: it ends when the test says so, and never by the clock.
const LIMIT_MS = 60_000;

// The pull of a body at which the service tells its error, in the rows that have one.
const EVENT_AT_PULL = 20;

// The pull of a body at which its call is ended. Once the buffers between the body and its reader
// are full, about twelve frames, the body is asked for a frame only as the reader takes one, and
// nothing in the reading waits on a timer: by this pull some text has been read, whatever the
// machine's load.
const END_AT_PULL = 200;

// The reason is the caller's own: whatever it holds, no service sent it.
const STOP_REASON = Object.assign(new Error('stop'), { responseBody: 'not the service' });

const frame = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;
const named = (event: { type: string; [field: string]: unknown }) =>
  `event: ${event.type}\n${frame(event)}`;

const chatDelta = (text: string) =>
  frame({
    id: 'x',
    created: 0,
    model: 'm',
    object: 'chat.completion.chunk',
    choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }],
  });

/** What each kind of service streams before the first text of an answer. */
const HEAD_FRAMES: Record<ServiceKind, string> = {
  'openai-compatible': '',
  openrouter: '',
  openai: [
    { type: 'response.created', response: { id: 'resp_1', created_at: 0, model: 'm' } },
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: { type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [] },
    },
  ]
    .map(named)
    .join(''),
  anthropic: [
    {
      type: 'message_start',
      message: {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: 'm',
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 5, output_tokens: 1 },
      },
    },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  ]
    .map(named)
    .join(''),
  google: '',
};

/** The one frame that carries a piece of the answer's text, as each kind of service streams it. */
const DELTA_FRAMES: Record<ServiceKind, (text: string) => string> = {
  'openai-compatible': chatDelta,
  openrouter: chatDelta,
  openai: (text) =>
    named({
      type: 'response.output_text.delta',
      item_id: 'msg_1',
      output_index: 0,
      delta: text,
    }),
  anthropic: (text) =>
    named({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }),
  google: (text) =>
    frame({ candidates: [{ content: { parts: [{ text }], role: 'model' }, index: 0 }] }),
};

const deltaFrame = (kind: ServiceKind, text: string) => DELTA_FRAMES[kind](text);

/** The start of an answer: its text, and no finish. */
const textFrames = (kind: ServiceKind) => HEAD_FRAMES[kind] + deltaFrame(kind, PARTIAL);

/** A failure told inside the stream, as each kind of service tells its own. */
const OWN_ERROR_FRAME: Record<ServiceKind, string> = {
  'openai-compatible': frame({
    error: { message: MESSAGE, type: 'server_error', param: null, code: 'server_error' },
  }),
  openrouter: frame({ id: 'gen-1', error: { code: 'server_error', message: MESSAGE } }),
  openai: named({
    type: 'error',
    sequence_number: 3,
    error: { type: 'server_error', code: 'server_error', message: MESSAGE, param: null },
  }),
  anthropic: named({ type: 'error', error: { type: 'overloaded_error', message: MESSAGE } }),
  google: frame({ error: { code: 503, message: MESSAGE, status: 'UNAVAILABLE' } }),
};

/** The same failure as a gateway in front of any kind of service tells it. */
const GATEWAY_ERROR_FRAME = frame({ error: { code: 502, message: MESSAGE } });

const BROKEN_FRAME = `data: {"oops ${MESSAGE}\n\n`;

const EVENT_STREAM = { headers: { 'content-type': 'text/event-stream' } };

const kinds = serviceKind.options;

/** A call to a service of the kind whose fetch gives `answer`, and how many times it was asked. */
function serviceOf(
  kind: ServiceKind,
  answer: (signal: AbortSignal | undefined) => Response,
  timeoutMs = CALL_LIMIT_MS,
) {
  const seen = { asked: 0 };
  const fetch: typeof globalThis.fetch = async (_input, init) => {
    seen.asked++;
    return answer(init?.signal ?? undefined);
  };
  const provider = { kind, name: 'service', baseUrl: 'https://service.example/v1', apiKey: KEY };
  const model = createLanguageModel('service-a', provider, 'model-a', fetch);
  const call = (signal?: AbortSignal): Promise<StructuredCallResult<unknown>> =>
    structuredCall({
      model,
      system: 'Translate each line.',
      user: '1. one',
      schema: translationChunkOutput,
      structured: 'prompt',
      timeoutMs,
      signal,
    });
  return { call, seen };
}

/** Ends a call from inside a pull of its answer's body. */
type Ending = (body: ReadableStreamDefaultController<Uint8Array>, stop: AbortController) => void;

const lostConnection: Ending = (body) => body.error(new TypeError('terminated'));
const stoppedByCaller: Ending = (_body, stop) => stop.abort(STOP_REASON);
const endOfLimit: Ending = () => {
  vi.advanceTimersByTime(LIMIT_MS);
};

/** The text a pull of the body carries. */
const piece = (pull: number) => `p${pull}|`;

interface CutShort {
  /** The service tells an error of its own at EVENT_AT_PULL, in place of that pull's text. */
  hasEvent: boolean;
  end: Ending;
}

/** A call whose answer comes a piece at a pull of its body, until `end` is called at END_AT_PULL. */
function callCutShort(
  kind: ServiceKind,
  { hasEvent, end }: CutShort,
): Promise<StructuredCallResult<unknown>> {
  const stop = new AbortController();
  const frameOf = (pull: number) => {
    if (hasEvent && pull === EVENT_AT_PULL) return OWN_ERROR_FRAME[kind];
    const text = deltaFrame(kind, piece(pull));
    return pull === 1 ? HEAD_FRAMES[kind] + text : text;
  };
  const bodyFor = (signal: AbortSignal | undefined): ReadableStream<Uint8Array> => {
    let pull = 0;
    return new ReadableStream({
      // As a real connection does: a request that is stopped fails its body.
      start(body) {
        const fail = () => body.error(signal?.reason);
        if (signal?.aborted) fail();
        else signal?.addEventListener('abort', fail);
      },
      pull(body) {
        pull++;
        if (pull === END_AT_PULL) end(body, stop);
        else body.enqueue(new TextEncoder().encode(frameOf(pull)));
      },
    });
  };
  const answer = (signal: AbortSignal | undefined) => new Response(bodyFor(signal), EVENT_STREAM);
  return serviceOf(kind, answer, LIMIT_MS).call(stop.signal);
}

/**
 * The text is the first pieces the service sent, at least two, with none left out, doubled or cut.
 * How many is not said: that depends on how far the reader had come.
 */
function expectTextKept(result: StructuredCallResult<unknown>, { hasEvent }: CutShort): void {
  const pulls = Array.from({ length: END_AT_PULL - 1 }, (_, index) => index + 1);
  const sent = pulls.filter((pull) => !(hasEvent && pull === EVENT_AT_PULL)).map(piece);
  const raw = (result.kind === 'failed' ? result.raw : undefined) ?? '';
  const count = raw.split('|').length - 1;
  expect(count).toBeGreaterThanOrEqual(2);
  expect(raw).toBe(sent.slice(0, count).join(''));
}

function expectServiceWords(result: StructuredCallResult<unknown>): void {
  const errorBody = result.kind === 'failed' ? result.errorBody : undefined;
  expect(errorBody).toContain(WORDS);
  expect(errorBody).toContain(KEY_MARK);
  expect(holdsPieceOf(errorBody, KEY)).toBe(false);
}

function expectNothingKept(result: StructuredCallResult<unknown>): void {
  expect(result).not.toHaveProperty('raw');
  expect(result).not.toHaveProperty('errorBody');
}

beforeEach(resetGates);

describe('a stream that fails after some text', { timeout: TEST_TIMEOUT_MS }, () => {
  test.each(kinds)('of %s: with no finish, the text is kept', async (kind) => {
    const { call } = serviceOf(kind, () => new Response(textFrames(kind), EVENT_STREAM));
    const result = await call();
    expect(result).toMatchObject({
      kind: 'failed',
      classified: { errorClass: 'transient' },
      raw: PARTIAL,
    });
    expect(result).not.toHaveProperty('errorBody');
  });

  const failures = [
    { name: "a gateway's error event", failureOf: () => GATEWAY_ERROR_FRAME },
    {
      name: 'an error event of its own',
      failureOf: (kind: ServiceKind) => OWN_ERROR_FRAME[kind],
    },
    { name: 'an event of broken JSON', failureOf: () => BROKEN_FRAME },
  ];
  const rows = kinds.flatMap((kind) => failures.map((failure) => ({ kind, ...failure })));

  test.each(rows)(
    'of $kind: with $name, the text and the event are kept',
    async ({ kind, failureOf }) => {
      const body = textFrames(kind) + failureOf(kind);
      const { call } = serviceOf(kind, () => new Response(body, EVENT_STREAM));
      const result = await call();
      expect(result).toMatchObject({ kind: 'failed', raw: PARTIAL });
      expectServiceWords(result);
    },
  );

  test.each(kinds)('of %s: with a stop before the answer began, nothing is kept', async (kind) => {
    const { call, seen } = serviceOf(kind, () => new Response(textFrames(kind), EVENT_STREAM));
    const result = await call(AbortSignal.abort(STOP_REASON));
    expect(result).toMatchObject({ kind: 'failed', classified: { detail: STOPPED_DETAIL } });
    expectNothingKept(result);
    expect(seen.asked).toBe(0);
  });
});

describe('a call cut short after some text', { timeout: TEST_TIMEOUT_MS }, () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test.each(kinds)('of %s: by a lost connection, the text is kept', async (kind) => {
    const cut = { hasEvent: false, end: lostConnection };
    const result = await callCutShort(kind, cut);
    expect(result).toMatchObject({ kind: 'failed', classified: { errorClass: 'transient' } });
    expectTextKept(result, cut);
    expect(result).not.toHaveProperty('errorBody');
  });

  test.each(kinds)('of %s: by its caller, the text is kept', async (kind) => {
    const cut = { hasEvent: false, end: stoppedByCaller };
    const result = await callCutShort(kind, cut);
    expect(result.kind === 'failed' && result.classified).toEqual({
      errorClass: 'transient',
      detail: STOPPED_DETAIL,
    });
    expectTextKept(result, cut);
    expect(result).not.toHaveProperty('errorBody');
  });

  test.each(kinds)('of %s: by its time limit, the text is kept', async (kind) => {
    const cut = { hasEvent: false, end: endOfLimit };
    const result = await callCutShort(kind, cut);
    expect(result).toMatchObject({
      kind: 'failed',
      classified: { errorClass: 'timeout', waitedMs: LIMIT_MS },
    });
    expectTextKept(result, cut);
    expect(result).not.toHaveProperty('errorBody');
  });

  test.each(kinds)('of %s: by its time limit after an error event, both are kept', async (kind) => {
    const cut = { hasEvent: true, end: endOfLimit };
    const result = await callCutShort(kind, cut);
    expect(result).toMatchObject({ kind: 'failed', classified: { errorClass: 'timeout' } });
    expectTextKept(result, cut);
    expectServiceWords(result);
  });

  test.each(kinds)('of %s: by its caller after an error event, both are kept', async (kind) => {
    const cut = { hasEvent: true, end: stoppedByCaller };
    const result = await callCutShort(kind, cut);
    // The class cannot tell the two apart: most kinds' own failure here is a passing one too.
    expect(result.kind === 'failed' && result.classified.detail).not.toBe(STOPPED_DETAIL);
    expectTextKept(result, cut);
    expectServiceWords(result);
    expect(result).not.toMatchObject({ errorBody: expect.stringContaining('not the service') });
  });

  test.each(kinds)(
    'of %s: by a lost connection after an error event, both are kept',
    async (kind) => {
      const cut = { hasEvent: true, end: lostConnection };
      const result = await callCutShort(kind, cut);
      expectTextKept(result, cut);
      expectServiceWords(result);
    },
  );
});

describe('an answer with status 200 and no text', { timeout: TEST_TIMEOUT_MS }, () => {
  const alone = () => new Response(GATEWAY_ERROR_FRAME, EVENT_STREAM);

  test.each(kinds.filter((kind) => kind !== 'anthropic'))(
    "of %s: a gateway's error event alone is kept",
    async (kind) => {
      const result = await serviceOf(kind, alone).call();
      expect(result.kind).toBe('failed');
      expect(result).not.toHaveProperty('raw');
      expectServiceWords(result);
    },
  );

  // The SDK reads the first event of such a stream as Anthropic's own and says nothing of another.
  test("of anthropic: a gateway's error event alone is lost", async () => {
    const { call, seen } = serviceOf('anthropic', alone);
    const result = await call();
    expect(result.kind).toBe('failed');
    expectNothingKept(result);
    expect(seen.asked).toBe(1);
  });

  // The SDK looks for events in the page, finds none and drops it.
  test.each(kinds)('of %s: a page that is no stream is lost', async (kind) => {
    const { call, seen } = serviceOf(
      kind,
      () =>
        new Response(`<html><body>${MESSAGE}</body></html>`, {
          headers: { 'content-type': 'text/html' },
        }),
    );
    const result = await call();
    expect(result).toMatchObject({ kind: 'failed', classified: { errorClass: 'transient' } });
    expectNothingKept(result);
    expect(holdsPieceOf(result, KEY)).toBe(false);
    expect(seen.asked).toBe(1);
  });
});
