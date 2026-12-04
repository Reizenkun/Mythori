import { expect, test } from 'vitest';
import { z } from 'zod';
import { mockModel, scriptedModel } from '../../../tools/mock.ts';
import { createLanguageModel } from '../../../tools/provider-factory.ts';
import { sleep } from '../../../tools/service-gate.ts';
import { callTimeLimit, structuredCall } from '../../../tools/structured-call.ts';
import type { ScriptedReply } from '../../../types/mock.ts';
import { EARLY_TIMER_MS } from '../../elapsed.ts';
import { chatAnswer, claudeAnswer, responsesAnswer, sse } from './chat-answer.ts';

// A service that takes the request and never answers (an overloaded free
// endpoint holds it in a queue): the call gives up at its time limit and the
// request is aborted, through the AI SDK down to fetch.

const schema = z.object({ items: z.array(z.object({ n: z.number(), text: z.string() })) });
const provider = {
  kind: 'openai-compatible' as const,
  name: 'Медленный',
  baseUrl: 'http://127.0.0.1:9/v1',
  apiKey: 'k',
};

/** A fetch that never answers; it notes that the request went out, and when it is aborted. */
function silent() {
  const seen = { sent: false, aborted: false };
  const fetch = ((_url: string | URL | Request, init?: RequestInit) =>
    new Promise<Response>((_, reject) => {
      seen.sent = true;
      const signal = init?.signal;
      const abort = () => {
        seen.aborted = true;
        reject(signal?.reason);
      };
      // As fetch does: a request whose signal is already aborted fails at once, with no event to wait for.
      if (signal?.aborted) abort();
      else signal?.addEventListener('abort', abort);
    })) as typeof globalThis.fetch;
  return { fetch, seen };
}

const call = (fetch: typeof globalThis.fetch, extra: { timeoutMs: number; signal?: AbortSignal }) =>
  structuredCall({
    model: createLanguageModel('k', provider, 'm', fetch),
    system: 'Translate.',
    user: '1. こんにちは',
    schema,
    structured: 'prompt',
    ...extra,
  });

test('a service that holds the request without answering is given up at the time limit, and the request aborted', async () => {
  const { fetch, seen } = silent();
  const started = Date.now();
  // Long enough for the request to go out first, even while other tests keep the process busy.
  const result = await call(fetch, { timeoutMs: 500 });
  expect(result).toMatchObject({
    kind: 'failed',
    classified: { errorClass: 'timeout', waitedMs: 500 },
  });
  expect(Date.now() - started).toBeLessThan(5000);
  expect(seen).toEqual({ sent: true, aborted: true });
});

// A model that thinks long before it answers keeps the line silent, and a fetch with a time limit gives up
// on it with a TimeoutError: asked again it waits as long, and one scene was asked five times over as if it
// were a hiccup. Node's own five minutes without a byte end in another error, which is a timeout too.
test('a connection that gives up waiting ends the call as a timeout, sent once', async () => {
  let sent = 0;
  const fetch = (async () => {
    sent++;
    await sleep(50);
    throw new DOMException('The operation timed out.', 'TimeoutError');
  }) as unknown as typeof globalThis.fetch;
  const result = await call(fetch, { timeoutMs: 10_000 });
  expect(result).toMatchObject({ kind: 'failed', classified: { errorClass: 'timeout' } });
  expect(result.kind === 'failed' && result.classified.waitedMs).toBeGreaterThanOrEqual(
    50 - EARLY_TIMER_MS,
  );
  expect(sent).toBe(1);
});

test('stopping the run ends the call at once, and is no timeout', async () => {
  const { fetch } = silent();
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 30);
  const started = Date.now();
  const result = await call(fetch, { timeoutMs: 10_000, signal: stop.signal });
  expect(result.kind).toBe('failed');
  expect(result.kind === 'failed' && result.classified.errorClass).not.toBe('timeout');
  expect(Date.now() - started).toBeLessThan(5000);
});

/** A service that answers one line and keeps the bodies of the requests it got. */
function listening(answer: (body: Record<string, unknown>) => Response) {
  const bodies: Record<string, unknown>[] = [];
  const fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    bodies.push(body);
    return answer(body);
  }) as typeof globalThis.fetch;
  return { fetch, bodies };
}

const ONE_LINE = '{"items":[{"n":1,"text":"Привет"}]}';

// Anthropic's API reads nothing from its prompt cache unless a request marks where its unchanged start ends:
// the translation of a game of 36,518 lines on Claude models read 0 of 10.3M input tokens from the cache.
test('a Claude service is shown where the system prompt ends, so the next request reads it from the cache', async () => {
  const { fetch, bodies } = listening(() => claudeAnswer(ONE_LINE));
  const model = createLanguageModel(
    'k',
    { kind: 'anthropic', name: 'Claude', apiKey: 'k' },
    'claude-haiku-5-5',
    fetch,
  );
  const result = await structuredCall({
    model,
    system: 'Translate.',
    user: '1. こんにちは',
    schema,
  });
  expect(result.kind).toBe('ok');
  expect(bodies.at(-1)?.system).toEqual([
    { type: 'text', text: 'Translate.', cache_control: { type: 'ephemeral' } },
  ]);
});

test('another kind of service gets the system prompt as before, with the shape of the answer and no cache mark', async () => {
  const { fetch, bodies } = listening((body) => chatAnswer(body, ONE_LINE));
  const result = await structuredCall({
    model: createLanguageModel('k', provider, 'm', fetch),
    system: 'Translate.',
    user: '1. こんにちは',
    schema,
    structured: 'prompt',
  });
  expect(result.kind).toBe('ok');
  const sent = bodies.at(-1);
  const system = ((sent?.messages ?? []) as { role: string; content: string }[]).filter(
    (message) => message.role === 'system',
  );
  expect(
    system
      .map((message) => message.content)
      .join('\n')
      .startsWith('Translate.'),
  ).toBe(true);
  expect(system.map((message) => message.content).join('\n')).toContain('"items"');
  expect(JSON.stringify(sent)).not.toContain('cache');
});

// What Gemini's block looks like through OpenRouter. Taken for a passing failure, it was tried again on
// the same model, and the next model never got the scene. A stream has begun with HTTP 200 by then, so
// the block comes as one of its events.
test('a refusal that comes with HTTP 200 and no answer is a refusal, through the real SDK', async () => {
  const body = {
    id: 'gen-1',
    error: {
      message: 'Gemini blocked the request: PROHIBITED_CONTENT',
      code: 403,
      metadata: { provider_code: 'PROHIBITED_CONTENT' },
    },
  };
  const streamed = (async () => sse([body])) as unknown as typeof globalThis.fetch;
  expect(await call(streamed, { timeoutMs: 10_000 })).toMatchObject({
    kind: 'failed',
    classified: { errorClass: 'refusal' },
  });
});

// One scene's analysis hung every model: no answer came before fetch dropped the silent request, as Node's does
// after five minutes without a byte. A stream sends its first bytes at once.
test('the call asks for a stream and reads the whole answer from it', async () => {
  const bodies: Record<string, unknown>[] = [];
  const fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    bodies.push(body);
    return chatAnswer(body, '{"items":[{"n":1,"text":"Привет"}]}');
  }) as unknown as typeof globalThis.fetch;
  const result = await call(fetch, { timeoutMs: 10_000 });
  expect(bodies.map((b) => b.stream)).toEqual([true]);
  expect(result).toMatchObject({
    kind: 'ok',
    data: { items: [{ n: 1, text: 'Привет' }] },
    usage: { inputTokens: 5, outputTokens: 5 },
  });
});

test('the limit leaves a slow model room for its whole answer, and never less than five minutes', () => {
  expect(callTimeLimit(2000)).toBe(5 * 60_000);
  expect(callTimeLimit(8000)).toBe(10 * 60_000);
  expect(callTimeLimit(12_000)).toBe(15 * 60_000);
});

/** The system prompt such a model is sent, and what the call made of its answer. */
async function asked<S extends z.ZodType>(schema: S, reply: ScriptedReply, shown?: z.ZodType) {
  let system = '';
  const model = scriptedModel((request) => {
    system = request.system;
    return reply;
  });
  const result = await structuredCall({
    model,
    system: 'SYSTEM',
    user: 'user',
    schema,
    shown,
    structured: 'prompt',
  });
  return { system, result };
}

test('the answer’s shape is shown without the schema’s own bookkeeping', async () => {
  const { system, result } = await asked(
    z.object({ n: z.number().int().positive(), text: z.string() }),
    { json: { n: 1, text: 'a' } },
  );
  expect(system).toBe(
    'SYSTEM\n\nJSON schema:\n{"type":"object","properties":{"n":{"type":"integer","exclusiveMinimum":0},"text":{"type":"string"}},"required":["n","text"]}\nYou MUST answer with a JSON object that matches the JSON schema above.',
  );
  expect(result).toMatchObject({ kind: 'ok', data: { n: 1, text: 'a' } });
});

test('a narrower shape may be shown than the answer is read by: a field one request asks for in its own words is still read', async () => {
  const read = z.object({
    items: z.array(z.object({ n: z.number(), text: z.string() })),
    notes: z.array(z.string()).optional(),
  });
  const { system, result } = await asked(
    read,
    { json: { items: [{ n: 1, text: 'a' }], notes: ['for agent 1'] } },
    read.pick({ items: true }),
  );
  expect(system).not.toContain('"notes"');
  expect(result).toMatchObject({ kind: 'ok', data: { notes: ['for agent 1'] } });
});

// Answers are read as they come: one with words around its JSON is asked again, not mended.
test('words around the JSON make an answer that is not JSON', async () => {
  const answer = 'Here it is: {"n":1,"text":"a"} Done.';
  const { result } = await asked(z.object({ n: z.number(), text: z.string() }), { text: answer });
  expect(result).toMatchObject({
    kind: 'failed',
    classified: { errorClass: 'invalid_json' },
    raw: answer,
  });
});

/** What the call made of a model's answer when the service is asked for the schema itself. */
const answeredNatively = <S extends z.ZodType>(schema: S, reply: ScriptedReply) =>
  structuredCall({
    model: scriptedModel(() => reply),
    system: 'SYSTEM',
    user: 'user',
    schema,
    structured: 'native',
  });

test('a native answer that is not JSON, or JSON of another shape, is a failure that keeps the text, and nothing throws', async () => {
  const shape = z.object({ n: z.number(), text: z.string() });
  await expect(answeredNatively(shape, { text: 'not json' })).resolves.toMatchObject({
    kind: 'failed',
    classified: { errorClass: 'invalid_json' },
    raw: 'not json',
  });
  await expect(answeredNatively(shape, { json: { n: 'one' } })).resolves.toMatchObject({
    kind: 'failed',
    classified: { errorClass: 'schema_violation' },
    raw: '{"n":"one"}',
  });
});

// An OpenAI-compatible stream the service closes before it says how the answer finished brought part
// of an answer, though that part may read as JSON; the SDK's provider for such services calls it an error.
test('an OpenAI-compatible stream that ends without a finish is a passing failure, not an answer', async () => {
  const cut = (async () =>
    sse([
      {
        id: 'x',
        created: 0,
        model: 'm',
        object: 'chat.completion.chunk',
        choices: [
          { index: 0, delta: { role: 'assistant', content: ONE_LINE }, finish_reason: null },
        ],
      },
    ])) as unknown as typeof globalThis.fetch;
  expect(await call(cut, { timeoutMs: 10_000 })).toMatchObject({
    kind: 'failed',
    classified: { errorClass: 'transient' },
  });
});

// The SDK ends a Responses stream cut before the response is completed as interrupted, with no error.
test('an interrupted stream is a passing failure, though its text is a whole answer', async () => {
  const cut = (async () => responsesAnswer(ONE_LINE, 'cut')) as unknown as typeof globalThis.fetch;
  const result = await structuredCall({
    model: createLanguageModel(
      'k',
      { kind: 'openai', name: 'OpenAI', apiKey: 'k' },
      'gpt-5-mini',
      cut,
    ),
    system: 'Translate.',
    user: '1. こんにちは',
    schema,
    structured: 'native',
  });
  expect(result).toMatchObject({
    kind: 'failed',
    classified: { errorClass: 'transient', detail: expect.stringContaining('interrupted') },
  });
});

// The service's gate decides when a failed request goes again; the SDK would ask twice more by itself.
test('a request the service fails with a 500 is sent once, and the call says what the service answered', async () => {
  let sent = 0;
  const fetch = (async () => {
    sent++;
    return new Response('{"error":{"message":"Internal error"}}', {
      status: 500,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof globalThis.fetch;
  expect(await call(fetch, { timeoutMs: 10_000 })).toMatchObject({
    kind: 'failed',
    classified: { errorClass: 'transient', detail: 'HTTP 500' },
  });
  expect(sent).toBe(1);
});

test('the cached input tokens are those the model read from its cache', async () => {
  const model = mockModel({
    doGenerate: async () => ({
      content: [{ type: 'text', text: '{"n":1,"text":"a"}' }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: {
        inputTokens: { total: 10, noCache: 3, cacheRead: 7, cacheWrite: 0 },
        outputTokens: { total: 4, text: 4, reasoning: 0 },
      },
      warnings: [],
    }),
  });
  const result = await structuredCall({
    model,
    system: 'SYSTEM',
    user: 'user',
    schema: z.object({ n: z.number(), text: z.string() }),
  });
  expect(result).toMatchObject({
    kind: 'ok',
    usage: { inputTokens: 10, cachedInputTokens: 7, outputTokens: 4 },
  });
});
