import { serviceKind } from '@mythori/shared/schemas/model-services.ts';
import { translationChunkOutput } from '@mythori/shared/schemas/translation.ts';
import type { ServiceKind } from '@mythori/shared/types/model-services.ts';
import { beforeEach, describe, expect, test } from 'vitest';
import { holdsPieceOf } from '../../../../test-key-pieces/index.ts';
import { createLanguageModel } from '../../../clients/provider-factory.ts';
import { structuredCall } from '../../../clients/structured-call.ts';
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

const frame = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;
const named = (event: { type: string; [field: string]: unknown }) =>
  `event: ${event.type}\n${frame(event)}`;

const chatText = frame({
  id: 'x',
  created: 0,
  model: 'm',
  object: 'chat.completion.chunk',
  choices: [{ index: 0, delta: { role: 'assistant', content: PARTIAL }, finish_reason: null }],
});

/** The start of an answer as each kind of service streams it: its text, and no finish. */
const TEXT_FRAMES: Record<ServiceKind, string> = {
  'openai-compatible': chatText,
  openrouter: chatText,
  openai: [
    { type: 'response.created', response: { id: 'resp_1', created_at: 0, model: 'm' } },
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: { type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [] },
    },
    { type: 'response.output_text.delta', item_id: 'msg_1', output_index: 0, delta: PARTIAL },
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
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: PARTIAL } },
  ]
    .map(named)
    .join(''),
  google: frame({
    candidates: [{ content: { parts: [{ text: PARTIAL }], role: 'model' }, index: 0 }],
  }),
};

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
function serviceOf(kind: ServiceKind, answer: (signal: AbortSignal | undefined) => Response) {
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
      timeoutMs: CALL_LIMIT_MS,
      signal,
    });
  return { call, seen };
}

/** A body that sends the text and then fails with the error, once the text was read. */
function brokenAfter(text: string, error: Error): ReadableStream<Uint8Array> {
  let isSent = false;
  return new ReadableStream({
    pull(controller) {
      if (isSent) {
        controller.error(error);
        return;
      }
      isSent = true;
      controller.enqueue(new TextEncoder().encode(text));
    },
  });
}

/** A body that sends the text and then nothing, until the request is aborted. */
function heldAfter(text: string, signal: AbortSignal | undefined): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      signal?.addEventListener('abort', () => controller.error(signal.reason));
    },
  });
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
    const { call } = serviceOf(kind, () => new Response(TEXT_FRAMES[kind], EVENT_STREAM));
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
      const body = TEXT_FRAMES[kind] + failureOf(kind);
      const { call } = serviceOf(kind, () => new Response(body, EVENT_STREAM));
      const result = await call();
      expect(result).toMatchObject({ kind: 'failed', raw: PARTIAL });
      expectServiceWords(result);
    },
  );

  // The SDK gives up the text it read when the body itself fails.
  test.each(kinds)('of %s: with a lost connection, nothing is kept', async (kind) => {
    const { call } = serviceOf(
      kind,
      () => new Response(brokenAfter(TEXT_FRAMES[kind], new TypeError('terminated')), EVENT_STREAM),
    );
    const result = await call();
    expect(result).toMatchObject({ kind: 'failed', classified: { errorClass: 'transient' } });
    expectNothingKept(result);
  });

  // The reason is the caller's own: whatever it holds, no service sent it.
  test.each(kinds)('of %s: with a stop by the caller, nothing is kept', async (kind) => {
    const asked = Promise.withResolvers<void>();
    const { call } = serviceOf(kind, (signal) => {
      asked.resolve();
      return new Response(heldAfter(TEXT_FRAMES[kind], signal), EVENT_STREAM);
    });
    const stop = new AbortController();
    const pending = call(stop.signal);
    await asked.promise;
    stop.abort(Object.assign(new Error('stop'), { responseBody: 'not the service' }));
    const result = await pending;
    expect(result.kind).toBe('failed');
    expectNothingKept(result);
  });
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
