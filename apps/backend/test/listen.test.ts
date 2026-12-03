import { afterEach, describe, expect, test, vi } from 'vitest';
import { buildApp, escapedErrorAnswer } from '../src/app.ts';
import { catchEscapes, listenLoopback } from '../src/listen.ts';
import type { EscapedErrorAnswer, ListeningServer, LocalAddress } from '../src/types/launch.ts';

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
  server = await listenLoopback(buildApp(local), escapedErrorAnswer(local));
  expect(process.listenerCount('SIGINT')).toBe(sigintListeners);
  expect(process.listenerCount('SIGTERM')).toBe(sigtermListeners);
});

test('listens on the loopback address only', async () => {
  // A connection to 127.0.0.1 also opens on a server bound to every address, so the socket's own
  // address is what shows the binding.
  const local = { ...LOCAL };
  server = await listenLoopback(buildApp(local), escapedErrorAnswer(local));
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
});
