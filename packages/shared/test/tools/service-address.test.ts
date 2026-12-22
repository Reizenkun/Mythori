import { describe, expect, test } from 'vitest';
import { isPlainHttpOutside, isServiceAddress } from '../../src/tools/service-address.ts';

// The URL reader folds a full-width letter and an ideographic full stop, as fetch does.
const FULL_WIDTH_LOCALHOST = 'http://\uFF4Cocalhost/v1';
const IDEOGRAPHIC_LOOPBACK = 'http://127\u30020\u30020\u30021/v1';

const THIS_MACHINE = [
  'http://127.0.0.1:8080/v1',
  'HTTP://LOCALHOST:1234/v1',
  'http://[::1]:8080/v1',
  'http://[0:0:0:0:0:0:0:1]/v1',
  'http://127.1/v1',
  'http://2130706433/v1',
  'http://0x7f.0.0.1/v1',
  'http://0177.0.0.1/v1',
  'http://127.255.255.254/v1',
  FULL_WIDTH_LOCALHOST,
  IDEOGRAPHIC_LOOPBACK,
  // In an http address a backslash ends the host, so this one is localhost.
  'http://localhost\\@example.com/v1',
];

const HTTPS = ['https://api.example.com/v1', 'HTTPS://10.0.0.5/v1'];

const WARNED = [
  'http://192.168.1.20:8080/v1',
  'http://10.0.0.5/v1',
  'http://example.com/v1',
  'http://localhost.example.com/v1',
  'http://127.0.0.1.example.com/v1',
  'http://example.com#@127.0.0.1',
  'http://example.com/127.0.0.1',
  'http://localhost./v1',
  'http://foo.localhost/v1',
  'http://0.0.0.0:8080/v1',
  'http://[::ffff:127.0.0.1]/v1',
  'http://[::]/v1',
  'http://128.0.0.1/v1',
];

// Each of these goes to example.com: what stands before the @ is a user name.
const WITH_CREDENTIALS = [
  'http://user:pass@127.0.0.1@example.com/v1',
  'http://127.0.0.1:80@example.com/v1',
  'http://localhost@example.com/v1',
];

const NOT_ADDRESSES = [
  '',
  '   ',
  'localhost:8080/v1',
  '127.0.0.1:8080',
  'ftp://example.com',
  'file:///c:/x',
  'javascript:alert(1)',
  '//example.com/v1',
  'http://',
  'http://1270.0.0.1/v1',
  'http://exa mple.com',
  'http://[fe80::1%25eth0]/v1',
];

// What the reader makes of them is what fetch would call.
const NORMALISED = [
  { text: 'http:example.com', isWarned: true },
  { text: 'http:///v1', isWarned: true },
  { text: '  http://127.0.0.1:8080/v1  ', isWarned: false },
];

// Measured alone at 1.4 ms, 2.7 ms and 33 ms, and the third at 0.4 to 3.5 s by the clock beside
// two busy loops for each logical processor: the limit leaves room for that, while a reader that
// went over the text again for each of its 500,000 parts would take minutes.
const HOSTILE_LIMIT_MS = 10_000;
// Above the limit, so that the limit is what fails a slow reading: the runner fails a test that
// returns after its timeout.
const HOSTILE_TEST_TIMEOUT_MS = 60_000;

const HOSTILE = [
  {
    name: 'an 800 KB dotted host',
    text: `http://${'127.0.0.1.'.repeat(80_000)}example/v1`,
    isAddress: true,
  },
  { name: '1 MB of digits', text: `http://${'1'.repeat(1_000_000)}/v1`, isAddress: false },
  {
    name: '1 MB of user names',
    text: `http://${'a@'.repeat(500_000)}example.com/v1`,
    isAddress: false,
  },
];

describe('isServiceAddress', () => {
  test.each([...THIS_MACHINE, ...HTTPS, ...WARNED])('accepts %s', (text) => {
    expect(isServiceAddress(text)).toBe(true);
  });

  test.each(WITH_CREDENTIALS)('refuses %s for its user name', (text) => {
    expect(isServiceAddress(text)).toBe(false);
  });

  test.each(NOT_ADDRESSES)('refuses "%s" as no address', (text) => {
    expect(isServiceAddress(text)).toBe(false);
  });

  test.each(NORMALISED)('accepts $text as the reader reads it', ({ text }) => {
    expect(isServiceAddress(text)).toBe(true);
  });
});

describe('isPlainHttpOutside', () => {
  test.each([...THIS_MACHINE, ...HTTPS])('does not warn of %s', (text) => {
    expect(isPlainHttpOutside(text)).toBe(false);
  });

  test.each(WARNED)('warns of %s', (text) => {
    expect(isPlainHttpOutside(text)).toBe(true);
  });

  test.each(NORMALISED)('reads $text as the reader reads it', ({ text, isWarned }) => {
    expect(isPlainHttpOutside(text)).toBe(isWarned);
  });

  test('does not warn of no address, which means the default https one', () => {
    expect(isPlainHttpOutside(null)).toBe(false);
    expect(isPlainHttpOutside('')).toBe(false);
  });

  test('warns of text it cannot read', () => {
    expect(isPlainHttpOutside('http://exa mple.com')).toBe(true);
  });
});

describe('hostile text', () => {
  test.each(HOSTILE)(
    'reads $name within the limit',
    { timeout: HOSTILE_TEST_TIMEOUT_MS },
    ({ text, isAddress }) => {
      const startedAt = performance.now();
      const isReadAsAddress = isServiceAddress(text);
      const isWarned = isPlainHttpOutside(text);
      const elapsedMs = performance.now() - startedAt;
      expect(elapsedMs).toBeLessThan(HOSTILE_LIMIT_MS);
      expect(isReadAsAddress).toBe(isAddress);
      expect(isWarned).toBe(true);
    },
  );
});
