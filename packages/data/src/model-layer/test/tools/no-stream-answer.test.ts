import { describe, expect, test } from 'vitest';
import { answerOf, classifyThrown, optionRefused } from '../../tools/classify-error.ts';
import {
  dataLineFinder,
  NO_STREAM_BODY_MAX_BYTES,
  type NoStreamAnswerError,
  noStreamAnswer,
} from '../../tools/no-stream-answer.ts';
import { elapsedMs } from '../elapsed.ts';

type Row = [name: string, bytes: Uint8Array];

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

/** A row named by its text. */
const row = (text: string): Row => [JSON.stringify(text), utf8(text)];

/** The bytes given as numbers, then the text. */
const bytesThen = (bytes: number[], text: string): Uint8Array =>
  Uint8Array.of(...bytes, ...utf8(text));

const MARK = '\ufeff';
// The mark's three bytes read as three characters: written again they are six other bytes.
const TWICE_DECODED_MARK = '\u00ef\u00bb\u00bf';

describe('dataLineFinder', () => {
  const FOUND: Row[] = [
    ...['data: {}', 'data:{}', 'data:', 'data\n', 'data\r'].map(row),
    ...['\n\ndata: x', '\r\n\r\r\ndata: x', '\rdata:x'].map(row),
    ['a byte order mark, then a field', utf8(`${MARK}data: x`)],
    ['a mark decoded twice, then a field', utf8(`${TWICE_DECODED_MARK}data: x`)],
    ['both marks, then a field', utf8(`${MARK}${TWICE_DECODED_MARK}data: x`)],
    ['a byte order mark, a line break, a field', utf8(`${MARK}\ndata: x`)],
    ...[' \n', '  \n\n', 'Event: message\n', 'status: 200\n', 'ok\n\n', ': ping\n\n'].map(
      (before) => row(`${before}data: x`),
    ),
    ...[
      'event: a\n',
      'id: 1\nretry: 5\n',
      '{"error":"x"}\n',
      '<html>\n',
      'data x\n',
      'Ошибка\n',
    ].map((before) => row(`${before}data: x`)),
    ['4,096 spaces and a line break, then a field', utf8(`${' '.repeat(4_096)}\ndata: x`)],
    ['a line that begins with the byte EF, then a field', bytesThen([0xef], 'x\ndata: x')],
    ['70,000 line breaks, then a field', utf8(`${'\n'.repeat(70_000)}data: x`)],
  ];
  const NOT_YET_WHOLE: Row[] = [
    ...['', 'data', 'd', 'da', 'dat', '\n', '\n\n\r\n'].map(row),
    ['a byte order mark', utf8(MARK)],
    ['a byte order mark and a line break', utf8(`${MARK}\n`)],
    ['a byte order mark and a name', utf8(`${MARK}data`)],
    ['a mark decoded twice', utf8(TWICE_DECODED_MARK)],
    ['both marks', utf8(`${MARK}${TWICE_DECODED_MARK}`)],
  ];
  const HIGH_BYTES: Row[] = [
    ['the byte order mark twice', utf8(`${MARK}${MARK}data: x`)],
    ['the two marks the other way round', utf8(`${TWICE_DECODED_MARK}${MARK}data: x`)],
    ['the mark decoded twice, twice', utf8(`${TWICE_DECODED_MARK}${TWICE_DECODED_MARK}data: x`)],
    ['the byte EF', bytesThen([0xef], 'data: x')],
    ['the bytes EF BB', bytesThen([0xef, 0xbb], 'data: x')],
    ['the bytes FF FE', bytesThen([0xff, 0xfe], 'data: x')],
    [
      'a byte order mark and two bytes of the other',
      bytesThen([0xef, 0xbb, 0xbf, 0xc3, 0xaf], 'data: x'),
    ],
    [
      'the mark decoded twice without its last byte',
      bytesThen([0xc3, 0xaf, 0xc2, 0xbb, 0xc2], 'data: x'),
    ],
    ['a word', utf8('Ошибкаdata: unavailable')],
    ['a letter', utf8('édata: x')],
    ['a line break and a byte order mark', utf8(`\n${MARK}data: x`)],
    ['a letter and a byte order mark', utf8(`x${MARK}data: x`)],
    ['a line break and a mark decoded twice', utf8(`\n${TWICE_DECODED_MARK}data: x`)],
  ];
  const NO_EVENT: Row[] = [
    ...[': ping', ':', 'event: x', 'id: 1', 'retry: 3000'].map(row),
    row('event: x\n\nid: 1\n\n: c\n\n'),
  ];
  const OTHER_NAMES: Row[] = [
    ...['{"error":', '[', '<html>', 'Service unavailable', 'dataset: x', 'datum'].map(row),
    ...['data x', 'data :x', 'data\t: x', 'Data: x', 'DATA: x'].map(row),
  ];
  const INSIDE_A_LINE: Row[] = [
    ...['"data: x"', ' data: x', '\tdata:x', '\n  data: x', 'x data: x', 'metadata: x'].map(row),
    ...['{"error":{"message":"bad\\ndata: x"}}', '{\n  "data": null\n}'].map(row),
    row('src="data:image/png;base64,AAAA"'),
  ];
  // What other formats end a line with, a null character among them.
  const NO_LINE_ENDS: Row[] = ['\u2028', '\u0085', '\u000b', '\u000c', '\u0000'].map((character) =>
    row(`a${character}data: x`),
  );
  const BROKEN_NAMES: Row[] = ['d\nata: x', 'da\rta: x'].map(row);

  describe.each<[string, boolean, Row[]]>([
    ['finds a line of data', true, FOUND],
    ['waits for a name or a mark not yet whole', false, NOT_YET_WHOLE],
    ['passes over no other byte before a name', false, HIGH_BYTES],
    ['finds none in a line that gives no event', false, NO_EVENT],
    ['finds none in a line of another name', false, OTHER_NAMES],
    ['finds none inside a line', false, INSIDE_A_LINE],
    ['ends no line at another character', false, NO_LINE_ENDS],
    ['carries no name over the end of a line', false, BROKEN_NAMES],
  ])('%s', (_, expected, rows) => {
    test.each(rows)('%s', (_name, bytes) => {
      expect(dataLineFinder()(bytes)).toBe(expected);
      const find = dataLineFinder();
      let isFound = false;
      for (const byte of bytes) isFound = find(Uint8Array.of(byte));
      expect(isFound).toBe(expected);
    });
  });

  test('once found, a later chunk changes nothing', () => {
    const find = dataLineFinder();
    expect(find(utf8('data: x\n'))).toBe(true);
    expect(find(utf8('<html>'))).toBe(true);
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

  test('a long message is whole on the error and cut in the detail', () => {
    const body = JSON.stringify({ error: { message: 'x'.repeat(10_000) } });
    const error = errorOf(body);
    const message = `HTTP 200 with an error: ${'x'.repeat(10_000)}`;
    expect(error.message).toBe(message);
    const detail = message.slice(0, 300);
    expect(classifyThrown(error)).toEqual({ errorClass: 'transient', detail });
    expect(answerOf(error)).toBe(body);
  });
});

describe('noStreamAnswer: a request option refused in the body', () => {
  const NO_FLEX = "The service_tier 'flex' is not available for this model.";
  const NO_ROOM = 'Resource unavailable for the flex tier. Please retry or use the default tier.';
  const NO_EFFORT = 'This model does not support reasoning_effort.';
  const TOO_LONG = `${NO_EFFORT}${'x'.repeat(320)}maximum context length is 128000 tokens`;

  test.each<[string, string, number | undefined]>([
    ['502', '{"error":{"code":502,"message":"x"}}', 502],
    ['429', '{"error":{"code":429,"message":"x"}}', 429],
    ['a number in a string', '{"error":{"code":"400","message":"x"}}', undefined],
    ['null', '{"error":{"code":null,"message":"x"}}', undefined],
    ['true', '{"error":{"code":true,"message":"x"}}', undefined],
    ['an object', '{"error":{"code":{},"message":"x"}}', undefined],
    ['absent', '{"error":{"message":"x"}}', undefined],
    ['absent, the error a string', '{"error":"x"}', undefined],
    ['absent from a page', '<html>', undefined],
    ['absent from no bytes', '', undefined],
  ])('its code %s: the status of the error', (_, body, status) => {
    expect(errorOf(body).statusCode).toBe(status);
  });

  test.each<[string, object, 'tier' | 'reasoning' | null]>([
    ['a tier the model does not have', { code: 400, message: NO_FLEX }, 'tier'],
    ['a tier with no room', { code: 429, message: NO_ROOM }, 'tier'],
    ['a tier named beside no message', { code: 400, param: 'service_tier' }, 'tier'],
    ['an effort the model does not take', { code: 400, message: NO_EFFORT }, 'reasoning'],
    ['thinking', { code: 422, message: 'thinking is not supported' }, 'reasoning'],
    ['a tier, with no code', { message: NO_FLEX }, null],
    ['a tier, with its code in a string', { code: '400', message: NO_FLEX }, null],
    ['a tier, with the code of no such model', { code: 404, message: NO_FLEX }, null],
    ['an effort, and far behind it a context too long', { code: 400, message: TOO_LONG }, null],
  ])('of %s', (_, told, refused) => {
    expect(optionRefused(errorOf(JSON.stringify({ error: told })))).toBe(refused);
  });

  test('is not read from the words of an answer', () => {
    expect(optionRefused(errorOf(wholeAnswer(NO_FLEX)))).toBeNull();
    const choices = [{ message: { content: NO_FLEX } }];
    const beside = JSON.stringify({ error: { code: 400, message: 'busy' }, choices });
    expect(optionRefused(errorOf(beside))).toBeNull();
  });
});

describe('noStreamAnswer: a body that tells no error', () => {
  test.each(['null', '""', '"   "', 'false', '0', '[]', '["quota is over"]', '{}'])(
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
    ['spaces and a tab', utf8(' \t ')],
    ['the byte order mark and two spaces', utf8(`${MARK}  `)],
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
  // reads a body of its own by other rules.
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
      for (const field of ['code', 'responseBody', 'cause']) {
        expect(error).not.toHaveProperty(field);
      }
    },
  );

  test.each(['maximum ', 'content ', 'reasoning ', 'service_tier '])(
    'a long error that repeats %j is read in time',
    (word) => {
      const [head, tail] = ['{"error":{"code":400,"message":"', '"}}'];
      const room = NO_STREAM_BODY_MAX_BYTES - head.length - tail.length;
      const body = head + word.repeat(Math.ceil(room / word.length)).slice(0, room) + tail;
      const bytes = utf8(body);
      expect(bytes.length).toBe(65_536);
      let told: ReturnType<typeof classifyThrown> | undefined;
      const took = elapsedMs(() => {
        const error = errorOf(bytes);
        told = classifyThrown(error);
        optionRefused(error);
      });
      expect(took).toBeLessThan(READ_LIMIT_MS);
      expect(told).toMatchObject({ errorClass: 'fatal_config' });
    },
  );
});
