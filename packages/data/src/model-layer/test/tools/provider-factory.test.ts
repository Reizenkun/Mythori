import { expect, test } from 'vitest';
import { providerOptionsFor, thinkingRoom, withoutOption } from '../../tools/provider-factory.ts';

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
