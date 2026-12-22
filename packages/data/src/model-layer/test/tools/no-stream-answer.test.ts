import { describe, expect, test } from 'vitest';
import { answerOf, classifyThrown } from '../../tools/classify-error.ts';
import {
  bodyStart,
  NO_STREAM_BODY_MAX_BYTES,
  type NoStreamAnswerError,
  noStreamAnswer,
} from '../../tools/no-stream-answer.ts';
import type { BodyStart } from '../../types/no-stream-answer.ts';
import { elapsedMs } from '../elapsed.ts';

type Row = [name: string, bytes: Uint8Array];

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

/** A row named by its text. */
const row = (text: string): Row => [JSON.stringify(text), utf8(text)];

const MARK = '\ufeff';
const FIELD_NAMES = ['data', 'event', 'id', 'retry'];
const PROPER_STARTS = FIELD_NAMES.flatMap((name) =>
  Array.from({ length: name.length - 1 }, (_, index) => name.slice(0, index + 1)),
);

describe('bodyStart', () => {
  const STREAMS: Row[] = [
    ...['data: {}', 'data:{}', 'data\n', 'data\r', 'event: x', 'id: 1', 'retry: 3000'].map(row),
    ...[': ping', ':', '\n\ndata: x', '\r\n\r\r\ndata: x'].map(row),
    ['the byte order mark, then a field', utf8(`${MARK}data: x`)],
    ['the byte order mark, a line break, a comment', utf8(`${MARK}\n: c`)],
  ];
  const OTHERS: Row[] = [
    ...['{"error":', '[', '<html>', '<!DOCTYPE', 'Service unavailable', '7', '-'].map(row),
    ...['dataset: x', 'datum', 'data x', 'ids: 1', 'Event: x', 'DATA: x'].map(row),
    ...['event stream', 'retrying', '"data: x"'].map(row),
    ...[' data: x', '\tdata:x', '\n  data: x'].map(row),
    ['the bytes FF FE', Uint8Array.of(0xff, 0xfe)],
    ['the bytes EF 41', Uint8Array.of(0xef, 0x41)],
    ['the bytes EF BB 41', Uint8Array.of(0xef, 0xbb, 0x41)],
    ['the byte order mark twice, then a field', utf8(`${MARK}${MARK}data: x`)],
    ['a line break, the byte order mark, a field', utf8(`\n${MARK}data: x`)],
    ['4,095 line breaks, then <', utf8(`${'\n'.repeat(4_095)}<`)],
  ];
  const BLANKS: Row[] = [
    ...['', '\n\n\n', '\r\n'].map(row),
    ['the byte order mark', utf8(MARK)],
    ['the byte order mark and a line break', utf8(`${MARK}\n`)],
    ['4,096 line breaks, then a field', utf8(`${'\n'.repeat(4_096)}data: x`)],
  ];
  const PARTIALS: Row[] = [
    ...[...PROPER_STARTS, ...FIELD_NAMES].map(row),
    ...PROPER_STARTS.map((start) => row(`\n${start}`)),
    ['the byte EF', Uint8Array.of(0xef)],
    ['the bytes EF BB', Uint8Array.of(0xef, 0xbb)],
    ['the byte order mark, then d', utf8(`${MARK}d`)],
    ['4,094 line breaks, then da', utf8(`${'\n'.repeat(4_094)}da`)],
  ];

  describe.each<[BodyStart, Row[]]>([
    ['stream', STREAMS],
    ['other', OTHERS],
    ['blank', BLANKS],
    ['partial', PARTIALS],
  ])('%s', (expected, rows) => {
    test.each(rows)('%s', (_, bytes) => {
      expect(bodyStart(bytes)).toBe(expected);
    });
  });
});

const NO_STREAM = 'HTTP 200 with a body that is no event stream';
const EMPTY = 'HTTP 200 with an empty body';
const READ_LIMIT_MS = 2_000;

const MESSAGE = 'the upstream model gave up';
const POLICY = 'your prompt was flagged by our content policy';
const NO_MONEY = 'insufficient credits';

interface Answer {
  status?: number;
  headers?: Record<string, string>;
}

function errorOf(body: string | Uint8Array, { status = 200, headers = {} }: Answer = {}) {
  const bytes = typeof body === 'string' ? utf8(body) : body;
  return noStreamAnswer({ status, headers, bytes });
}

/** The answer a service gives to a request that asked for no stream, with a member `error` as some send it. */
const wholeAnswer = (content: string): string =>
  JSON.stringify({ id: 'answer-1', error: null, choices: [{ message: { content } }] });

/** The error tells none: only its message speaks of it, and the whole body is kept. */
function expectNoneTold(error: NoStreamAnswerError, body: string): void {
  expect(error.value).toBeUndefined();
  expect(error.message).toBe(NO_STREAM);
  expect(classifyThrown(error)).toEqual({ errorClass: 'transient', detail: NO_STREAM });
  expect(answerOf(error)).toBe(body);
}

describe('noStreamAnswer: a body that tells an error', () => {
  test('a number at its code is read as the status, and the whole body is kept', () => {
    const body = JSON.stringify({ error: { code: 502, message: MESSAGE }, id: 'answer-1' });
    const error = errorOf(body);
    expect(classifyThrown(error)).toEqual({ errorClass: 'transient', detail: 'HTTP 502' });
    expect(answerOf(error)).toBe(body);
  });

  test('a limit waits as long as the headers of the answer ask', () => {
    const body = JSON.stringify({ error: { code: 429, message: 'slow down' } });
    const error = errorOf(body, { headers: { 'retry-after': '7' } });
    expect(classifyThrown(error)).toMatchObject({ errorClass: 'rate_limit', retryAfterMs: 7_000 });
    expect(answerOf(error)).toBe(body);
  });

  test('a request longer than the model takes is told by its code and its words', () => {
    const message = 'maximum context length is 128000 tokens';
    const body = JSON.stringify({ error: { code: 400, message } });
    const error = errorOf(body);
    expect(classifyThrown(error)).toMatchObject({ errorClass: 'truncated' });
    expect(answerOf(error)).toBe(body);
  });

  test.each<[string, object]>([
    ['none', { message: MESSAGE }],
    ['a word', { code: 'server_error', message: MESSAGE }],
    ['null', { code: null, message: MESSAGE }],
  ])('no number at its code, %s: a passing failure in its own words', (_, told) => {
    const body = JSON.stringify({ error: told });
    const error = errorOf(body);
    const detail = `HTTP 200 with an error: ${MESSAGE}`;
    expect(classifyThrown(error)).toEqual({ errorClass: 'transient', detail });
    expect(answerOf(error)).toBe(body);
  });

  test.each([
    ['a content policy', POLICY, 'refusal'],
    ['no money', NO_MONEY, 'fatal_config'],
  ])('no number at its code, words of %s', (_, message, errorClass) => {
    const body = JSON.stringify({ error: { message } });
    const error = errorOf(body);
    expect(classifyThrown(error)).toMatchObject({ errorClass });
    expect(answerOf(error)).toBe(body);
  });

  test.each<[string, unknown, string]>([
    ['a string', 'bad', 'bad'],
    ['a string with space around it', '  bad  ', 'bad'],
    ['an object with no message', { type: 'overloaded' }, '{"type":"overloaded"}'],
    ['a message that is a number', { message: 42 }, '{"message":42}'],
    ['a message that is null', { message: null }, '{"message":null}'],
    ['a message that is an object', { message: { en: 'bad' } }, '{"message":{"en":"bad"}}'],
    ['an empty message', { message: '' }, '{"message":""}'],
    ['a blank message', { message: '  ' }, '{"message":"  "}'],
  ])('%s: its words', (_, told, words) => {
    const body = JSON.stringify({ error: told });
    const error = errorOf(body);
    expect(error.value).toEqual({ error: told });
    const detail = `HTTP 200 with an error: ${words}`;
    expect(classifyThrown(error)).toEqual({ errorClass: 'transient', detail });
    expect(answerOf(error)).toBe(body);
  });

  test('after a byte order mark: its words', () => {
    const body = JSON.stringify({ error: { message: MESSAGE } });
    const error = errorOf(`${MARK}${body}`);
    expect(error.message).toBe(`HTTP 200 with an error: ${MESSAGE}`);
    expect(answerOf(error)).toBe(body);
  });

  test('a long message is cut', () => {
    const body = JSON.stringify({ error: { message: 'x'.repeat(10_000) } });
    const error = errorOf(body);
    expect(error.message).toBe(`HTTP 200 with an error: ${'x'.repeat(10_000)}`.slice(0, 300));
    expect(classifyThrown(error)).toEqual({ errorClass: 'transient', detail: error.message });
    expect(answerOf(error)).toBe(body);
  });
});

describe('noStreamAnswer: a body that tells no error', () => {
  test.each(['null', '""', '"   "', 'false', '0', '[]', '{}'])(
    'an error that says nothing: %s',
    (told) => {
      const body = `{"error":${told}}`;
      expectNoneTold(errorOf(body), body);
    },
  );

  test.each([
    '[{"error":{"message":"x"}}]',
    '"text"',
    '42',
    'null',
    JSON.stringify({ message: MESSAGE }),
    JSON.stringify({ detail: MESSAGE }),
  ])('JSON with no error of its own: %s', (body) => {
    expectNoneTold(errorOf(body), body);
  });

  // The words are the model's own, or a page's: they do not say what became of the request.
  test.each([
    ['a whole answer', wholeAnswer],
    ['a page', (words: string) => `<html><body>${words}</body></html>`],
    ['a text', (words: string) => words],
  ])('%s with words of a policy and of no money: a passing failure', (_, bodyWith) => {
    for (const words of [POLICY, NO_MONEY]) {
      const body = bodyWith(words);
      expectNoneTold(errorOf(body), body);
    }
  });

  test('beside a told error, words of a policy and of no money are not read', () => {
    for (const content of [POLICY, NO_MONEY]) {
      const body = JSON.stringify({
        error: { message: 'busy' },
        choices: [{ message: { content } }],
      });
      const error = errorOf(body);
      const detail = 'HTTP 200 with an error: busy';
      expect(classifyThrown(error)).toEqual({ errorClass: 'transient', detail });
      expect(answerOf(error)).toBe(body);
    }
  });

  test.each([
    ['60,000 opening brackets', '['.repeat(60_000)],
    ['an error cut in its middle', '{"error":{"message":"the upstream mod'],
    [
      'an error nested deeper than JSON is written',
      `{"error":{"message":"busy","inner":${'['.repeat(30_000)}${']'.repeat(30_000)}}}`,
    ],
  ])('%s: none told, nothing thrown', (_, body) => {
    const error = errorOf(body);
    expect(error.value).toBeUndefined();
    expect(classifyThrown(error)).toEqual({ errorClass: 'transient', detail: NO_STREAM });
    expect(answerOf(error)).toBe(body.slice(0, 20_000));
  });

  test('bytes that are no UTF-8: none told, nothing thrown', () => {
    expectNoneTold(errorOf(Uint8Array.of(0xff, 0xfe, 0x00, 0x41)), '\ufffd\ufffd\u0000A');
  });

  test.each<Row>([
    ['no bytes', utf8('')],
    ['two line breaks', utf8('\n\n')],
    ['the byte order mark', utf8(MARK)],
  ])('%s: an empty body', (_, bytes) => {
    const error = errorOf(bytes);
    expect(error.text).toBeUndefined();
    expect(error.value).toBeUndefined();
    expect(classifyThrown(error)).toEqual({ errorClass: 'transient', detail: EMPTY });
    expect(answerOf(error)).toBeUndefined();
  });
});

describe('noStreamAnswer: every body', () => {
  test.each([
    ['an error', '{"error":"bad"}', 'HTTP 201 with an error: bad'],
    ['a page', '<html>', 'HTTP 201 with a body that is no event stream'],
    ['nothing', '', 'HTTP 201 with an empty body'],
  ])("%s: the status is the answer's own", (_, body, detail) => {
    const error = errorOf(body, { status: 201 });
    expect(classifyThrown(error)).toEqual({ errorClass: 'transient', detail });
    expect(answerOf(error)).toBe(body || undefined);
  });

  // The SDK wraps or renames an error by an abort's name or a network code, and the classifier
  // reads a status or a body of its own by other rules.
  test.each([
    ['an error', '{"error":{"code":502,"message":"bad"}}'],
    ['a page', '<html>'],
    ['nothing', ''],
  ])(
    '%s: an error of its own name, with nothing the SDK or the classifier would mistake',
    (_, body) => {
      const error = errorOf(body);
      expect(error).toBeInstanceOf(Error);
      expect(error.name).toBe('NoStreamAnswerError');
      for (const field of ['code', 'statusCode', 'responseBody', 'cause']) {
        expect(error).not.toHaveProperty(field);
      }
    },
  );

  test.each(['maximum ', 'content '])('a long error that repeats %j is read in time', (word) => {
    const [head, tail] = ['{"error":{"code":400,"message":"', '"}}'];
    const room = NO_STREAM_BODY_MAX_BYTES - head.length - tail.length;
    const body = head + word.repeat(Math.ceil(room / word.length)).slice(0, room) + tail;
    const bytes = utf8(body);
    expect(bytes.length).toBe(65_536);
    let told: ReturnType<typeof classifyThrown> | undefined;
    const took = elapsedMs(() => {
      told = classifyThrown(errorOf(bytes));
    });
    expect(took).toBeLessThan(READ_LIMIT_MS);
    expect(told).toMatchObject({ errorClass: 'fatal_config' });
  });
});
