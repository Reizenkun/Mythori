import { afterEach, describe, expect, test, vi } from 'vitest';
import { buildApp, escapedErrorAnswer } from '../../src/app.ts';
import { catchEscapes, listenLoopback } from '../../src/system/listen.ts';
import type { EscapedErrorAnswer, ListeningServer, LocalAddress } from '../../src/types/launch.ts';
import { readyBacking } from '../location/fake-data.ts';

const LOCAL: LocalAddress = {
  token: 'e'.repeat(64),
  windowOrigin: 'http://tauri.localhost',
  port: 0,
};

let server: ListeningServer | undefined;

afterEach(async () => {
  vi.unstubAllEnvs();
  await server?.close();
  server = undefined;
});

test('listening leaves the signals that end the process to Node', async () => {
  // The server's own handlers are left out whenever TEST or CI is set, and the test runner sets
  // TEST, so both go for this test as they are absent when the shell starts the backend.
  vi.stubEnv('TEST', undefined);
  vi.stubEnv('CI', undefined);
  const sigintListeners = process.listenerCount('SIGINT');
  const sigtermListeners = process.listenerCount('SIGTERM');
  const local = { ...LOCAL };
  server = await listenLoopback(buildApp(local, readyBacking()), escapedErrorAnswer(local));
  expect(process.listenerCount('SIGINT')).toBe(sigintListeners);
  expect(process.listenerCount('SIGTERM')).toBe(sigtermListeners);
});

test('listens on the loopback address only', async () => {
  // A connection to 127.0.0.1 also opens on a server bound to every address, so the socket's own
  // address is what shows the binding.
  const local = { ...LOCAL };
  server = await listenLoopback(buildApp(local, readyBacking()), escapedErrorAnswer(local));
  expect(server.address).toBe('127.0.0.1');
});

describe('catchEscapes', () => {
  const request = new Request('http://127.0.0.1/api/boom');
  const escapedAnswer = new Response('escaped', { status: 500 });

  function answerSpy() {
    return vi.fn<EscapedErrorAnswer>(() => escapedAnswer);
  }

  test('passes on the Response the handler gives', async () => {
    const answerEscaped = answerSpy();
    const response = new Response('ok');
    await expect(catchEscapes(answerEscaped)(request, () => response)).resolves.toBe(response);
    expect(answerEscaped).not.toHaveBeenCalled();
  });

  test('passes on the Response the handler promises', async () => {
    const answerEscaped = answerSpy();
    const response = new Response('ok');
    const next = () => Promise.resolve(response);
    await expect(catchEscapes(answerEscaped)(request, next)).resolves.toBe(response);
    expect(answerEscaped).not.toHaveBeenCalled();
  });

  test('answers a throw of the handler, given the same request and error', async () => {
    const answerEscaped = answerSpy();
    const error = new Error('escaped');
    const next = () => {
      throw error;
    };
    await expect(catchEscapes(answerEscaped)(request, next)).resolves.toBe(escapedAnswer);
    expect(answerEscaped).toHaveBeenCalledExactlyOnceWith(request, error);
  });

  test('answers a rejection of the handler, given the same request and error', async () => {
    const answerEscaped = answerSpy();
    const error = new Error('escaped');
    const next = () => Promise.reject(error);
    await expect(catchEscapes(answerEscaped)(request, next)).resolves.toBe(escapedAnswer);
    expect(answerEscaped).toHaveBeenCalledExactlyOnceWith(request, error);
  });

  test('passes on, as the same object, an answer whose status and headers Node can send', async () => {
    const answerEscaped = answerSpy();
    const headers = new Headers({ 'x-name': 'café' });
    headers.append('set-cookie', 'first=1');
    headers.append('set-cookie', 'second=2');
    const response = new Response('ok', { status: 201, headers });
    await expect(catchEscapes(answerEscaped)(request, () => response)).resolves.toBe(response);
    expect(answerEscaped).not.toHaveBeenCalled();
  });

  test('answers an answer whose status Node cannot send, and the error names the status', async () => {
    const answerEscaped = answerSpy();
    const response = new Response('ok');
    Object.defineProperty(response, 'status', { value: 99 });
    await expect(catchEscapes(answerEscaped)(request, () => response)).resolves.toBe(escapedAnswer);
    expect(answerEscaped).toHaveBeenCalledOnce();
    const error: unknown = answerEscaped.mock.calls[0]?.[1];
    expect(error).toBeInstanceOf(RangeError);
    expect(String(error)).toContain('99');
  });

  test('answers an answer whose header value Node cannot send', async () => {
    const answerEscaped = answerSpy();
    const response = new Response('ok', { headers: { 'x-note': 'a\x01b' } });
    await expect(catchEscapes(answerEscaped)(request, () => response)).resolves.toBe(escapedAnswer);
    expect(answerEscaped).toHaveBeenCalledOnce();
    expect(answerEscaped.mock.calls[0]?.[0]).toBe(request);
  });

  test('answers an answer whose headers cannot be read', async () => {
    const answerEscaped = answerSpy();
    const response = new Response('ok');
    Object.defineProperty(response, 'headers', {
      get: () => {
        throw new TypeError('a header value Headers refuses');
      },
    });
    await expect(catchEscapes(answerEscaped)(request, () => response)).resolves.toBe(escapedAnswer);
    expect(answerEscaped).toHaveBeenCalledOnce();
  });
});
