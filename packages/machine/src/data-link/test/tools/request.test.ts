import { describe, expect, test } from 'vitest';
import { causeText, refusalText, tokenHeader, urlOf } from '../../tools/request.ts';
import type { DataAddress } from '../../types/data-link.ts';

const ADDRESS: DataAddress = { baseUrl: 'http://127.0.0.1:4100', token: 'token-a' };
const MARKED_TOKEN = 'marked-token-41d8';
const MARKED_PASSWORD = 'marked-password-77c2';

const PLAIN_HTTP =
  "data's address is plain http to another machine: the launch token goes there only over https";
const NOT_AN_ADDRESS = "data's address must be http or https, with no user name or password";

// This machine over http, in the forms the URL reader folds into one, or any machine over https.
const TOKEN_ADDRESSES = [
  'http://127.0.0.1:4100',
  'http://localhost:4100',
  'http://LOCALHOST:4100',
  'HTTP://127.0.0.1:4100',
  'http://[::1]:4100',
  'http://[0:0:0:0:0:0:0:1]:4100',
  'http://127.1:4100',
  'http://2130706433',
  'http://0x7f.0.0.1',
  'https://data.example',
  'https://192.168.1.5:4100',
  'https://127.0.0.1:4100',
];

// Another machine over http, the host fetch would reach being read the way fetch reads it.
const PLAIN_HTTP_OUTSIDE = [
  'http://data.example',
  'HTTP://DATA.EXAMPLE',
  'http://192.168.1.5:4100',
  'http://127.0.0.1.example.com',
  'http://data.example#@127.0.0.1',
  'http://data.example/?@127.0.0.1',
  'http://0.0.0.0:4100',
  'http://[::ffff:127.0.0.1]',
  'http://localhost.',
  ' http://data.example',
];

const NOT_SERVICE_ADDRESSES = [
  'http://127.0.0.1@data.example',
  'http://user:pw@127.0.0.1:4100',
  'https://user@data.example',
  'ftp://data.example',
  'ws://127.0.0.1:4100',
  'file:///c:/x',
  'data.example:4100',
  '//data.example',
  'not a url',
  'http://',
  '',
];

function refusalMessageOf(address: DataAddress): string {
  try {
    tokenHeader(address);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the address was not refused');
}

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

describe('tokenHeader: the address the token goes to', () => {
  test.each(TOKEN_ADDRESSES)('gives the header for %j', (baseUrl) => {
    expect(tokenHeader({ baseUrl, token: 'token-a' })).toEqual({ 'x-launch-token': 'token-a' });
  });

  test.each(PLAIN_HTTP_OUTSIDE)('refuses %j as plain http to another machine', (baseUrl) => {
    expect(() => tokenHeader({ baseUrl, token: 'token-a' })).toThrow(new Error(PLAIN_HTTP));
  });

  test.each(NOT_SERVICE_ADDRESSES)('refuses %j as no http or https address', (baseUrl) => {
    expect(() => tokenHeader({ baseUrl, token: 'token-a' })).toThrow(new Error(NOT_AN_ADDRESS));
  });

  test.each([
    ...PLAIN_HTTP_OUTSIDE,
    ...NOT_SERVICE_ADDRESSES,
    `http://user:${MARKED_PASSWORD}@127.0.0.1:4100`,
    `https://user:${MARKED_PASSWORD}@data.example`,
    `http://data.example/?password=${MARKED_PASSWORD}`,
  ])('a refusal of %j names neither the token nor a password', (baseUrl) => {
    const message = refusalMessageOf({ baseUrl, token: MARKED_TOKEN });
    expect([PLAIN_HTTP, NOT_AN_ADDRESS]).toContain(message);
    expect(message).not.toContain(MARKED_TOKEN);
    expect(message).not.toContain(MARKED_PASSWORD);
  });

  test('an address refused as plain http comes before a token no header can carry', () => {
    const address = { baseUrl: 'http://data.example', token: 'token-start\ntoken-end' };
    expect(() => tokenHeader(address)).toThrow(new Error(PLAIN_HTTP));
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
