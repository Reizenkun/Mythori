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
