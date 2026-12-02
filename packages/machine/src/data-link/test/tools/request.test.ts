import { describe, expect, test } from 'vitest';
import { causeText, refusalText, tokenHeader, urlOf } from '../../tools/request.ts';
import type { DataAddress } from '../../types/data-link.ts';

const ADDRESS: DataAddress = { baseUrl: 'http://127.0.0.1:4100', token: 'token-a' };

function brokenBody(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.error(new TypeError('terminated'));
    },
  });
}

function withCode(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}

describe('urlOf and tokenHeader', () => {
  test('a path joins the base address', () => {
    expect(urlOf(ADDRESS, '/machine/events')).toBe('http://127.0.0.1:4100/machine/events');
  });

  test('the token goes in the launch token header', () => {
    expect(tokenHeader(ADDRESS)).toEqual({ 'x-launch-token': 'token-a' });
  });

  test.each([
    { name: 'a line feed', token: 'token-start\ntoken-end' },
    { name: 'a carriage return', token: 'token-start\rtoken-end' },
    { name: 'a NUL', token: 'token-start\0token-end' },
    { name: 'a character beyond Latin-1', token: 'token-start\u0101token-end' },
  ])('a token with $name is refused without being named', ({ token }) => {
    expect(() => tokenHeader({ ...ADDRESS, token })).toThrow(
      new Error('the launch token is not a valid header value'),
    );
  });
});

describe('refusalText', () => {
  test.each([
    {
      name: 'an error code',
      response: Response.json({ error: { code: 'auth.token_invalid' } }, { status: 401 }),
      text: '401 auth.token_invalid',
    },
    {
      name: 'a body that is not JSON',
      response: new Response('Internal Server Error', { status: 500 }),
      text: '500',
    },
    {
      name: 'JSON without an error code',
      response: Response.json({ error: 'busy' }, { status: 503 }),
      text: '503',
    },
  ])('a refusal with $name reads "$text"', async ({ response, text }) => {
    expect(await refusalText(response, new AbortController().signal)).toBe(text);
  });

  test('a body that breaks while the connection is aborted gives the abort its reason', async () => {
    const connection = new AbortController();
    const reason = new Error('data did not answer in 10 s');
    connection.abort(reason);
    const response = new Response(brokenBody(), { status: 500 });
    await expect(refusalText(response, connection.signal)).rejects.toBe(reason);
  });

  test('a body that breaks on its own gives the status alone', async () => {
    const response = new Response(brokenBody(), { status: 500 });
    expect(await refusalText(response, new AbortController().signal)).toBe('500');
  });
});

describe('causeText', () => {
  test.each([
    {
      name: 'the code of the cause',
      error: new TypeError('fetch failed', { cause: withCode('connect refused', 'ECONNREFUSED') }),
      text: 'ECONNREFUSED',
    },
    {
      name: 'the message of a cause without a code',
      error: new TypeError('fetch failed', { cause: new Error('getaddrinfo failed') }),
      text: 'getaddrinfo failed',
    },
    {
      name: 'the message of an error without a cause',
      error: new TypeError('terminated'),
      text: 'terminated',
    },
    { name: 'a thrown value that is not an error', error: 'closed', text: 'closed' },
  ])('gives $name', ({ error, text }) => {
    expect(causeText(error)).toBe(text);
  });
});
