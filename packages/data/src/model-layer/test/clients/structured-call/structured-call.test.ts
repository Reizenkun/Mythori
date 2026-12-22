import { beforeEach, describe, expect, test, vi } from 'vitest';
import { z } from 'zod';
import { createLanguageModel, providerOptionsFor } from '../../../clients/provider-factory.ts';
import { callTimeLimit, STOPPED_DETAIL, structuredCall } from '../../../clients/structured-call.ts';
import { gateOf, resetGates, sleep } from '../../../tools/service-gate.ts';
import type { ScriptedReply } from '../../../types/mock.ts';
import { EARLY_TIMER_MS } from '../../elapsed.ts';
import { mockModel, scriptedModel } from '../../mock.ts';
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

// The limit of a call that a test stops: it ends first, so a stop that is not heard fails by its class.
const STOP_CALL_LIMIT_MS = 30_000;
const STOP_TEST_TIMEOUT_MS = 60_000;

// By when the call after a stopped one has reached the service: far below the 120 s its gate would hold it.
const UNHELD_LIMIT_MS = 20_000;

/** A fetch that never answers; it notes that the request went out (`asked` ends then), and when it is aborted. */
function silent() {
  const seen = { sent: false, aborted: false };
  const asked = Promise.withResolvers<void>();
  const fetch = ((_url: string | URL | Request, init?: RequestInit) =>
    new Promise<Response>((_, reject) => {
      seen.sent = true;
      asked.resolve();
      const signal = init?.signal;
      const abort = () => {
        seen.aborted = true;
        reject(signal?.reason);
      };
      // As fetch does: a request whose signal is already aborted fails at once, with no event to wait for.
      if (signal?.aborted) abort();
      else signal?.addEventListener('abort', abort);
    })) as typeof globalThis.fetch;
  return { fetch, seen, asked: asked.promise };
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

const throwing = (): never => {
  throw new Error('not to be read');
};

/** An error with words and fields a service's failure may have; the caller made it, and no service. */
const reasonOf = (message: string, fields: object): Error =>
  Object.assign(new Error(message), { responseBody: 'not the service', ...fields });

/** What a caller may give as the reason of its stop. Made anew for each test, and named by the label alone: some cannot be printed. */
const STOP_REASONS: [label: string, make: () => unknown][] = [
  ['an error with words of a content policy', () => reasonOf('the content_filter refused it', {})],
  [
    'an error with a status and words of a context limit',
    () => reasonOf('maximum context length exceeded', { statusCode: 400 }),
  ],
  ['an error with the status of a rejected key', () => reasonOf('no', { statusCode: 401 })],
  ['a time limit of its own', () => new DOMException('late', 'TimeoutError')],
  [
    'an error with the code of a lost connection',
    () => Object.assign(new Error('the content_filter refused it'), { code: 'ECONNRESET' }),
  ],
  ['a string', () => 'content_filter'],
  ['a number', () => 429],
  ['NaN', () => Number.NaN],
  ['a symbol', () => Symbol('content_filter')],
  ['null', () => null],
  ['a function', () => () => 'content_filter'],
  ['a plain object', () => ({ statusCode: 400, message: 'content_filter' })],
  ['an object without a prototype', () => Object.create(null)],
  [
    'an object that lets nothing of it be read',
    () => new Proxy({}, new Proxy({}, { get: () => throwing })),
  ],
  [
    'an object whose message cannot be read',
    () => Object.defineProperty({}, 'message', { get: throwing, enumerable: true }),
  ],
  [
    'an error whose message is a number',
    () => Object.defineProperty(new Error('no'), 'message', { value: 42 }),
  ],
];

/** A clock that moves a millisecond at every reading: a call that reads it twice reports at least one. */
function steppingClock(): { restore(): void } {
  const from = performance.now();
  let readings = 0;
  const now = vi.spyOn(performance, 'now').mockImplementation(() => {
    readings++;
    return from + readings;
  });
  return { restore: () => now.mockRestore() };
}

// What a caller stops its call with is the caller's own value. Read as a service's failure it was a
// refusal, a context too long or a key turned down, by the words it happened to hold.
describe('a stop is told by the signal, whatever its reason holds', {
  timeout: STOP_TEST_TIMEOUT_MS,
}, () => {
  beforeEach(resetGates);

  const stopped = { errorClass: 'transient', detail: STOPPED_DETAIL };

  test.each(STOP_REASONS)('%s, while the request is out', async (_, make) => {
    const { fetch, asked } = silent();
    const stop = new AbortController();
    const pending = call(fetch, { timeoutMs: STOP_CALL_LIMIT_MS, signal: stop.signal });
    await asked;
    stop.abort(make());
    const result = await pending;
    expect(result).toEqual({
      kind: 'failed',
      classified: stopped,
      usage: { ms: expect.any(Number) },
    });
    expect(result).not.toHaveProperty('errorBody');
  });

  test.each(STOP_REASONS)('%s, before the call', async (_, make) => {
    const { fetch, seen } = silent();
    const signal = AbortSignal.abort(make());
    const clock = steppingClock();
    try {
      const result = await call(fetch, { timeoutMs: STOP_CALL_LIMIT_MS, signal });
      // The clock steps at every reading, so 0 says the call ended before it read the clock, at
      // its first line.
      expect(result).toEqual({ kind: 'failed', classified: stopped, usage: { ms: 0 } });
      expect(result).not.toHaveProperty('errorBody');
      expect(seen.sent).toBe(false);
    } finally {
      clock.restore();
    }
  });

  // Read as the service's, such a reason held every later call to the model for the two minutes it names.
  test.each([
    ['a refusal over the rate', 429, 'slow down'],
    ['an overloaded service', 503, 'busy'],
  ])(
    'a reason that reads like %s holds no later call at the gate',
    async (_, statusCode, words) => {
      const first = silent();
      let sent = 0;
      const fetch: typeof globalThis.fetch = async (url, init) => {
        sent++;
        if (sent === 1) return first.fetch(url, init);
        return chatAnswer(JSON.parse(String(init?.body)) as Record<string, unknown>, ONE_LINE);
      };
      // A service of its own: a gate held by a fault here holds no other test.
      const model = createLanguageModel(`stopped-${statusCode}`, provider, 'm', fetch);
      const ask = (signal?: AbortSignal) =>
        structuredCall({
          model,
          system: 'Translate.',
          user: '1. こんにちは',
          schema,
          structured: 'prompt',
          timeoutMs: STOP_CALL_LIMIT_MS,
          signal,
        });
      const stop = new AbortController();
      const pending = ask(stop.signal);
      await first.asked;
      const responseHeaders = { 'retry-after': '120' };
      stop.abort(Object.assign(new Error(words), { statusCode, responseHeaders }));
      const result = await pending;
      const second = ask();
      await vi.waitFor(() => expect(sent).toBe(2), { timeout: UNHELD_LIMIT_MS });
      expect((await second).kind).toBe('ok');
      expect(result).toMatchObject({ kind: 'failed', classified: stopped });
    },
  );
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

/** How long the service of the test below holds each request; with the first it sets the clock back. */
const HELD_MS = 50;

/** How the service ends a request it has held; `cut` ends the call from its own side. */
type RequestEnd = (
  body: Record<string, unknown>,
  init: RequestInit,
  cut: { stop: () => void; endLimit: () => void },
) => unknown;

/** The ends of a call, each of which reads the clock for itself: how many requests are held, what a call of `ms` gives, and how the service ends a request. */
const CALL_ENDS: [label: string, held: number, given: (ms: number) => object, RequestEnd][] = [
  ['an answer', 1, () => ({ kind: 'ok' }), (body) => chatAnswer(body, ONE_LINE)],
  [
    'a connection that gives up',
    1,
    (ms) => ({ classified: { errorClass: 'timeout', waitedMs: ms } }),
    () => Promise.reject(new DOMException('The operation timed out.', 'TimeoutError')),
  ],
  [
    'the time limit',
    1,
    () => ({ classified: { waitedMs: STOP_CALL_LIMIT_MS } }),
    (_, init, { endLimit }) => {
      endLimit();
      return silent().fetch(provider.baseUrl, init);
    },
  ],
  [
    'a stop',
    1,
    () => ({ classified: { detail: STOPPED_DETAIL } }),
    (_, init, { stop }) => {
      stop();
      return silent().fetch(provider.baseUrl, init);
    },
  ],
  [
    'a refused option, then an answer without it',
    2,
    () => ({ kind: 'ok' }),
    (body) =>
      body.service_tier === undefined
        ? chatAnswer(body, ONE_LINE)
        : Response.json({ error: { message: 'no service_tier here' } }, { status: 400 }),
  ],
];

// A correction of the machine's time during a call made the call's time too small, or negative, and
// the log keeps a negative one, or one that is no whole number, as 0.
test.each(CALL_ENDS)(
  'a wall clock set back during a call leaves the call its time: %s',
  { timeout: STOP_TEST_TIMEOUT_MS },
  async (label, held, given, end) => {
    const stop = new AbortController();
    const realNow = Date.now;
    const wallClock = vi.spyOn(Date, 'now');
    const timers = vi.spyOn(globalThis, 'setTimeout');
    try {
      // The call's limit starts before the request is made, and a slow machine could end it before
      // the request is held: its timer is fired by hand.
      const endLimit = () => timers.mock.calls.find(([, ms]) => ms === STOP_CALL_LIMIT_MS)?.[0]();
      let requests = 0;
      const fetch = (async (_url: string | URL | Request, init: RequestInit = {}) => {
        requests++;
        await sleep(HELD_MS);
        wallClock.mockImplementation(() => realNow() - 10_000);
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        return end(body, init, { stop: () => stop.abort(), endLimit });
      }) as typeof globalThis.fetch;
      // A service of its own, whose gate lets every request go: a gate keeps to moments of the wall
      // clock, and would hold the second request for the ten seconds.
      const model = createLanguageModel(`clock set back, ${label}`, provider, 'm', fetch);
      const gate = gateOf(model);
      if (gate === null) throw new Error('the model has no gate');
      vi.spyOn(gate, 'pass').mockResolvedValue();
      const result = await structuredCall({
        model,
        system: 'Translate.',
        user: '1. αβγ жзи 字',
        schema,
        structured: 'prompt',
        providerOptions: providerOptionsFor(provider, 'm', { serviceTier: 'flex' }),
        timeoutMs: STOP_CALL_LIMIT_MS,
        signal: stop.signal,
      });
      const { ms } = result.usage;
      expect(requests).toBe(held);
      expect(ms).toBeGreaterThanOrEqual(held * HELD_MS - EARLY_TIMER_MS);
      expect(ms).toBeLessThan(STOP_CALL_LIMIT_MS);
      expect(ms).toSatisfy(Number.isInteger);
      expect(result).toMatchObject(given(ms));
    } finally {
      timers.mockRestore();
      wallClock.mockRestore();
    }
  },
);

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
