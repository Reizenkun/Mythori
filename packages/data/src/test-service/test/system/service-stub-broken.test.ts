import { afterEach, describe, expect, test } from 'vitest';
import { startServiceStub } from '../../system/service-stub.ts';
import type { ServiceStub, StubChatAnswer } from '../../types/service-stub.ts';

// The answers of the stub that break the connection, as a client sees them through fetch. The
// stub does not wait for the client between its one write and the break: a client that already
// reads gets the bytes first, 100 times of 100 on Windows and on Linux.

// Shaped like a service's key.
const SERVICE_KEY = 'sk-test-0123456789abcdefghijkl';

const CHAT_TEXT = JSON.stringify({
  model: 'model-a',
  messages: [{ role: 'user', content: 'Say hello.' }],
  stream: true,
});

const CONTENT = 'a part\nof an answer';
const CUT_BODY = '{"id":"stub","object":"chat.completion","choices":[{"mess';

// The request's own limit ends first, so a stub that holds a connection instead of breaking it
// fails by its signal and not by the test's limit.
const BREAK_LIMIT_MS = 10_000;
const TEST_TIMEOUT_MS = 15_000;

const EVENT_FIELD = 'data: ';
const EVENT_END = '\n\n';

const started: ServiceStub[] = [];

/** A chat request to a stub that gives the answer, under the time limit of the signal. */
async function ask(
  chatAnswer: StubChatAnswer,
): Promise<{ answer: Promise<Response>; signal: AbortSignal; stub: ServiceStub }> {
  const stub = await startServiceStub({ apiKey: SERVICE_KEY, models: [], chat: () => chatAnswer });
  started.push(stub);
  const signal = AbortSignal.timeout(BREAK_LIMIT_MS);
  const answer = fetch(`${stub.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${SERVICE_KEY}` },
    body: CHAT_TEXT,
    signal,
  });
  return { answer, signal, stub };
}

/** The text of a body up to the read that throws, and what it threw: nothing for a body that ends. */
async function readUntilThrown(answer: Response): Promise<{ text: string; thrown?: unknown }> {
  if (answer.body === null) throw new Error('the answer has no body');
  const reader = answer.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return { text };
      text += decoder.decode(value, { stream: true });
    }
  } catch (thrown) {
    return { text, thrown };
  }
}

function expectTypeError(thrown: unknown, message: string): void {
  expect(thrown).toBeInstanceOf(TypeError);
  expect(thrown).toHaveProperty('message', message);
}

afterEach(async () => {
  await Promise.all(started.map((stub) => stub.close()));
  started.length = 0;
});

describe('the service stub that breaks a connection', { timeout: TEST_TIMEOUT_MS }, () => {
  test('at its start: the request came, and no answer', async () => {
    const { answer, signal, stub } = await ask({ kind: 'broken', at: 'start' });
    const thrown = await answer.then(
      (response) => `answered ${response.status}`,
      (error: unknown) => error,
    );
    expectTypeError(thrown, 'fetch failed');
    expect(stub.requests).toEqual([
      {
        method: 'POST',
        path: '/v1/chat/completions',
        authorization: `Bearer ${SERVICE_KEY}`,
        body: JSON.parse(CHAT_TEXT),
      },
    ]);
    expect(signal.aborted).toBe(false);
  });

  test('in a stream: one event with the content came, and no finish', async () => {
    const { answer, signal } = await ask({ kind: 'broken', at: 'stream', content: CONTENT });
    const response = await answer;
    const { text, thrown } = await readUntilThrown(response);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    // One event: its end stands once, behind everything else.
    expect(text.startsWith(EVENT_FIELD)).toBe(true);
    expect(text.indexOf(EVENT_END)).toBe(text.length - EVENT_END.length);
    expect(JSON.parse(text.slice(EVENT_FIELD.length))).toMatchObject({
      choices: [{ delta: { content: CONTENT }, finish_reason: null }],
    });
    expectTypeError(thrown, 'terminated');
    expect(signal.aborted).toBe(false);
  });

  test('in a body that is no stream: the part given came, and no more', async () => {
    const { answer, signal } = await ask({ kind: 'broken', at: 'body', body: CUT_BODY });
    const response = await answer;
    const { text, thrown } = await readUntilThrown(response);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(text).toBe(CUT_BODY);
    expectTypeError(thrown, 'terminated');
    expect(signal.aborted).toBe(false);
  });
});
