import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { z } from 'zod';
import { createLanguageModel } from '../../../tools/provider-factory.ts';
import { gateModel, gateOf, resetGates, sleep } from '../../../tools/service-gate.ts';
import { structuredCall } from '../../../tools/structured-call.ts';
import { translatorAgent } from './call-agent.ts';
import { chatAnswer } from './chat-answer.ts';

const schema = z.object({ items: z.array(z.object({ n: z.number(), text: z.string() })) });
const provider = {
  kind: 'openai-compatible' as const,
  name: 'Медленный',
  baseUrl: 'http://127.0.0.1:9/v1',
  apiKey: 'k',
};

/** How long after the `earlier` time in `at` the `later` one came: NaN when one is missing, and no comparison passes on NaN. */
const between = (at: number[], later: number, earlier: number) =>
  Number(at[later]) - Number(at[earlier]);

describe('a service that takes only so many requests a minute', () => {
  beforeEach(resetGates);

  const refusal = (said: string, retryAfter = '0.2') =>
    new Response(JSON.stringify({ error: { message: said, code: 'rate_limit_exceeded' } }), {
      status: 429,
      headers: { 'content-type': 'application/json', 'retry-after': retryAfter },
    });
  const answer = async (init?: RequestInit) =>
    chatAnswer(
      JSON.parse(String(init?.body)) as Record<string, unknown>,
      '{"items":[{"n":1,"text":"Привет"}]}',
    );
  const asker = (model: unknown) => (signal?: AbortSignal) =>
    structuredCall({
      agent: translatorAgent,
      model,
      system: 'Translate.',
      user: '1. こんにちは',
      schema,
      structured: 'prompt',
      timeoutMs: 5000,
      signal,
    });
  /** What the calls tell the gate of the model's service; what the gate makes of it is tested below. */
  const taught = (model: object) => {
    const gate = gateOf(model);
    if (gate === null) throw new Error('the model has no gate');
    return { refused: vi.spyOn(gate, 'refused'), heard: vi.spyOn(gate, 'heard') };
  };
  /**
   * When the gate let each request go: the gap it keeps is between these. Measured where the request reaches
   * the service, the SDK's work in between took up to 12 ms longer for one request than for the next on a busy
   * machine, and 488 ms of a 500 ms gap failed 2 runs of this file in 10.
   */
  const passes = (model: object) => {
    const gate = gateOf(model);
    if (gate === null) throw new Error('the model has no gate');
    const pass = gate.pass.bind(gate);
    const at: number[] = [];
    vi.spyOn(gate, 'pass').mockImplementation(async (signal?: AbortSignal) => {
      await pass(signal);
      at.push(Date.now());
    });
    return at;
  };

  test('jobs handed out together reach the service a little apart', async () => {
    let sent = 0;
    const fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      sent++;
      return answer(init);
    }) as typeof globalThis.fetch;
    const model = createLanguageModel({ ...provider, apiKey: 'gate-0' }, 'm', fetch);
    const told = taught(model);
    const passed = passes(model);
    const ask = asker(model);
    expect((await Promise.all([ask(), ask(), ask()])).map((r) => r.kind)).toEqual([
      'ok',
      'ok',
      'ok',
    ]);
    expect(sent).toBe(3);
    expect(between(passed, 1, 0)).toBeGreaterThanOrEqual(190);
    expect(between(passed, 2, 1)).toBeGreaterThanOrEqual(190);
    expect(told.refused).not.toHaveBeenCalled();
    expect(told.heard.mock.calls).toEqual([[{}], [{}], [{}]]);
  });

  test('a refused request waits at the gate and goes again, every call to the service waits with it, and they go further apart', async () => {
    const sent: number[] = [];
    let refused = false;
    const fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      sent.push(Date.now());
      if (!refused) {
        refused = true;
        // Nano GPT's answer to a burst: no rate named.
        return refusal('Too many requests. Please slow down and try again shortly.');
      }
      return answer(init);
    }) as typeof globalThis.fetch;
    const model = createLanguageModel({ ...provider, apiKey: 'gate-1' }, 'm', fetch);
    const told = taught(model);
    const passed = passes(model);
    const ask = asker(model);
    const first = ask();
    // The second call starts while the first one's refusal holds the service.
    await sleep(30);
    const results = await Promise.all([first, ask()]);
    expect(results.map((r) => r.kind)).toEqual(['ok', 'ok']);
    expect(sent).toHaveLength(3);
    // Nothing went to the service during the pause it asked for, and the two after it went half a second apart.
    expect(between(sent, 1, 0)).toBeGreaterThanOrEqual(190);
    expect(between(passed, 2, 1)).toBeGreaterThanOrEqual(490);
    expect(told.refused.mock.calls).toEqual([[200, undefined]]);
  });

  test('the rate a refusal names reaches the gate', async () => {
    let refused = false;
    const fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      if (!refused) {
        refused = true;
        return refusal('Subscription text requests are limited to 60 per minute.', '0.05');
      }
      return answer(init);
    }) as typeof globalThis.fetch;
    const model = createLanguageModel({ ...provider, apiKey: 'gate-2' }, 'm', fetch);
    const told = taught(model);
    expect((await asker(model)()).kind).toBe('ok');
    expect(told.refused.mock.calls).toEqual([[50, 60]]);
  });

  /** The answer with what a service says of its limit in its headers. */
  const said = (response: Response, headers: Record<string, string>) => {
    const all = new Headers(response.headers);
    for (const [name, value] of Object.entries(headers)) all.set(name, value);
    return new Response(response.body, { status: response.status, headers: all });
  };

  // Ten jobs at once spent a service's minute in a burst and were refused, though each answer had said how much was left.
  test('an answer that says its count is spent holds every request until the count fills again', async () => {
    const sent: number[] = [];
    const fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      sent.push(Date.now());
      const remaining = sent.length === 1 ? '0' : '50';
      return said(await answer(init), {
        'x-ratelimit-remaining-requests': remaining,
        'x-ratelimit-reset-requests': '700ms',
      });
    }) as typeof globalThis.fetch;
    const ask = asker(createLanguageModel({ ...provider, apiKey: 'gate-3' }, 'm', fetch));
    expect((await ask()).kind).toBe('ok');
    expect((await ask()).kind).toBe('ok');
    expect(between(sent, 1, 0)).toBeGreaterThanOrEqual(650);
  });

  test('requests spread over what the count has left, in any family of headers', async () => {
    const fetch = (async (_url: string | URL | Request, init?: RequestInit) =>
      said(await answer(init), {
        'x-ratelimit-remaining': '2',
        'x-ratelimit-reset': '1',
      })) as typeof globalThis.fetch;
    const model = createLanguageModel({ ...provider, apiKey: 'gate-4' }, 'm', fetch);
    const told = taught(model);
    const passed = passes(model);
    const ask = asker(model);
    expect((await Promise.all([ask(), ask(), ask()])).map((r) => r.kind)).toEqual([
      'ok',
      'ok',
      'ok',
    ]);
    // Two requests left for a second: half a second apart once the first answer said so.
    expect(between(passed, 2, 1)).toBeGreaterThanOrEqual(480);
    expect(told.heard.mock.calls).toEqual([[{ gapMs: 500 }], [{ gapMs: 500 }], [{ gapMs: 500 }]]);
  });

  test('a refusal that names its wait in milliseconds is waited that long, not the pause for one that names none', async () => {
    const sent: number[] = [];
    const fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      sent.push(Date.now());
      if (sent.length > 1) return answer(init);
      return new Response('{"error":{"message":"Too many requests"}}', {
        status: 429,
        headers: { 'content-type': 'application/json', 'retry-after-ms': '300' },
      });
    }) as typeof globalThis.fetch;
    const ask = asker(createLanguageModel({ ...provider, apiKey: 'gate-5' }, 'm', fetch));
    expect((await ask()).kind).toBe('ok');
    expect(between(sent, 1, 0)).toBeGreaterThanOrEqual(290);
    expect(between(sent, 1, 0)).toBeLessThan(1500);
  });

  // An overloaded service's 503 asked for a wait in its headers, and every job asked again after its own second of backoff, into the same overload.
  test('the wait a failed answer asks for holds every request to the service, as a refusal over the rate does', async () => {
    const sent: number[] = [];
    const fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      sent.push(Date.now());
      if (sent.length > 1) return answer(init);
      return new Response('{"error":{"message":"The service is overloaded"}}', {
        status: 503,
        headers: { 'content-type': 'application/json', 'retry-after': '0.6' },
      });
    }) as typeof globalThis.fetch;
    const ask = asker(createLanguageModel({ ...provider, apiKey: 'gate-6' }, 'm', fetch));
    expect(await ask()).toMatchObject({ kind: 'failed', classified: { errorClass: 'transient' } });
    expect((await ask()).kind).toBe('ok');
    expect(between(sent, 1, 0)).toBeGreaterThanOrEqual(550);
  });

  test('a failed answer that tells nothing of the limit leaves the gap the answers before it gave', async () => {
    const sent: number[] = [];
    const fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      sent.push(Date.now());
      if (sent.length === 2) return new Response('Bad gateway', { status: 502 });
      return said(await answer(init), { 'x-ratelimit-remaining': '2', 'x-ratelimit-reset': '1' });
    }) as typeof globalThis.fetch;
    const model = createLanguageModel({ ...provider, apiKey: 'gate-7' }, 'm', fetch);
    const passed = passes(model);
    const ask = asker(model);
    expect((await ask()).kind).toBe('ok');
    expect((await ask()).kind).toBe('failed');
    expect((await ask()).kind).toBe('ok');
    // Two requests left for a second: half a second apart, the one after the proxy's error page too.
    expect(between(passed, 2, 1)).toBeGreaterThanOrEqual(480);
  });
});

describe("what a service's refusals and answers teach its gate", () => {
  // On a fake clock the gate's waits come out exact, and no test sits through them.
  beforeEach(() => {
    resetGates();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  type Gate = NonNullable<ReturnType<typeof gateOf>>;
  const gateFor = (key: string) => {
    const model = {};
    gateModel(model, key);
    const gate = gateOf(model);
    if (gate === null) throw new Error('the model has no gate');
    return gate;
  };

  /** Lets one request through `gate`, the clock run on while it waits: how long it waited. */
  async function through(gate: Gate): Promise<number> {
    const started = Date.now();
    let isThrough = false;
    void gate.pass().then(() => (isThrough = true));
    await Promise.resolve();
    while (!isThrough) {
      vi.advanceTimersToNextTimer();
      await Promise.resolve();
    }
    return Date.now() - started;
  }

  /** How many requests the gate lets through in the minute that starts with the first one it lets go. */
  async function perMinute(gate: Gate): Promise<number> {
    await through(gate);
    const first = Date.now();
    let count = 1;
    for (;;) {
      await through(gate);
      if (Date.now() - first >= 60_000) return count;
      count++;
    }
  }

  // Ten jobs refused for one burst doubled the gap ten times: 12 requests a minute after one event, and ten minutes to come back.
  test('the refusals of one burst slow the service once, a refusal after its pause again', async () => {
    const gate = gateFor('burst');
    for (let i = 0; i < 10; i++) gate.refused(20, undefined);
    expect(await perMinute(gate)).toBe(120);
    gate.refused(20, undefined);
    expect(await perMinute(gate)).toBe(60);
  });

  // A service that names its account's 60 a minute and limits one model to about 7 refused every call eight times at 54 a minute: the named rate never let the gap widen.
  test('refusals that keep coming under a named rate slow the service below it', async () => {
    const gate = gateFor('named');
    gate.refused(20, 60);
    expect(await perMinute(gate)).toBe(54);
    // Kept to 54 a minute and refused again: 120, 60, then 30 a minute by the gap.
    for (let i = 0; i < 3; i++) {
      gate.refused(20, 60);
      await through(gate);
    }
    expect(await perMinute(gate)).toBe(30);

    // The first rate named is kept to as it is, a fast one too: the gap stays the least, 300 a minute.
    const fast = gateFor('fast');
    fast.refused(20, 500);
    expect(await perMinute(fast)).toBe(300);
  });

  // One request left for a quarter of an hour, then answers that said no count (a gateway switched upstream): every later request went 15 minutes apart until a restart.
  test('an answer that says no count ends the gap the last count gave', async () => {
    const gate = gateFor('counted');
    gate.heard({ gapMs: 15 * 60_000 });
    await through(gate);
    expect(await through(gate)).toBe(15 * 60_000);
    gate.heard({});
    expect(await through(gate)).toBe(200);
  });
});
