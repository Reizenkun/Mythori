import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createLanguageModel } from '../../clients/provider-factory.ts';
import {
  gateKeys,
  gateModel,
  gateOf,
  namedPerMinute,
  rateHeaders,
  resetGates,
} from '../../tools/service-gate.ts';
import { elapsedMs, HOSTILE_LIMIT_MS } from '../elapsed.ts';

beforeEach(() => {
  resetGates();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the gate of a service', () => {
  /** The gate a new model of `modelId` on the service `serviceId` is tied to. */
  const gateFor = (serviceId: string, modelId: string) => {
    const model = {};
    gateModel(model, serviceId, modelId);
    const gate = gateOf(model);
    if (gate === null) throw new Error('the model has no gate');
    return gate;
  };

  test('two models of one id on one service share a gate', () => {
    expect(gateFor('service', 'model')).toBe(gateFor('service', 'model'));
  });

  test('two models of one service have a gate each', () => {
    expect(gateFor('service', 'first model')).not.toBe(gateFor('service', 'second model'));
  });

  test('one model id on two services has a gate on each', () => {
    expect(gateFor('first service', 'model')).not.toBe(gateFor('second service', 'model'));
  });

  test('a new key of a service leaves its model at the same gate', () => {
    const provider = { kind: 'openai' as const, name: 'OpenAI' };
    const before = createLanguageModel('service', { ...provider, apiKey: 'old key' }, 'model');
    const after = createLanguageModel('service', { ...provider, apiKey: 'new key' }, 'model');
    expect(gateOf(after)).not.toBeNull();
    expect(gateOf(after)).toBe(gateOf(before));
  });

  test('the key of a gate holds no key of its service', () => {
    const apiKey = 'sk-the-key-of-the-service';
    createLanguageModel(
      'service',
      { kind: 'openai-compatible', name: 'Service', baseUrl: 'https://example.invalid/v1', apiKey },
      'model',
    );
    const keys = gateKeys();
    expect(keys).toHaveLength(1);
    expect(keys.filter((key) => key.includes(apiKey))).toEqual([]);
  });

  test('a separator inside an id does not join two pairs of ids at one gate', () => {
    expect(gateFor('a', 'b|c')).not.toBe(gateFor('a|b', 'c'));
  });

  test('a model never tied has no gate', () => {
    expect(gateOf({})).toBeNull();
  });

  test('at a named rate a request waits until the oldest of that many is a minute old', async () => {
    const model = {};
    gateModel(model, 'service', 'model');
    const gate = gateOf(model);
    if (gate === null) throw new Error('the model has no gate');
    // Nine tenths of three, rounded down: two a minute.
    gate.refused(0, 3);
    const start = performance.now();
    const passedAfter: number[] = [];
    const passes = (async () => {
      for (let i = 0; i < 4; i++) {
        await gate.pass();
        passedAfter.push(performance.now() - start);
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
    gateModel(model, 'service', 'model');
    const gate = gateOf(model);
    if (gate === null) throw new Error('the model has no gate');
    const start = performance.now();
    const passedAfter: number[] = [];
    const passAndCount = async () => {
      await gate.pass();
      passedAfter.push(performance.now() - start);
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

  // A correction of the machine's time held the next request for as long as the clock was set back,
  // with no sign, and one the other way cut a refusal's pause short.
  describe('a wall clock that is moved', () => {
    const HOUR_MS = 3_600_000;

    beforeEach(() => {
      vi.setSystemTime(86_400_000);
    });

    const moveWallClock = (ms: number) => vi.setSystemTime(Date.now() + ms);

    /** Starts a request at `gate`; `isThrough` turns true when the gate lets it go. */
    const request = (gate: ReturnType<typeof gateFor>): { isThrough: boolean } => {
      const asked = { isThrough: false };
      void gate.pass().then(() => {
        asked.isThrough = true;
      });
      return asked;
    };

    test('set back before the second request: it waits the gap and no longer', async () => {
      const gate = gateFor('service', 'model');
      await gate.pass();
      moveWallClock(-HOUR_MS);
      const second = request(gate);
      await vi.advanceTimersByTimeAsync(199);
      expect(second.isThrough).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(second.isThrough).toBe(true);
    });

    test('set back while a request sleeps: a pause heard meanwhile holds it, and no longer', async () => {
      const gate = gateFor('service', 'model');
      await gate.pass();
      const second = request(gate);
      await vi.advanceTimersByTimeAsync(100);
      moveWallClock(-HOUR_MS);
      gate.heard({ waitMs: 400 });
      // The end of the gap it went to sleep for.
      await vi.advanceTimersByTimeAsync(100);
      expect(second.isThrough).toBe(false);
      await vi.advanceTimersByTimeAsync(299);
      expect(second.isThrough).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(second.isThrough).toBe(true);
    });

    test("set forward during a refusal's pause: the pause is waited out", async () => {
      const gate = gateFor('service', 'model');
      await gate.pass();
      gate.refused(60_000, undefined);
      moveWallClock(HOUR_MS);
      const second = request(gate);
      await vi.advanceTimersByTimeAsync(0);
      expect(second.isThrough).toBe(false);
      await vi.advanceTimersByTimeAsync(59_999);
      expect(second.isThrough).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(second.isThrough).toBe(true);
    });

    test("set forward during a spent count's wait: the wait is kept", async () => {
      const gate = gateFor('service', 'model');
      gate.heard({ waitMs: 700 });
      moveWallClock(HOUR_MS);
      const first = request(gate);
      await vi.advanceTimersByTimeAsync(699);
      expect(first.isThrough).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(first.isThrough).toBe(true);
    });
  });
});

// A service names such a moment by its own clock, and only the wall clock tells how far off it is.
describe("an answer's headers that name a moment", () => {
  const NOW = Date.UTC(2030, 0, 1);

  test.each([
    ['an HTTP date', { 'retry-after': new Date(NOW + 30_000).toUTCString() }, 30_000],
    [
      'Unix seconds',
      { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(NOW / 1000 + 45) },
      45_000,
    ],
  ])('%s: the wait lasts until then by the wall clock', (_, headers, waitMs) => {
    vi.setSystemTime(NOW);
    expect(rateHeaders(headers)).toEqual({ waitMs });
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
