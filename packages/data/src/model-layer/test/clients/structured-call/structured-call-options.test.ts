import { randomUUID } from 'node:crypto';
import type { ReasoningEffort } from '@mythori/shared/schemas/api.ts';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { createLanguageModel, providerOptionsFor } from '../../../clients/provider-factory.ts';
import { STOPPED_DETAIL, structuredCall } from '../../../clients/structured-call.ts';
import { sleep } from '../../../tools/service-gate.ts';
import type { CallParams } from '../../../types/provider-factory.ts';
import { EARLY_TIMER_MS } from '../../elapsed.ts';
import { chatAnswer, claudeAnswer, geminiAnswer, responsesAnswer } from './chat-answer.ts';
import { between, passes } from './gate-passes.ts';

// The limit of a call that a test stops: it ends first, so a stop that is not heard fails by its class.
const STOP_CALL_LIMIT_MS = 30_000;
const STOP_TEST_TIMEOUT_MS = 40_000;

// The flex tier must reach the HTTP body through the AI SDK.
test('the service tier from the step profile is sent in the request body', async () => {
  const bodies: Record<string, unknown>[] = [];
  const fakeFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    bodies.push(body);
    return chatAnswer(body, '{"items":[{"n":1,"text":"字 жзи αβγ"}]}');
  }) as typeof fetch;

  const provider = { kind: 'openrouter' as const, name: 'OpenRouter (мой)', apiKey: 'k' };
  const result = await structuredCall({
    model: createLanguageModel('k', provider, 'google/gemini-4-argon', fakeFetch),
    system: 'Translate.',
    user: '1. αβγ жзи 字',
    schema: z.object({ items: z.array(z.object({ n: z.number(), text: z.string() })) }),
    structured: 'prompt',
    providerOptions: providerOptionsFor(provider, 'google/gemini-4-argon', { serviceTier: 'flex' }),
  });

  expect(result.kind).toBe('ok');
  expect(bodies.at(-1)?.service_tier).toBe('flex');
});

/** How a refusal comes: with a status of its own, or named in a body that came with a good one and is no stream. */
type Told = 'by its status' | 'in a body with a good status';

interface Refusal {
  status: number;
  message: string;
  param: string;
}

function refusalAnswer({ status, message, param }: Refusal, told: Told): Response {
  const error = { message, type: 'invalid_request_error', param };
  return told === 'by its status'
    ? Response.json({ error }, { status })
    : Response.json({ error: { code: status, ...error } });
}

/** An OpenAI-compatible endpoint that turns down `service_tier` with `refusal`, and answers otherwise. */
function tierEndpoint(
  refusal: Refusal | null,
  params: CallParams = { serviceTier: 'flex' },
  told: Told = 'by its status',
) {
  const bodies: Record<string, unknown>[] = [];
  const fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    bodies.push(body);
    if (refusal && body[refusal.param] !== undefined) return refusalAnswer(refusal, told);
    return chatAnswer(body, '{"items":[{"n":1,"text":"字 жзи αβγ"}]}');
  }) as typeof globalThis.fetch;
  const provider = {
    kind: 'openai-compatible' as const,
    name: 'nano-gpt',
    apiKey: 'k',
    baseUrl: 'https://example.invalid/v1',
  };
  const call = () =>
    structuredCall({
      model: createLanguageModel('k', provider, 'some/model', fetch),
      system: 'Translate.',
      user: '1. αβγ жзи 字',
      schema: z.object({ items: z.array(z.object({ n: z.number(), text: z.string() })) }),
      structured: 'prompt',
      providerOptions: providerOptionsFor(provider, 'some/model', params),
    });
  return { bodies, call };
}

test('a model without Flex answers the same call on the ordinary tier', async () => {
  const endpoint = tierEndpoint({
    status: 400,
    message: "The service_tier 'flex' is not available for this model.",
    param: 'service_tier',
  });
  const result = await endpoint.call();
  expect(result.kind).toBe('ok');
  expect(endpoint.bodies.map((b) => b.service_tier ?? null)).toEqual(['flex', null]);
});

/** One model that turns Flex down with `refusal` before it answers, as one run's chunks share it; with which tier each request was sent, and when its gate let each go. */
function sharedModel(
  refusal: { status: number; message: string },
  apiKey: string,
  told: Told = 'by its status',
) {
  const sent: { tier: unknown }[] = [];
  const fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    sent.push({ tier: body.service_tier ?? null });
    if (body.service_tier === undefined)
      return chatAnswer(body, '{"items":[{"n":1,"text":"字 жзи αβγ"}]}');
    // A refusal not read as the tier's waits at the gate and comes again with the tier: a failure
    // ends such a call at once.
    const isRepeated = sent.at(-2)?.tier === 'flex';
    if (told === 'in a body with a good status' && isRepeated)
      return Response.json(
        { error: { message: 'asked with Flex twice in a row' } },
        { status: 500 },
      );
    await sleep(100);
    return refusalAnswer({ ...refusal, param: 'service_tier' }, told);
  }) as typeof globalThis.fetch;
  const provider = {
    kind: 'openai-compatible' as const,
    name: 'nano-gpt',
    apiKey,
    baseUrl: 'https://example.invalid/v1',
  };
  const model = createLanguageModel(apiKey, provider, 'some/model', fetch);
  const passed = passes(model);
  const call = () =>
    structuredCall({
      model,
      system: 'Translate.',
      user: '1. αβγ жзи 字',
      schema: z.object({ items: z.array(z.object({ n: z.number(), text: z.string() })) }),
      structured: 'prompt',
      providerOptions: providerOptionsFor(provider, 'some/model', { serviceTier: 'flex' }),
    });
  return { sent, call, passed };
}

// A model without Flex whose list names no tiers: each chunk of a run cost two requests, the first always refused,
// and the second went past the service's gate, neither spaced nor counted, its refused half missing from the call's time.
test('a model that does not take Flex is asked without it from then on, and the request without it waits its turn at the gate', async () => {
  const model = sharedModel(
    { status: 400, message: "The service_tier 'flex' is not available for this model." },
    'no-flex',
  );
  const first = await model.call();
  expect(first.kind).toBe('ok');
  expect(first.usage.ms).toBeGreaterThanOrEqual(100 - EARLY_TIMER_MS);
  expect((await model.call()).kind).toBe('ok');
  expect(model.sent.map((s) => s.tier)).toEqual(['flex', null, null]);
  expect(model.passed).toHaveLength(3);
  expect(between(model.passed, 1, 0)).toBeGreaterThanOrEqual(190);
});

test('Flex with no room for now is asked again on the next call', async () => {
  const model = sharedModel(
    {
      status: 429,
      message: 'Resource unavailable for the flex tier. Please retry or use the default tier.',
    },
    'flex-busy',
  );
  expect((await model.call()).kind).toBe('ok');
  expect((await model.call()).kind).toBe('ok');
  expect(model.sent.map((s) => s.tier)).toEqual(['flex', null, 'flex', null]);
});

test('other request errors are not repeated on the ordinary tier', async () => {
  const endpoint = tierEndpoint({
    status: 400,
    message: 'Invalid value for temperature.',
    param: 'temperature',
  });
  expect((await endpoint.call()).kind).toBe('failed');
  expect(endpoint.bodies).toHaveLength(1);
});

test('the reasoning effort reaches the request body, and a model that refuses it answers without it', async () => {
  const sent = tierEndpoint(null, { reasoning: 'low' });
  expect((await sent.call()).kind).toBe('ok');
  expect(sent.bodies[0]?.reasoning_effort).toBe('low');

  const refused = tierEndpoint(
    {
      status: 400,
      message: 'This model does not support reasoning_effort.',
      param: 'reasoning_effort',
    },
    { serviceTier: 'flex', reasoning: 'none' },
  );
  expect((await refused.call()).kind).toBe('ok');
  expect(refused.bodies.map((b) => [b.service_tier ?? null, b.reasoning_effort ?? null])).toEqual([
    ['flex', 'none'],
    ['flex', null],
  ]);
});

describe('a refusal named in a body that came with a good status and is no stream', () => {
  const told: Told = 'in a body with a good status';
  const NO_FLEX = "The service_tier 'flex' is not available for this model.";

  test('a model without Flex answers the same call on the ordinary tier', async () => {
    const refusal = { status: 400, message: NO_FLEX, param: 'service_tier' };
    const endpoint = tierEndpoint(refusal, { serviceTier: 'flex' }, told);
    expect((await endpoint.call()).kind).toBe('ok');
    expect(endpoint.bodies.map((b) => b.service_tier ?? null)).toEqual(['flex', null]);
  });

  test('such a model is asked without Flex from then on', async () => {
    const model = sharedModel({ status: 400, message: NO_FLEX }, 'no-flex-in-body', told);
    expect((await model.call()).kind).toBe('ok');
    expect((await model.call()).kind).toBe('ok');
    expect(model.sent.map((s) => s.tier)).toEqual(['flex', null, null]);
    expect(model.passed).toHaveLength(3);
  });

  test('Flex with no room for now is asked again on the next call', async () => {
    const message = 'Resource unavailable for the flex tier. Please retry or use the default tier.';
    const model = sharedModel({ status: 429, message }, 'flex-busy-in-body', told);
    expect((await model.call()).kind).toBe('ok');
    expect((await model.call()).kind).toBe('ok');
    expect(model.sent.map((s) => s.tier)).toEqual(['flex', null, 'flex', null]);
    expect(model.passed).toHaveLength(4);
  });

  test('another request error is not repeated', async () => {
    const refusal = {
      status: 400,
      message: 'Invalid value for temperature.',
      param: 'temperature',
    };
    const endpoint = tierEndpoint(refusal, { serviceTier: 'flex' }, told);
    expect((await endpoint.call()).kind).toBe('failed');
    expect(endpoint.bodies).toHaveLength(1);
  });

  test('a model that refuses the reasoning effort answers without it', async () => {
    const refusal = {
      status: 400,
      message: 'This model does not support reasoning_effort.',
      param: 'reasoning_effort',
    };
    const endpoint = tierEndpoint(refusal, { serviceTier: 'flex', reasoning: 'none' }, told);
    expect((await endpoint.call()).kind).toBe('ok');
    const asked = endpoint.bodies.map((b) => [b.service_tier ?? null, b.reasoning_effort ?? null]);
    expect(asked).toEqual([
      ['flex', 'none'],
      ['flex', null],
    ]);
  });
});

const TRANSLATED = '{"items":[{"n":1,"text":"字 жзи αβγ"}]}';

test('a stop whose reason reads like a refused option turns no option down', {
  timeout: STOP_TEST_TIMEOUT_MS,
}, async () => {
  const bodies: Record<string, unknown>[] = [];
  const asked = Promise.withResolvers<void>();
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    bodies.push(body);
    if (bodies.length > 1) return chatAnswer(body, TRANSLATED);
    // The first request is held until it is stopped, and fails with the reason, as fetch does.
    return new Promise((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      asked.resolve();
    });
  };
  const provider = {
    kind: 'openai-compatible' as const,
    name: 'nano-gpt',
    apiKey: 'k',
    baseUrl: 'https://example.invalid/v1',
  };
  const model = createLanguageModel(randomUUID(), provider, 'some/model', fetch);
  const call = (signal?: AbortSignal) =>
    structuredCall({
      model,
      system: 'Translate.',
      user: '1. αβγ жзи 字',
      schema: z.object({ items: z.array(z.object({ n: z.number(), text: z.string() })) }),
      structured: 'prompt',
      providerOptions: providerOptionsFor(provider, 'some/model', { reasoning: 'none' }),
      timeoutMs: STOP_CALL_LIMIT_MS,
      signal,
    });
  const stop = new AbortController();
  const pending = call(stop.signal);
  await asked.promise;
  stop.abort(
    Object.assign(new Error('This model does not support reasoning_effort.'), { statusCode: 400 }),
  );
  const result = await pending;
  expect((await call()).kind).toBe('ok');
  expect(bodies.map((body) => body.reasoning_effort ?? null)).toEqual(['none', 'none']);
  expect(result).toMatchObject({
    kind: 'failed',
    classified: { errorClass: 'transient', detail: STOPPED_DETAIL },
  });
});

describe('the options a result names as left out', () => {
  type Body = Record<string, unknown>;

  /** The refusal of a request that sets `param`, null for one that does not. */
  const refusedFor = (body: Body, param: string, status = 400) =>
    body[param] === undefined
      ? null
      : refusalAnswer({ status, message: `No ${param} now.`, param }, 'by its status');
  const reasoningRefused = (body: Body) => refusedFor(body, 'reasoning_effort');

  /** Two calls of one model, whose service answers a request, counted from 1, by `refusal` or else as asked. */
  async function twoCalls(
    params: CallParams,
    refusal: (body: Body, request: number) => Response | null,
    finish = 'stop',
  ) {
    let requests = 0;
    const fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Body;
      requests += 1;
      return refusal(body, requests) ?? chatAnswer(body, TRANSLATED, finish);
    }) as typeof globalThis.fetch;
    const provider = { kind: 'openrouter' as const, name: 'stub', apiKey: 'k' };
    const model = createLanguageModel(randomUUID(), provider, 'some/model', fetch);
    const call = () =>
      structuredCall({
        model,
        system: 'Translate.',
        user: '1. αβγ жзи 字',
        schema: z.object({ items: z.array(z.object({ n: z.number(), text: z.string() })) }),
        structured: 'prompt',
        providerOptions: providerOptionsFor(provider, 'some/model', params),
      });
    return { first: await call(), next: await call(), requests };
  }

  test('a model that refuses reasoning: the next call names it too, asked once', async () => {
    const { first, next, requests } = await twoCalls({ reasoning: 'none' }, reasoningRefused);
    const named = { kind: 'ok', leftOut: ['reasoning'] };
    expect([first, next]).toMatchObject([named, named]);
    expect(requests).toBe(3);
  });

  test('a model that refuses nothing: none', async () => {
    const { first } = await twoCalls({ serviceTier: 'flex', reasoning: 'low' }, () => null);
    expect(first).not.toHaveProperty('leftOut');
  });

  test('a model without Flex: the tier, in the next call too', async () => {
    const params: CallParams = { serviceTier: 'flex' };
    const { first, next } = await twoCalls(params, (body) => refusedFor(body, 'service_tier'));
    expect([first, next]).toMatchObject([{ leftOut: ['tier'] }, { leftOut: ['tier'] }]);
  });

  test('Flex with no room for now: the tier, and none once Flex answers', async () => {
    const { first, next } = await twoCalls({ serviceTier: 'flex' }, (body, request) =>
      request === 1 ? refusedFor(body, 'service_tier', 429) : null,
    );
    expect(first).toMatchObject({ kind: 'ok', leftOut: ['tier'] });
    expect(next).not.toHaveProperty('leftOut');
  });

  test('a model that refuses reasoning and then Flex: both, the tier first', async () => {
    const params: CallParams = { serviceTier: 'flex', reasoning: 'none' };
    const refusal = (body: Body) => reasoningRefused(body) ?? refusedFor(body, 'service_tier');
    const named = { kind: 'ok', leftOut: ['tier', 'reasoning'] };
    const { first, next } = await twoCalls(params, refusal);
    expect([first, next]).toMatchObject([named, named]);
  });

  test('an answer cut off by its length after the refusal: the failure names it', async () => {
    const { first } = await twoCalls({ reasoning: 'none' }, reasoningRefused, 'length');
    const classified = { errorClass: 'truncated' };
    expect(first).toMatchObject({ kind: 'failed', classified, leftOut: ['reasoning'] });
  });
});

/** A Claude or Gemini endpoint that answers, and turns down a request that carries thinking with `refusal`. */
function thinkingEndpoint(
  kind: 'anthropic' | 'google',
  modelId: string,
  reasoning: ReasoningEffort,
  refusal: string | null = null,
) {
  const bodies: Record<string, unknown>[] = [];
  const fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    bodies.push(body);
    const carriesThinking =
      kind === 'anthropic'
        ? body.thinking !== undefined
        : (body.generationConfig as Record<string, unknown>).thinkingConfig !== undefined;
    if (refusal && carriesThinking) {
      const error =
        kind === 'anthropic'
          ? { type: 'error', error: { type: 'invalid_request_error', message: refusal } }
          : { error: { code: 400, message: refusal, status: 'INVALID_ARGUMENT' } };
      return new Response(JSON.stringify(error), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    }
    return kind === 'anthropic' ? claudeAnswer(TRANSLATED) : geminiAnswer(TRANSLATED);
  }) as typeof globalThis.fetch;
  const provider = { kind, name: kind, apiKey: `${modelId}-${reasoning}-${refusal ?? ''}` };
  const model = createLanguageModel(provider.apiKey, provider, modelId, fetch);
  const call = () =>
    structuredCall({
      model,
      system: 'Translate.',
      user: '1. αβγ жзи 字',
      schema: z.object({ items: z.array(z.object({ n: z.number(), text: z.string() })) }),
      structured: 'native',
      maxOutputTokens: 8000,
      providerOptions: providerOptionsFor(provider, modelId, { reasoning }),
    });
  return { bodies, call };
}

test('Claude is sent its thinking as the API takes it, and the thinking leaves the answer the step’s whole output limit', async () => {
  const adaptive = thinkingEndpoint('anthropic', 'claude-haiku-5-5', 'medium');
  expect((await adaptive.call()).kind).toBe('ok');
  expect(adaptive.bodies[0]).toMatchObject({
    thinking: { type: 'adaptive' },
    output_config: { effort: 'medium' },
    max_tokens: 12_800,
  });

  const alwaysThinks = thinkingEndpoint('anthropic', 'claude-opus-5-5', 'none');
  expect((await alwaysThinks.call()).kind).toBe('ok');
  expect(alwaysThinks.bodies[0]).toMatchObject({
    output_config: { effort: 'low' },
    max_tokens: 9600,
  });

  const onBudget = thinkingEndpoint('anthropic', 'claude-haiku-4-5', 'high');
  expect((await onBudget.call()).kind).toBe('ok');
  expect(onBudget.bodies[0]).toMatchObject({
    thinking: { type: 'enabled', budget_tokens: 12_000 },
    max_tokens: 20_000,
  });
  // The API takes no temperature beside thinking, and the SDK leaves the step's out.
  expect(onBudget.bodies[0]?.temperature).toBeUndefined();

  const sonnetOff = thinkingEndpoint('anthropic', 'claude-sonnet-5-5', 'none');
  expect((await sonnetOff.call()).kind).toBe('ok');
  expect(sonnetOff.bodies[0]?.thinking).toEqual({ type: 'between_tools' });
});

test('Gemini is sent its thinkingConfig, and the thinking leaves the answer the step’s whole output limit', async () => {
  const onBudget = thinkingEndpoint('google', 'gemini-2.5-flash', 'high');
  expect((await onBudget.call()).kind).toBe('ok');
  expect(onBudget.bodies[0]?.generationConfig).toMatchObject({
    thinkingConfig: { thinkingBudget: 12_000 },
    maxOutputTokens: 20_000,
  });

  const leveled = thinkingEndpoint('google', 'gemini-3-flash', 'medium');
  expect((await leveled.call()).kind).toBe('ok');
  expect(leveled.bodies[0]?.generationConfig).toMatchObject({
    thinkingConfig: { thinkingLevel: 'medium' },
    maxOutputTokens: 12_800,
  });
});

test('a model that refuses its thinking setting is asked again without it, and from then on, with the step’s own limit', async () => {
  const claude = thinkingEndpoint(
    'anthropic',
    'claude-haiku-4-5',
    'high',
    'thinking: this model does not support extended thinking.',
  );
  expect((await claude.call()).kind).toBe('ok');
  expect((await claude.call()).kind).toBe('ok');
  expect(claude.bodies.map((b) => [b.thinking ?? null, b.max_tokens])).toEqual([
    [{ type: 'enabled', budget_tokens: 12_000 }, 20_000],
    [null, 8000],
    [null, 8000],
  ]);

  const gemini = thinkingEndpoint(
    'google',
    'gemini-2.5-pro',
    'none',
    'Budget 0 is invalid. This model only works in thinking mode.',
  );
  expect((await gemini.call()).kind).toBe('ok');
  expect(
    gemini.bodies.map(
      (b) => (b.generationConfig as Record<string, unknown>).thinkingConfig ?? null,
    ),
  ).toEqual([{ thinkingBudget: 0 }, null]);
});

/** A schema asked of a Claude or an OpenAI model natively: what the call made of the answer, and the request's body. */
async function askedNatively(kind: 'anthropic' | 'openai', modelId: string) {
  const bodies: Record<string, unknown>[] = [];
  const fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return kind === 'anthropic' ? claudeAnswer('{"n":1}') : responsesAnswer('{"n":1}');
  }) as typeof globalThis.fetch;
  const result = await structuredCall({
    model: createLanguageModel(
      `native-${kind}`,
      { kind, name: kind, apiKey: `native-${kind}` },
      modelId,
      fetch,
    ),
    system: 'Translate.',
    user: '1. αβγ жзи 字',
    schema: z.object({ n: z.number(), note: z.string().optional() }),
    structured: 'native',
  });
  return { result, body: bodies[0] };
}

// OpenAI's strict mode wants every field of a schema in `required`, and zod leaves an optional one out:
// every schema with an optional field would be refused, and the role held as if its settings were wrong.
test('OpenAI is asked for a schema with an optional field without strict mode, and the schema reads the answer', async () => {
  const { result, body } = await askedNatively('openai', 'gpt-5-mini');
  expect(result).toMatchObject({ kind: 'ok', data: { n: 1 } });
  expect(body?.text).toMatchObject({ format: { type: 'json_schema', strict: false } });
});

test('Claude is asked for the schema as before: nothing of OpenAI’s strict mode reaches it', async () => {
  const { result, body } = await askedNatively('anthropic', 'claude-haiku-4-5');
  expect(result).toMatchObject({ kind: 'ok', data: { n: 1 } });
  expect(body?.output_config).toMatchObject({ format: { type: 'json_schema' } });
  expect(JSON.stringify(body)).not.toContain('strict');
});

/** For each kind of service, a model the SDK sends a temperature to when the call sets one. */
const TEMPERATURE_MODELS = {
  openai: 'gpt-4.1',
  anthropic: 'claude-haiku-4-5',
  google: 'gemini-2.5-flash',
  openrouter: 'some/model',
  'openai-compatible': 'some/model',
} as const;
type TemperatureKind = keyof typeof TEMPERATURE_MODELS;

/** The body of the one request a call to a model of `kind` sends, as text; `'unset'`: the call sets no temperature. */
async function bodySent(kind: TemperatureKind, temperature: number | null | 'unset') {
  const bodies: string[] = [];
  const fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = String(init?.body);
    bodies.push(body);
    if (kind === 'anthropic') return claudeAnswer('{"n":1}');
    if (kind === 'google') return geminiAnswer('{"n":1}');
    if (kind === 'openai') return responsesAnswer('{"n":1}');
    return chatAnswer(JSON.parse(body) as Record<string, unknown>, '{"n":1}');
  }) as typeof globalThis.fetch;
  const baseUrl = kind === 'openai-compatible' ? 'https://example.invalid/v1' : null;
  // A service of its own for each call: no call waits at the gate of the one before.
  const model = createLanguageModel(
    randomUUID(),
    { kind, name: kind, apiKey: 'k', baseUrl },
    TEMPERATURE_MODELS[kind],
    fetch,
  );
  const result = await structuredCall({
    model,
    system: 'Translate.',
    user: '1. αβγ жзи 字',
    schema: z.object({ n: z.number() }),
    structured: 'prompt',
    ...(temperature === 'unset' ? {} : { temperature }),
  });
  expect(result.kind).toBe('ok');
  expect(bodies).toHaveLength(1);
  return bodies[0] ?? '';
}

test('a call that sets no temperature sends the default, and one that sets it sends its own, zero too', async () => {
  const sent = async (temperature: number | 'unset') =>
    (JSON.parse(await bodySent('openai-compatible', temperature)) as { temperature?: unknown })
      .temperature;
  expect(await sent('unset')).toBe(0.3);
  expect(await sent(0.7)).toBe(0.7);
  expect(await sent(0)).toBe(0);
});

// A model chosen with no temperature (one that refuses any) is sent none, not the default.
test.each(Object.keys(TEMPERATURE_MODELS) as TemperatureKind[])(
  'a call to %s with the temperature null sends none',
  async (kind) => {
    // The same model is sent the default when the call sets nothing: the null is what leaves it out.
    expect(await bodySent(kind, 'unset')).toContain('"temperature"');
    expect(await bodySent(kind, null)).not.toContain('"temperature"');
  },
);
