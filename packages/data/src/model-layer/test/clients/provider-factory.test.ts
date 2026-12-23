import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { z } from 'zod';
import {
  createLanguageModel,
  providerOptionsFor,
  rememberListed,
  thinkingRoom,
  withoutOption,
} from '../../clients/provider-factory.ts';
import { structuredCall } from '../../clients/structured-call.ts';
import type { ModelInfo } from '../../types/model-list.ts';
import type { ProviderConfig } from '../../types/provider-factory.ts';

afterEach(() => {
  vi.unstubAllEnvs();
});

test('providers without a flex tier get no extra options', () => {
  expect(
    providerOptionsFor({ kind: 'anthropic' }, 'claude-haiku-5-5', { serviceTier: 'flex' }),
  ).toBeUndefined();
  expect(providerOptionsFor({ kind: 'openai' }, 'gpt-5.5', { serviceTier: 'flex' })).toEqual({
    openai: { serviceTier: 'flex' },
  });
  expect(
    providerOptionsFor({ kind: 'openrouter' }, 'z-ai/glm-5.3', { serviceTier: 'default' }),
  ).toBeUndefined();
});

test('only the named option leaves the options', () => {
  expect(withoutOption({ vn: { service_tier: 'flex' } }, 'tier')).toBeUndefined();
  expect(
    withoutOption({ openai: { serviceTier: 'flex', reasoningEffort: 'low' } }, 'tier'),
  ).toEqual({ openai: { reasoningEffort: 'low' } });
  expect(
    withoutOption({ vn: { service_tier: 'flex', reasoningEffort: 'low' } }, 'reasoning'),
  ).toEqual({ vn: { service_tier: 'flex' } });
  expect(
    withoutOption({ anthropic: { thinking: { type: 'adaptive' }, effort: 'low' } }, 'reasoning'),
  ).toBeUndefined();
  expect(
    withoutOption({ google: { thinkingConfig: { thinkingLevel: 'low' } } }, 'reasoning'),
  ).toBeUndefined();
  const plain = { vn: { user: 'u' } };
  expect(withoutOption(plain, 'tier')).toBe(plain);
});

test('reasoning goes to OpenAI as reasoningEffort', () => {
  expect(providerOptionsFor({ kind: 'openai' }, 'gpt-5.5', { reasoning: 'minimal' })).toEqual({
    openai: { reasoningEffort: 'minimal' },
  });
});

const LEVELS = ['none', 'minimal', 'low', 'medium', 'high'] as const;
const levelsOf = (kind: 'anthropic' | 'google', modelId: string) =>
  LEVELS.map((reasoning) => providerOptionsFor({ kind }, modelId, { reasoning }));

test('each level reaches Claude as its thinking: adaptive with the effort, a budget for Claude 4.5 and older, off at none', () => {
  const adaptive = (effort: string) => ({ anthropic: { thinking: { type: 'adaptive' }, effort } });
  const budget = (budgetTokens: number) => ({
    anthropic: { thinking: { type: 'enabled', budgetTokens } },
  });
  const off = { anthropic: { thinking: { type: 'disabled' } } };
  expect(levelsOf('anthropic', 'claude-haiku-5-5')).toEqual([
    off,
    adaptive('low'),
    adaptive('low'),
    adaptive('medium'),
    adaptive('high'),
  ]);
  expect(levelsOf('anthropic', 'claude-haiku-4-5')).toEqual([
    off,
    budget(1024),
    budget(1600),
    budget(4800),
    budget(12_000),
  ]);
  // Opus 5.5 always thinks: the least effort is the least it can be asked.
  expect(
    providerOptionsFor({ kind: 'anthropic' }, 'claude-opus-5-5', { reasoning: 'none' }),
  ).toEqual({ anthropic: { effort: 'low' } });
  expect(
    providerOptionsFor({ kind: 'anthropic' }, 'claude-haiku-5-5', { reasoning: null }),
  ).toBeUndefined();
});

test('each level reaches Gemini as its thinkingConfig: a budget for Gemini 2.5, off at none; a level for Gemini 3 and later, low at least', () => {
  const budget = (thinkingBudget: number) => ({ google: { thinkingConfig: { thinkingBudget } } });
  const level = (thinkingLevel: string) => ({ google: { thinkingConfig: { thinkingLevel } } });
  expect(levelsOf('google', 'gemini-2.5-flash')).toEqual([
    budget(0),
    budget(1024),
    budget(1600),
    budget(4800),
    budget(12_000),
  ]);
  expect(levelsOf('google', 'gemini-3-flash')).toEqual([
    level('low'),
    level('low'),
    level('low'),
    level('medium'),
    level('high'),
  ]);
  expect(levelsOf('google', 'gemini-4-argon')).toEqual(levelsOf('google', 'gemini-3-flash'));
});

test('a level of thinking grows the output limit by its budget, so the answer keeps its own room', () => {
  expect(thinkingRoom({ openai: { reasoningEffort: 'minimal' } })).toBe(1024);
  expect(thinkingRoom({ openai: { reasoningEffort: 'high' } })).toBe(12_000);
  expect(thinkingRoom({ anthropic: { effort: 'low' } })).toBe(1600);
});

// An adaptive Claude model was sent the effort asked even where the service's
// list said it does not take that level, and the service refused the call.
const thinkingOf = (efforts: string[], how: { adaptive: boolean; disabled: boolean }) => ({
  ...how,
  enabled: !how.adaptive,
  betweenTools: false,
  efforts,
});
const sentFor = (thinking: ReturnType<typeof thinkingOf>, reasoning: (typeof LEVELS)[number]) =>
  providerOptionsFor({ kind: 'anthropic' }, 'claude-haiku-5-5', { reasoning, thinking })?.anthropic;
const adaptiveOf = (efforts: string[]) => thinkingOf(efforts, { adaptive: true, disabled: true });

const effortRows: [string[], (typeof LEVELS)[number], string | undefined][] = [
  [['low', 'medium', 'high'], 'medium', 'medium'],
  [['low', 'medium', 'high', 'xhigh', 'max'], 'high', 'high'],
  [['low', 'high'], 'medium', 'low'],
  [['low'], 'high', 'low'],
  [['low', 'medium'], 'high', 'medium'],
  [['medium', 'high'], 'low', 'medium'],
  [['medium', 'high'], 'minimal', 'medium'],
  [['high'], 'low', 'high'],
  [['high', 'xhigh', 'max'], 'medium', 'high'],
  [[], 'medium', undefined],
  [['xhigh', 'max'], 'high', undefined],
];

test.each(effortRows)(
  'an adaptive model whose list holds %j, asked %s, is sent the effort %s: the nearest lower, else the least above, else none',
  (efforts, reasoning, effort) => {
    const expected =
      effort === undefined
        ? { thinking: { type: 'adaptive' } }
        : { thinking: { type: 'adaptive' }, effort };
    expect(sentFor(adaptiveOf(efforts), reasoning)).toStrictEqual(expected);
  },
);

const alwaysThinks = (efforts: string[]) =>
  thinkingOf(efforts, { adaptive: true, disabled: false });

test('a model that always thinks gets the least effort it takes, or its thinking alone when its list holds none, and a model on a budget its budget', () => {
  expect(sentFor(alwaysThinks(['medium', 'high']), 'none')).toStrictEqual({ effort: 'medium' });
  expect(sentFor(alwaysThinks([]), 'none')).toStrictEqual({ thinking: { type: 'adaptive' } });
  const onBudget = thinkingOf(['high'], { adaptive: false, disabled: true });
  expect(sentFor(onBudget, 'low')).toStrictEqual({
    thinking: { type: 'enabled', budgetTokens: 1600 },
  });
});

test.each([
  [
    'an adaptive model whose list holds only levels above high',
    alwaysThinks(['xhigh', 'max']),
    { thinking: { type: 'adaptive' } },
  ],
  [
    'a model that cannot stop thinking, on a budget, with no effort listed',
    thinkingOf([], { adaptive: false, disabled: false }),
    {},
  ],
])('at none, %s is sent no effort', (_, thinking, expected) => {
  expect(sentFor(thinking, 'none')).toStrictEqual(expected);
});

// A model sent adaptive thinking without an effort thinks at its own default,
// and its output limit grew by nothing for it.
const asked = (efforts: string[], reasoning: (typeof LEVELS)[number]) =>
  providerOptionsFor({ kind: 'anthropic' }, 'claude-haiku-5-5', {
    reasoning,
    thinking: adaptiveOf(efforts),
  });

test.each([
  [
    'adaptive thinking alone',
    () => thinkingRoom({ anthropic: { thinking: { type: 'adaptive' } } }),
  ],
  ['a model whose list is empty, asked medium', () => thinkingRoom(asked([], 'medium'))],
  [
    'a model whose list holds only levels above high, asked high',
    () => thinkingRoom(asked(['xhigh', 'max'], 'high')),
  ],
  [
    'a model that always thinks and lists no effort, at none',
    () => thinkingRoom({ anthropic: sentFor(alwaysThinks([]), 'none') ?? {} }),
  ],
])('%s gets the room of the highest level the program sends', (_, room) => {
  expect(room()).toBe(12_000);
});

test.each([
  ['an effort', { anthropic: { thinking: { type: 'adaptive' }, effort: 'medium' } }, 4800],
  // The SDK adds a budget to the limit itself.
  ['a budget', { anthropic: { thinking: { type: 'enabled', budgetTokens: 4800 } } }, 0],
  ['thinking off', { anthropic: { thinking: { type: 'disabled' } } }, 0],
])('%s keeps its room', (_, options, room) => {
  expect(thinkingRoom(options)).toBe(room);
});

describe('the room for thinking through a service that speaks OpenAI’s protocol', () => {
  const COMPATIBLE_URL = 'https://example.invalid/v1';

  type Listed = Pick<ModelInfo, 'reasons' | 'maxOutputTokens'>;

  interface Asked {
    reasoning?: (typeof LEVELS)[number] | null;
    isReasoningRefused?: boolean;
    /** What the service's list says of the model; left out: nothing was remembered. */
    listed?: Listed | null;
  }

  /** The room beside an answer of 8,000 tokens, for a model made for a service of `kind`. */
  function roomAt(kind: 'openrouter' | 'openai-compatible', asked: Asked): number {
    const { reasoning = null, isReasoningRefused = false, listed } = asked;
    const provider = { kind, name: kind, apiKey: 'k', baseUrl: COMPATIBLE_URL };
    const model = createLanguageModel(randomUUID(), provider, 'some/model');
    if (listed !== undefined) rememberListed(model, listed);
    const options = providerOptionsFor(provider, 'some/model', { reasoning });
    return thinkingRoom(options, { model, isReasoningRefused, answerLimit: 8000 });
  }

  test.each([
    ['minimal', 1024],
    ['low', 1600],
    ['medium', 4800],
    ['high', 12_000],
    ['none', 0],
  ] as const)(
    'OpenRouter counts the thinking, and the effort %s has the room %i',
    (reasoning, room) => {
      expect(roomAt('openrouter', { reasoning })).toBe(room);
    },
  );

  test('a model of OpenRouter that turned its reasoning option down has the room of the highest level', () => {
    expect(roomAt('openrouter', { isReasoningRefused: true })).toBe(12_000);
  });

  test.each<[string, Listed | null | undefined, number]>([
    ['says it reasons', { reasons: true, maxOutputTokens: null }, 12_000],
    ['says it does not reason', { reasons: false, maxOutputTokens: null }, 0],
    ['does not say whether it reasons', { reasons: null, maxOutputTokens: null }, 0],
    ['does not hold it', null, 0],
    ['was not read', undefined, 0],
  ])('a model of OpenRouter asked no effort, whose list %s, has its room', (_, listed, room) => {
    expect(roomAt('openrouter', { listed })).toBe(room);
  });

  test.each<[string, Asked, number, number]>([
    ['at its own default', {}, 16_384, 8384],
    ['with an answer as long as the step’s', {}, 8000, 0],
    ['with an answer shorter than the step’s', {}, 4096, 0],
    ['at a high effort', { reasoning: 'high' }, 16_384, 8384],
    ['that turned its option down', { isReasoningRefused: true }, 16_384, 8384],
  ])(
    'the room of a model of OpenRouter %s ends at the length its list gives',
    (_, asked, maxOutputTokens, room) => {
      expect(roomAt('openrouter', { ...asked, listed: { reasons: true, maxOutputTokens } })).toBe(
        room,
      );
    },
  );

  test('a service whose count of the thinking is not known has none', () => {
    const listed = { reasons: true, maxOutputTokens: null };
    const rooms = [...LEVELS, null].flatMap((reasoning) => [
      roomAt('openai-compatible', { reasoning }),
      roomAt('openai-compatible', { reasoning, isReasoningRefused: true }),
      roomAt('openai-compatible', { reasoning, listed }),
    ]);
    expect(new Set(rooms)).toEqual(new Set([0]));
  });
});

describe('the key a call sends', () => {
  const MODELS = {
    openai: 'gpt-4.1',
    anthropic: 'claude-haiku-4-5',
    google: 'gemini-2.5-flash',
    openrouter: 'some/model',
    'openai-compatible': 'some/model',
  } as const;
  type Kind = keyof typeof MODELS;
  /** The variable each SDK reads a key from when it is given none. */
  const KEY_VARIABLES = {
    openai: 'OPENAI_API_KEY',
    anthropic: 'ANTHROPIC_API_KEY',
    google: 'GOOGLE_GENERATIVE_AI_API_KEY',
  } as const;
  const SDK_KINDS = ['openai', 'anthropic', 'google'] as const;
  // Shaped like a key, so a request that carries it shows.
  const ENVIRONMENT_KEY = 'sk-environment-0123456789-not-the-services';
  const OWN_KEY = 'sk-own-0123456789abcdefghij-wxyz';
  const KEY_HEADERS = ['authorization', 'x-api-key', 'x-goog-api-key'];
  /** What a service without a key is sent in place of one: what the check of a service sends. */
  const NO_KEY_HEADERS = {
    openai: {},
    anthropic: { 'x-api-key': '' },
    google: { 'x-goog-api-key': '' },
  };

  interface Sent {
    url: string;
    headers: Record<string, string>;
  }

  /** The requests one call to a model of the service sends, each answered with an error. */
  async function requestsOf(kind: Kind, service: Partial<ProviderConfig>): Promise<Sent[]> {
    const sent: Sent[] = [];
    const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const address = url instanceof Request ? url.url : String(url);
      sent.push({ url: address, headers: Object.fromEntries(new Headers(init?.headers)) });
      return new Response('{"error":{"message":"refused for the test"}}', {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof globalThis.fetch;
    const provider: ProviderConfig = { kind, name: kind, ...service };
    // A service of its own for each call: no call waits at the gate of the one before.
    await structuredCall({
      model: createLanguageModel(randomUUID(), provider, MODELS[kind], fetch),
      system: 'Translate.',
      user: '1. αβγ жзи 字',
      schema: z.object({ n: z.number() }),
      structured: 'prompt',
    });
    return sent;
  }

  function keyHeadersOf(request: Sent | undefined): Record<string, string> {
    const headers = Object.entries(request?.headers ?? {});
    return Object.fromEntries(headers.filter(([name]) => KEY_HEADERS.includes(name)));
  }

  // A service without a key took the key of the program's own environment, and sent it there.
  test.each(SDK_KINDS)(
    'a service of %s without a key sends none from the environment',
    async (kind) => {
      vi.stubEnv(KEY_VARIABLES[kind], ENVIRONMENT_KEY);
      const requests = await requestsOf(kind, { apiKey: null });
      expect(requests).toHaveLength(1);
      expect(JSON.stringify(requests)).not.toContain(ENVIRONMENT_KEY);
      expect(keyHeadersOf(requests[0])).toEqual(NO_KEY_HEADERS[kind]);
    },
  );

  // With no key in the environment either, the SDK refused before any request.
  test.each(SDK_KINDS)(
    'a service of %s without a key is asked, though the environment has no key',
    async (kind) => {
      vi.stubEnv(KEY_VARIABLES[kind], undefined);
      const requests = await requestsOf(kind, { apiKey: null });
      expect(requests).toHaveLength(1);
      expect(keyHeadersOf(requests[0])).toEqual(NO_KEY_HEADERS[kind]);
    },
  );

  test('an OpenAI service without a key sends its own authorization header as it is', async () => {
    vi.stubEnv(KEY_VARIABLES.openai, undefined);
    const service = { apiKey: null, headers: { authorization: 'Basic own' } };
    const requests = await requestsOf('openai', service);
    expect(requests).toHaveLength(1);
    expect(keyHeadersOf(requests[0])).toEqual({ authorization: 'Basic own' });
  });

  test.each([
    ['openai', { authorization: `Bearer ${OWN_KEY}` }],
    ['anthropic', { 'x-api-key': OWN_KEY }],
    ['google', { 'x-goog-api-key': OWN_KEY }],
  ] as const)(
    'a service of %s with a key sends its own, not the environment’s',
    async (kind, sent) => {
      vi.stubEnv(KEY_VARIABLES[kind], ENVIRONMENT_KEY);
      const requests = await requestsOf(kind, { apiKey: OWN_KEY });
      expect(requests).toHaveLength(1);
      expect(keyHeadersOf(requests[0])).toEqual(sent);
    },
  );

  test.each([
    ['openai', 'OPENAI_BASE_URL', 'https://api.openai.com/v1/'],
    ['anthropic', 'ANTHROPIC_BASE_URL', 'https://api.anthropic.com/v1/'],
  ] as const)(
    'a service of %s is asked at its own address, not the environment’s',
    async (kind, variable, standard) => {
      vi.stubEnv(variable, 'http://environment.invalid/v1');
      const own = await requestsOf(kind, { apiKey: OWN_KEY, baseUrl: 'https://own.invalid/v1' });
      expect(own.map((request) => request.url.startsWith('https://own.invalid/v1/'))).toEqual([
        true,
      ]);
      const unset = await requestsOf(kind, { apiKey: OWN_KEY });
      expect(unset.map((request) => request.url.startsWith(standard))).toEqual([true]);
    },
  );

  test.each([
    ['openrouter', {}],
    ['openai-compatible', { baseUrl: 'https://own.invalid/v1' }],
  ] as const)('a service of %s without a key sends no authorization', async (kind, address) => {
    vi.stubEnv(KEY_VARIABLES.openai, ENVIRONMENT_KEY);
    const requests = await requestsOf(kind, { apiKey: null, ...address });
    expect(requests).toHaveLength(1);
    expect(keyHeadersOf(requests[0])).toEqual({});
  });
});
