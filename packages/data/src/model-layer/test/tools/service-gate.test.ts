import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { gateModel, gateOf, namedPerMinute, resetGates } from '../../tools/service-gate.ts';
import { elapsedMs, HOSTILE_LIMIT_MS } from '../elapsed.ts';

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

  // Answers come back out of order when ten jobs run: a request asleep on the gap
  // of an earlier answer slept it out, while requests after it went on the narrower one.
  test('an answer that narrows the gap wakes a request waiting out the wider one', async () => {
    const model = {};
    gateModel(model, 'openai|https://api.openai.com/v1|key');
    const gate = gateOf(model);
    if (gate === null) throw new Error('the model has no gate');
    const start = Date.now();
    const passedAfter: number[] = [];
    const passAndCount = async () => {
      await gate.pass();
      passedAfter.push(Date.now() - start);
    };
    await passAndCount();
    gate.heard({ gapMs: 60_000 });
    // Not awaited: before the fix it waits the whole minute.
    void passAndCount();
    await vi.advanceTimersByTimeAsync(300);
    gate.heard({ gapMs: 200 });
    await vi.advanceTimersByTimeAsync(700);
    expect(passedAfter).toEqual([0, 300]);
  });
});

describe('the rate a refusal names', () => {
  // These tests time a reading, and vitest fakes performance.now() with the timers.
  beforeEach(() => {
    vi.useRealTimers();
  });

  // Every digit of a run began a reading of the rest of it: 60,000 digits took
  // 3.7 seconds, thousands groups 9.3, and «requests per min» over and over 4.6.
  test.each([
    ['digits', '1'.repeat(60_000)],
    ['thousands groups', `1${',111'.repeat(50_000)}`],
    ['«requests per min» over and over', 'requests per min '.repeat(30_000)],
    ['numbers and spaces', '1 '.repeat(100_000)],
    ['numbers of requests', '1 requests '.repeat(50_000)],
    ['«requests per min:» over and over', 'requests per min:'.repeat(50_000)],
    ['a number, then spaces', `1${' '.repeat(100_000)}`],
  ])('%s: read in time, and no rate', (_, text) => {
    let rate: number | undefined;
    const took = elapsedMs(() => {
      rate = namedPerMinute(text);
    });
    expect(took).toBeLessThan(HOSTILE_LIMIT_MS);
    expect(rate).toBeUndefined();
  });

  test.each([
    'limited to 60 per minute',
    '60 per min',
    '60/min',
    '60 / minute',
    '60 a minute',
    '60 each minute',
    '60 requests per minute',
    '60 requests/min',
    '60 requests / minute',
    '60per minute',
    '60 Requests Per Minute',
    '60 per\nminute',
    '60\trequests\tper\tminute',
    '60 requests a min.',
    'model gpt-4 allows 60 per minute',
    'error 429: 60 per minute',
  ])('%j names 60 a minute', (text) => {
    expect(namedPerMinute(text)).toBe(60);
  });

  test.each([
    ['1 request per minute', 1],
    ['1,200 per minute', 1200],
    ['12,345,678 per minute', 12_345_678],
    ['1,200.5 per minute', 1200.5],
    ['0.5 per minute', 0.5],
    ['007 per minute', 7],
    ['1234,567 per minute', 234_567],
    ['12,34 per minute', 34],
    ['1.2.3 per minute', 2.3],
    ['.5 per minute', 5],
    ['10 per minute, then 20 per minute', 10],
    ['5 per day and 20 per minute', 20],
    ['on requests per min (RPM): Limit 500, Used 500', 500],
    ['requests per minute: limit 1,000', 1000],
    ['Requests Per Min: LIMIT 5', 5],
    ['requests per min:limit5', 5],
    ['requests per min a: b requests per min: limit 7', 7],
    ['requests per min: limit 1234,567', 1234],
    ['60 per day; requests per min: limit 5', 5],
    ['requests per minimum: limit 9', 9],
  ])('%j names %s a minute', (text, rate) => {
    expect(namedPerMinute(text)).toBe(rate);
  });

  test.each([
    '60. per minute',
    '60, per minute',
    '0 per minute',
    '0.0 per minute',
    '60 per minutes',
    '60 per minimum',
    '60 RPM',
    '60 per day',
    '60 per-minute',
    '60 per the minute',
    '60 tokens per minute',
    'requests per min: 500',
    'requests per min (RPM) Limit 500',
    'requests per min: x: limit 5',
    'requests per min: limit 0',
    '0 per minute; requests per min: limit 5',
    'tokens per min (TPM): Limit 30000',
    '',
    'slow down',
  ])('%j names no rate', (text) => {
    expect(namedPerMinute(text)).toBeUndefined();
  });
});
