import { randomUUIDv7 } from 'node:crypto';
import type { ModelChoiceParams } from '@mythori/shared/types/model-choices.ts';
import { describe, expect, onTestFinished, test } from 'vitest';
import { z } from 'zod';
import { encryptServiceKey, KeyUnreadableError, randomMasterKey } from '../../../keys/index.ts';
import type { ModelInfo } from '../../../model-layer/index.ts';
import { gateOf, structuredCall } from '../../../model-layer/index.ts';
import type { ServiceRow } from '../../../model-services/index.ts';
import { startServiceStub } from '../../../test-service/index.ts';
import { modelOfChoice } from '../../tools/model-of-choice.ts';

const SERVICE_KEY = 'sk-test-0123456789abcdefghij-wxyz';
const ADDRESS = 'http://127.0.0.1:8080/v1';
const masterKey = randomMasterKey();

function aService(fields: Partial<ServiceRow> = {}): ServiceRow {
  const key = encryptServiceKey(masterKey, SERVICE_KEY);
  return {
    id: randomUUIDv7(),
    workspaceId: randomUUIDv7(),
    name: 'service',
    kind: 'openai',
    baseUrl: null,
    keyCipher: key.cipher,
    keyHint: key.hint,
    headers: {},
    structuredMode: null,
    enabled: true,
    status: 'ok',
    statusDetail: null,
    checkedAt: null,
    createdAt: new Date(),
    ...fields,
  };
}

/** The service's list entry for the model: it says nothing until told. */
function anEntry(fields: Partial<ModelInfo> = {}): ModelInfo {
  return {
    id: 'model-a',
    name: null,
    contextLength: null,
    maxOutputTokens: null,
    pricing: null,
    subscription: null,
    serviceTiers: null,
    ...fields,
  };
}

interface Choice {
  service?: Partial<ServiceRow>;
  modelId?: string;
  params?: ModelChoiceParams;
  info?: ModelInfo | null;
}

function resolved(choice: Choice = {}) {
  const chosen = {
    service: aService(choice.service),
    modelId: choice.modelId ?? 'model-a',
    params: choice.params ?? {},
    info: choice.info === undefined ? null : choice.info,
  };
  return modelOfChoice(chosen, masterKey);
}

describe('the model', () => {
  test.each([
    ['anthropic', 'native'],
    ['openai', 'native'],
    ['google', 'native'],
    ['openrouter', 'prompt'],
    ['openai-compatible', 'prompt'],
  ] as const)(
    'a model of %s is asked for a schema in the %s way by default',
    (kind, structured) => {
      const baseUrl = kind === 'openai-compatible' ? ADDRESS : null;
      expect(resolved({ service: { kind, baseUrl } }).structured).toBe(structured);
    },
  );

  test("the service's own way of asking for a schema wins over its kind's", () => {
    const compatible = { kind: 'openai-compatible' as const, baseUrl: ADDRESS };
    expect(resolved({ service: { ...compatible, structuredMode: 'native' } }).structured).toBe(
      'native',
    );
    expect(resolved({ service: { structuredMode: 'prompt' } }).structured).toBe('prompt');
  });

  test('a service without a key gives its model all the same, tied to its gate', () => {
    const model = resolved({ service: { keyCipher: null, keyHint: null }, modelId: 'model-b' });
    expect(model).toMatchObject({ modelId: 'model-b', model: { modelId: 'model-b' } });
    expect(gateOf(model.model)).not.toBeNull();
  });

  test('a key encrypted with another master key cannot be read', () => {
    const keyCipher = encryptServiceKey(randomMasterKey(), SERVICE_KEY).cipher;
    expect(() => resolved({ service: { keyCipher } })).toThrow(KeyUnreadableError);
  });

  // One model a field: a fallback left in a row by hand is not carried into the model.
  test('the model has no fallback, whatever its settings hold', () => {
    const params = { fallback: { modelId: 'model-b' }, alt: 'model-c' } as ModelChoiceParams;
    const model = resolved({ params });
    expect(model).not.toHaveProperty('fallback');
    expect(model).not.toHaveProperty('alt');
  });
});

describe('the settings', () => {
  test('a temperature left out stays out, a number and null pass as they are', () => {
    expect(resolved()).not.toHaveProperty('temperature');
    expect(resolved({ params: { temperature: 0.7 } })).toHaveProperty('temperature', 0.7);
    expect(resolved({ params: { temperature: null } })).toHaveProperty('temperature', null);
  });

  test('the output limit and the calls at once pass as they are, or stay out', () => {
    const set = resolved({ params: { maxOutputTokens: 4000, callsAtOnce: 3 } });
    expect(set).toMatchObject({ maxOutputTokens: 4000, callsAtOnce: 3 });
    expect(resolved()).not.toHaveProperty('maxOutputTokens');
    expect(resolved()).not.toHaveProperty('callsAtOnce');
  });
});

describe('the tier', () => {
  const flex = { serviceTier: 'flex' } as const;

  test('a tier the list offers is asked', () => {
    const info = anEntry({ serviceTiers: ['flex', 'priority'] });
    expect(resolved({ params: flex, info }).providerOptions).toEqual({
      openai: { serviceTier: 'flex' },
    });
  });

  test('a tier the list does not offer is not asked', () => {
    const model = resolved({ params: flex, info: anEntry({ serviceTiers: ['priority'] }) });
    expect(model).not.toHaveProperty('providerOptions');
  });

  test.each([
    ['a list that says nothing of tiers', anEntry()],
    ['no entry in the list', null],
  ])('with %s, the tier is asked', (_, info) => {
    expect(resolved({ params: flex, info }).providerOptions).toEqual({
      openai: { serviceTier: 'flex' },
    });
  });
});

describe('the reasoning effort', () => {
  const effortOf = (asked: ModelChoiceParams['reasoning'], info: ModelInfo | null) =>
    resolved({ params: asked === undefined ? {} : { reasoning: asked }, info }).providerOptions;

  test('with a list that says nothing of efforts, the effort is asked as it is', () => {
    expect(effortOf('medium', anEntry())).toEqual({ openai: { reasoningEffort: 'medium' } });
  });

  test('an effort the list does not take gives way to the nearest it takes below, though one above is nearer', () => {
    const info = anEntry({ reasoningEfforts: ['minimal', 'high'] });
    expect(effortOf('medium', info)).toEqual({ openai: { reasoningEffort: 'minimal' } });
  });

  test('of two efforts as near, the lower is asked', () => {
    const info = anEntry({ reasoningEfforts: ['low', 'high'] });
    expect(effortOf('medium', info)).toEqual({ openai: { reasoningEffort: 'low' } });
  });

  test('with no effort below the one asked, the least above is asked', () => {
    const info = anEntry({ reasoningEfforts: ['medium', 'high'] });
    expect(effortOf('low', info)).toEqual({ openai: { reasoningEffort: 'medium' } });
  });

  // None is not an effort of thinking: it never stands in for one.
  test.each([
    ['medium', ['none', 'high'], 'high'],
    ['high', ['none', 'minimal'], 'minimal'],
  ] as const)('%s with a list of %j asks %s, never none', (asked, reasoningEfforts, sent) => {
    const info = anEntry({ reasoningEfforts: [...reasoningEfforts] });
    expect(effortOf(asked, info)).toEqual({ openai: { reasoningEffort: sent } });
  });

  test('none, which the list does not take, asks the least effort it takes', () => {
    const info = anEntry({ reasoningEfforts: ['low', 'high'] });
    expect(effortOf('none', info)).toEqual({ openai: { reasoningEffort: 'low' } });
  });

  test('a thinking effort with a list that takes only none asks nothing', () => {
    expect(effortOf('medium', anEntry({ reasoningEfforts: ['none'] }))).toBeUndefined();
  });

  test.each([
    ['no effort', []],
    ['only efforts of its own', ['xhigh', 'max']],
  ])('a model whose list takes %s is asked none', (_, reasoningEfforts) => {
    expect(effortOf('low', anEntry({ reasoningEfforts }))).toBeUndefined();
  });

  test('no effort chosen asks none', () => {
    expect(effortOf(undefined, anEntry({ reasoningEfforts: ['low'] }))).toBeUndefined();
  });

  // The SDK's table takes a Claude id it does not know to think adaptively at any of the three
  // efforts: a list that says the model takes only the highest is what makes medium go as high.
  test("a Claude model thinks as its list says, not as the SDK's table guesses", () => {
    const thinking = {
      adaptive: true,
      enabled: false,
      disabled: true,
      betweenTools: false,
      efforts: ['high'],
    };
    const claude = { service: { kind: 'anthropic' as const }, modelId: 'claude-later-9' };
    const params = { reasoning: 'medium' as const };
    const listed = resolved({ ...claude, params, info: anEntry({ id: claude.modelId, thinking }) });
    const expected = { anthropic: { thinking: { type: 'adaptive' }, effort: 'high' } };
    expect(listed.providerOptions).toEqual(expected);
    expect(resolved({ ...claude, params }).providerOptions).not.toEqual(expected);
  });
});

// A model of OpenRouter reasons unasked, and its thinking counts against the answer's limit.
test.each([
  ['says it reasons', anEntry({ reasons: true }), 20_000],
  ['does not hold it', null, 8000],
])('a model with nothing set, whose list %s, is asked with the limit it needs', async (...row) => {
  const [, info, limit] = row;
  const stub = await startServiceStub({
    apiKey: SERVICE_KEY,
    models: [{ id: 'model-a' }],
    chat: () => ({ kind: 'text', content: '{"n":1}' }),
  });
  onTestFinished(() => stub.close());
  const { model, structured, providerOptions } = resolved({
    service: { kind: 'openrouter', baseUrl: stub.baseUrl },
    info,
  });
  const asked = { model, structured, providerOptions, system: 'Count.', user: '1' };
  const result = await structuredCall({ ...asked, schema: z.object({ n: z.number() }) });
  expect(result).toMatchObject({ kind: 'ok', data: { n: 1 } });
  expect(stub.requests.map(({ body }) => body?.max_tokens)).toEqual([limit]);
});

describe('the price', () => {
  const prices = { input: 3, output: 15, cacheRead: 0.3 };

  test('a model the plan covers costs nothing per token', () => {
    const info = anEntry({ subscription: 'included', pricing: prices });
    expect(resolved({ info }).pricing).toEqual({ input: 0, output: 0, cacheRead: 0 });
  });

  test("a model with both prices costs the list's, its cached input too when the list says", () => {
    expect(resolved({ info: anEntry({ pricing: prices }) }).pricing).toEqual(prices);
    const uncached = { input: 3, output: 15, cacheRead: null };
    expect(resolved({ info: anEntry({ pricing: uncached }) }).pricing).toEqual(uncached);
  });

  test.each([
    ['a price missing', anEntry({ pricing: { input: 3, output: null, cacheRead: null } })],
    ['no prices', anEntry()],
    ['no entry in the list', null],
  ])('with %s, the price is unknown', (_, info) => {
    expect(resolved({ info }).pricing).toBeNull();
  });
});
