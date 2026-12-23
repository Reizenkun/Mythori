import { getEventListeners } from 'node:events';
import { MACHINE_CONTRACT, MACHINE_HELLO_PATH } from '@mythori/shared/contract/machine-link.ts';
import type { HelloAnswer, MachineHello } from '@mythori/shared/types/machine-link.ts';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { HELLO_DEADLINE_MS, sayHello } from '../../clients/hello.ts';
import type { DataAddress } from '../../types/data-link.ts';
import { fakeStream, stubFetch } from '../fake-data.ts';

const ADDRESS: DataAddress = { baseUrl: 'http://127.0.0.1:4100', token: 'token-a' };
const MARKED_TOKEN = 'marked-token-9a42';

// The two halves of a token around a character no header value may hold.
const TOKEN_START = 'token-start-6b1e';
const TOKEN_END = 'token-end-c93f';
const UNSENDABLE_TOKENS = [
  { name: 'a line feed', token: `${TOKEN_START}\n${TOKEN_END}` },
  { name: 'a carriage return', token: `${TOKEN_START}\r${TOKEN_END}` },
  { name: 'a NUL', token: `${TOKEN_START}\0${TOKEN_END}` },
  { name: 'a character beyond Latin-1', token: `${TOKEN_START}\u0101${TOKEN_END}` },
];
const HELLO: MachineHello = {
  programVersion: '0.4.0',
  system: 'windows-x64',
  contract: MACHINE_CONTRACT,
};
const JSON_TYPE = 'application/json';
const UNREADABLE = "data's answer to hello is unreadable";
const SILENT = 'data did not answer hello in 10 s';

type FetchCall = Parameters<typeof fakeStream>[0];

interface Outcome {
  answer: HelloAnswer | null;
  error: Error | null;
}

// Only the timers the code under test sets: the streams keep running.
function useFakeTimers(): void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
}

async function outcomeOf(saying: Promise<HelloAnswer>): Promise<Outcome> {
  try {
    return { answer: await saying, error: null };
  } catch (error) {
    return { answer: null, error: error as Error };
  }
}

// Says hello and moves the clock by `waitMs`: not at all for an answer that comes, the whole
// deadline for one that never does. A timer left behind by an answer that came still shows.
async function sayAfter(waitMs: number, address: DataAddress = ADDRESS): Promise<Outcome> {
  const saying = outcomeOf(sayHello(address, HELLO));
  await vi.advanceTimersByTimeAsync(waitMs);
  return saying;
}

function answerJson(text: string): Response {
  return new Response(text, { headers: { 'content-type': JSON_TYPE } });
}

function messagesOf(error: unknown): string[] {
  const messages: string[] = [];
  let current = error;
  while (current instanceof Error) {
    messages.push(current.message);
    current = current.cause;
  }
  return messages;
}

const failures = [
  {
    name: 'a refused token',
    answer: () => Response.json({ error: { code: 'auth.token_invalid' } }, { status: 401 }),
    message: 'data refused hello: 401 auth.token_invalid',
    waitMs: 0,
  },
  {
    name: 'a refused hello',
    answer: () =>
      Response.json(
        {
          error: {
            code: 'request.invalid',
            on: 'body',
            issues: [{ path: 'contract', message: 'Too small: expected number to be >0' }],
          },
        },
        { status: 422 },
      ),
    message: 'data refused hello: 422 request.invalid',
    waitMs: 0,
  },
  {
    name: 'a server error that is not JSON',
    answer: () => new Response('Internal Server Error', { status: 500 }),
    message: 'data refused hello: 500',
    waitMs: 0,
  },
  {
    name: 'a connection that cannot be made',
    answer: (): Response => {
      const cause = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:4100'), {
        code: 'ECONNREFUSED',
      });
      throw new TypeError('fetch failed', { cause });
    },
    message: 'data cannot be reached: ECONNREFUSED',
    waitMs: 0,
  },
  {
    name: 'no answer',
    answer: () => Promise.withResolvers<Response>().promise,
    message: SILENT,
    waitMs: HELLO_DEADLINE_MS,
  },
  {
    name: 'a body that never ends',
    answer: (call: FetchCall) => fakeStream(call, { contentType: JSON_TYPE }).response,
    message: SILENT,
    waitMs: HELLO_DEADLINE_MS,
  },
  {
    name: 'a refusal whose body never ends',
    answer: (call: FetchCall) => fakeStream(call, { status: 500, contentType: JSON_TYPE }).response,
    message: SILENT,
    waitMs: HELLO_DEADLINE_MS,
  },
];

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('sayHello', () => {
  test('posts the hello as JSON with the launch token', async () => {
    useFakeTimers();
    const calls = stubFetch(() => Response.json({ compatible: true }));
    await sayAfter(0);
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe(`${ADDRESS.baseUrl}${MACHINE_HELLO_PATH}`);
    expect(call?.method).toBe('POST');
    expect(call?.headers.get('x-launch-token')).toBe(ADDRESS.token);
    expect(call?.headers.get('content-type')).toBe(JSON_TYPE);
    expect(JSON.parse(call?.body ?? '')).toEqual(HELLO);
  });

  // A followed redirect would carry the token to wherever it points: fetch drops only its own
  // credentials on the way.
  test('follows no redirect, and one ends as an unreachable data without the token', async () => {
    useFakeTimers();
    const calls = stubFetch(() => {
      throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') });
    });
    const { error } = await sayAfter(0, { ...ADDRESS, token: MARKED_TOKEN });
    expect(calls[0]?.redirect).toBe('error');
    expect(error?.message).toBe('data cannot be reached: unexpected redirect');
    for (const message of messagesOf(error)) {
      expect(message).not.toContain(MARKED_TOKEN);
    }
    expect(vi.getTimerCount()).toBe(0);
  });

  test.each([{ compatible: true }, { compatible: false, reason: 'machine_older' }])(
    'returns the answer %j and leaves no timer',
    async (answer) => {
      useFakeTimers();
      stubFetch(() => Response.json(answer));
      const outcome = await sayAfter(0);
      expect(outcome).toEqual({ answer, error: null });
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  test.each(['{}', '{"compatible":false}', 'not JSON'])(
    'an answer of %j throws as unreadable and leaves no timer',
    async (text) => {
      useFakeTimers();
      stubFetch(() => answerJson(text));
      const { error } = await sayAfter(0);
      expect(error?.message).toBe(UNREADABLE);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  test.each(failures)(
    '$name throws its reason and leaves no timer',
    async ({ answer, message, waitMs }) => {
      useFakeTimers();
      stubFetch(answer);
      const { error } = await sayAfter(waitMs);
      expect(error?.message).toBe(message);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  test.each(failures)('$name keeps the token out of every message', async ({ answer, waitMs }) => {
    useFakeTimers();
    stubFetch(answer);
    const { error } = await sayAfter(waitMs, { ...ADDRESS, token: MARKED_TOKEN });
    const messages = messagesOf(error);
    expect(messages.length).toBeGreaterThan(0);
    for (const message of messages) {
      expect(message).not.toContain(MARKED_TOKEN);
    }
  });

  test.each([
    { name: 'no answer', answer: () => Promise.withResolvers<Response>().promise },
    {
      name: 'a body that never ends',
      answer: (call: FetchCall) => fakeStream(call, { contentType: JSON_TYPE }).response,
    },
    {
      name: 'a refusal whose body never ends',
      answer: (call: FetchCall) =>
        fakeStream(call, { status: 500, contentType: JSON_TYPE }).response,
    },
  ])(
    '$name is given up at the deadline, not before, and the request is closed',
    async ({ answer }) => {
      useFakeTimers();
      const calls = stubFetch(answer);
      let hasEnded = false;
      const saying = outcomeOf(sayHello(ADDRESS, HELLO)).then((outcome) => {
        hasEnded = true;
        return outcome;
      });
      await vi.advanceTimersByTimeAsync(HELLO_DEADLINE_MS - 1);
      expect(hasEnded).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const { error } = await saying;
      expect(error?.message).toBe(SILENT);
      expect(calls[0]?.signal.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  test('a body that breaks throws with its reason and leaves no timer', async () => {
    useFakeTimers();
    stubFetch((call) => {
      const stream = fakeStream(call, { contentType: JSON_TYPE });
      stream.fail(new TypeError('terminated'));
      return stream.response;
    });
    const { error } = await sayAfter(0);
    expect(error?.message).toBe("data's answer to hello broke: terminated");
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('sayHello: a token that cannot be sent', () => {
  // fetch refuses such a token before the request leaves, and its error quotes the whole value.
  test.each(UNSENDABLE_TOKENS)(
    'a token with $name is refused before any request, and no message holds it',
    async ({ token }) => {
      useFakeTimers();
      const calls = stubFetch(() => Response.json({ compatible: true }));
      const { error } = await sayAfter(0, { ...ADDRESS, token });
      expect(calls).toHaveLength(0);
      expect(error?.message).toBe('the launch token is not a valid header value');
      for (const message of messagesOf(error)) {
        expect(message).not.toContain(TOKEN_START);
        expect(message).not.toContain(TOKEN_END);
      }
      expect(vi.getTimerCount()).toBe(0);
    },
  );
});

describe('sayHello: an address the token may not go to', () => {
  test('plain http to another machine is refused before any request', async () => {
    useFakeTimers();
    const calls = stubFetch(() => Response.json({ compatible: true }));
    const { error } = await sayAfter(0, { ...ADDRESS, baseUrl: 'http://data.example' });
    expect(error?.message).toBe(
      "data's address is plain http to another machine: the launch token goes there only over https",
    );
    expect(calls).toHaveLength(0);
  });
});

describe("sayHello: the caller's signal", () => {
  const STOP = new Error('the caller stopped');

  // data that leaves the hello waiting: before its head, and inside its body.
  const stalls = [
    { name: 'before the head', answer: () => Promise.withResolvers<Response>().promise },
    {
      name: 'inside the body',
      answer: (call: FetchCall) => fakeStream(call, { contentType: JSON_TYPE }).response,
    },
    {
      name: 'inside the body of a refusal',
      answer: (call: FetchCall) =>
        fakeStream(call, { status: 500, contentType: JSON_TYPE }).response,
    },
  ];

  // What sayHello threw: the value itself, not its text.
  async function thrownBy(saying: Promise<HelloAnswer>): Promise<unknown> {
    try {
      await saying;
    } catch (error) {
      return error;
    }
    throw new Error('sayHello gave an answer');
  }

  test('a signal aborted before the call throws its reason and sends nothing', async () => {
    useFakeTimers();
    const calls = stubFetch(() => Response.json({ compatible: true }));
    const thrown = await thrownBy(sayHello(ADDRESS, HELLO, AbortSignal.abort(STOP)));
    expect(thrown).toBe(STOP);
    expect(calls).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  test.each(stalls)(
    'an abort $name throws the very reason, closes the request and leaves no timer',
    async ({ answer }) => {
      useFakeTimers();
      const calls = stubFetch(answer);
      const controller = new AbortController();
      const thrown = thrownBy(sayHello(ADDRESS, HELLO, controller.signal));
      await vi.advanceTimersByTimeAsync(HELLO_DEADLINE_MS - 1);
      expect(calls[0]?.signal.aborted).toBe(false);
      controller.abort(STOP);
      expect(await thrown).toBe(STOP);
      expect(calls[0]?.signal.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  test.each(stalls)(
    'a signal never aborted leaves data stalling $name to the deadline',
    async ({ answer }) => {
      useFakeTimers();
      const calls = stubFetch(answer);
      const controller = new AbortController();
      const saying = outcomeOf(sayHello(ADDRESS, HELLO, controller.signal));
      await vi.advanceTimersByTimeAsync(HELLO_DEADLINE_MS - 1);
      expect(calls[0]?.signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const { error } = await saying;
      expect(error?.message).toBe(SILENT);
      expect(calls[0]?.signal.aborted).toBe(true);
    },
  );

  test.each([
    { name: 'an answer', answer: () => Response.json({ compatible: true }) },
    { name: 'a refusal', answer: () => new Response('Internal Server Error', { status: 500 }) },
  ])('after $name its listener is off the signal', async ({ answer }) => {
    useFakeTimers();
    stubFetch(answer);
    const { signal } = new AbortController();
    const added = vi.spyOn(signal, 'addEventListener');
    const removed = vi.spyOn(signal, 'removeEventListener');
    await outcomeOf(sayHello(ADDRESS, HELLO, signal));
    expect(added).toHaveBeenCalledTimes(1);
    expect(removed).toHaveBeenCalledTimes(1);
    expect(getEventListeners(signal, 'abort')).toHaveLength(0);
  });
});
