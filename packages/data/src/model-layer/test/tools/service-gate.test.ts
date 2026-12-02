import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { gateModel, gateOf, resetGates } from '../../tools/service-gate.ts';

beforeEach(() => {
  resetGates();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the gate of a service', () => {
  test('models tied by one key share a gate, another key has its own, a model never tied has none', () => {
    const first = {};
    const second = {};
    const other = {};
    gateModel(first, 'openai|https://api.openai.com/v1|key');
    gateModel(second, 'openai|https://api.openai.com/v1|key');
    gateModel(other, 'openai|https://api.openai.com/v1|another key');
    expect(gateOf(first)).not.toBeNull();
    expect(gateOf(second)).toBe(gateOf(first));
    expect(gateOf(other)).not.toBe(gateOf(first));
    expect(gateOf({})).toBeNull();
  });

  test('at a named rate a request waits until the oldest of that many is a minute old', async () => {
    const model = {};
    gateModel(model, 'openai|https://api.openai.com/v1|key');
    const gate = gateOf(model);
    if (gate === null) throw new Error('the model has no gate');
    // Nine tenths of three, rounded down: two a minute.
    gate.refused(0, 3);
    const start = Date.now();
    const passedAfter: number[] = [];
    const passes = (async () => {
      for (let i = 0; i < 4; i++) {
        await gate.pass();
        passedAfter.push(Date.now() - start);
      }
    })();
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    await passes;
    expect(passedAfter).toEqual([0, 200, 60_000, 60_200]);
  });
});
