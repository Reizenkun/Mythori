import { APICallError } from 'ai';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { classifyThrown, optionRefused, parseStructured } from '../../tools/classify-error.ts';
import { elapsedMs, HOSTILE_LIMIT_MS } from '../elapsed.ts';
import { processorMs } from '../processor-time.ts';

/** An error of Node's fetch (undici). */
const undici = (name: string, code: string, message: string) =>
  Object.assign(new Error(message), { name, code });

/** An error of the SDK over what fetch threw. */
const sdk = (options: { message: string; cause: unknown; statusCode?: number }) =>
  new APICallError({
    url: 'https://example.test/v1/chat/completions',
    requestBodyValues: {},
    isRetryable: true,
    ...options,
  });

describe('a fence around an answer', () => {
  const schema = z.object({ a: z.number() });
  const answer = '{"a":1}';
  const fence = '```';
  const tildes = '~~~';
  const spaces = ' '.repeat(120_000);
  const read = (text: string) => {
    const result = parseStructured(text, schema);
    return result.ok ? result.data : result.classified;
  };

  // The pattern that took the fence off began again at every space of a run:
  // an answer followed by 120,000 spaces and a letter took 6 seconds.
  test.each([
    ['an answer, then spaces and a letter', `${answer}${spaces}x`],
    ['a fence around spaces and a letter', `${fence}json${spaces}x${spaces}${fence}`],
    ['backticks alone', '`'.repeat(120_000)],
  ])('%s: read in time, and no JSON', (_, text) => {
    let result: ReturnType<typeof read> | undefined;
    const took = elapsedMs(() => {
      result = read(text);
    });
    expect(took).toBeLessThan(HOSTILE_LIMIT_MS);
    expect(result).toMatchObject({ errorClass: 'invalid_json' });
  });

  test.each([
    ['bare', answer],
    ['with space around it', `  ${answer}\n`],
    ['after a byte order mark', `\ufeff${answer}`],
    ['fenced as json', `${fence}json\n${answer}\n${fence}`],
    ['fenced', `${fence}\n${answer}\n${fence}`],
    ['fenced in tildes as json', `${tildes}json\n${answer}\n${tildes}`],
    ['fenced in tildes', `${tildes}\n${answer}\n${tildes}`],
    ['fenced as json on one line', `${fence}json${answer}${fence}`],
    ['fenced on one line', `${fence}${answer}${fence}`],
    ['fenced as json, with Windows line ends', `${fence}json\r\n${answer}\r\n${fence}`],
    [
      'fenced as json, with blank lines and spaces',
      `\n${fence}json   \n\n  ${answer}  \n\n  ${fence}\n`,
    ],
    ['an opening fence alone', `${fence}json\n${answer}`],
    ['a closing fence alone', `${answer}\n${fence}`],
  ])('%s is read', (_, text) => {
    expect(read(text)).toEqual({ a: 1 });
  });

  test.each([
    ['a space before the language', `${fence} json\n${answer}\n${fence}`, `json\n${answer}`],
    ['the language in capitals', `${fence}JSON\n${answer}\n${fence}`, `JSON\n${answer}`],
    ['another language that begins as json', `${fence}jsonc\n${answer}\n${fence}`, `c\n${answer}`],
    ['another language', `${fence}js\n${answer}\n${fence}`, `js\n${answer}`],
    [
      'words before the fence',
      `Here it is:\n${fence}json\n${answer}\n${fence}`,
      `Here it is:\n${fence}json\n${answer}`,
    ],
    [
      'words after the fence',
      `${fence}json\n${answer}\n${fence}\nDone.`,
      `${answer}\n${fence}\nDone.`,
    ],
    ['four backticks', `${fence}\`json\n${answer}\n${fence}\``, `\`json\n${answer}\n\``],
    ['two closing fences', `${fence}json\n${answer}\n${fence}\n${fence}`, `${answer}\n${fence}`],
    ['a fence alone', fence, ''],
    ['two fences', `${fence}${fence}`, ''],
    ['an empty fence as json', `${fence}json${fence}`, ''],
    ['an opening fence as json and nothing', `${fence}json`, ''],
    ['nothing', '', ''],
    ['spaces', '   ', ''],
    ['a letter after the answer', `${answer}   x`, `${answer}   x`],
    ['two backticks after the answer', `${answer} \`\``, `${answer} \`\``],
    ['broken JSON in a fence', `${fence}json\n{"a":1\n${fence}`, '{"a":1'],
  ])('%s is no JSON, and the detail shows what was read', (_, text, detail) => {
    expect(read(text)).toEqual({ errorClass: 'invalid_json', detail });
  });

  test('JSON of the wrong shape in a fence breaks the schema', () => {
    expect(read(`${fence}json\n{"a":"one"}\n${fence}`)).toMatchObject({
      errorClass: 'schema_violation',
    });
  });
});

describe('the words of a request longer than the model takes', () => {
  const http = (statusCode: number, responseBody: string) => ({
    statusCode,
    responseBody,
    message: '',
  });

  // «maximum», then anything up to «tokens» on the same line, began again at
  // every «maximum» and read the rest of the line from each: a body of 40,000
  // of them took 4.7 seconds to class, and as long to tell a refused option.
  const hostile = [
    ['«maximum» over and over', 'maximum '.repeat(40_000)],
    ['«maximum» on line after line', 'maximum\n'.repeat(40_000)],
    ['«maximum tok» over and over', 'maximum tok'.repeat(40_000)],
    ['«tokens» over and over', 'tokens '.repeat(40_000)],
  ];

  test.each(hostile)('%s: classed in time, as a request turned down', (_, body) => {
    let errorClass: string | undefined;
    const took = elapsedMs(() => {
      errorClass = classifyThrown(http(400, body)).errorClass;
    });
    expect(took).toBeLessThan(HOSTILE_LIMIT_MS);
    expect(errorClass).toBe('fatal_config');
  });

  test.each(hostile)('%s: read in time, and no option refused', (_, body) => {
    let refused: ReturnType<typeof optionRefused> | undefined;
    const took = elapsedMs(() => {
      refused = optionRefused(http(400, body));
    });
    expect(took).toBeLessThan(HOSTILE_LIMIT_MS);
    expect(refused).toBeNull();
  });

  test.each([
    'maximum context length is 128000 tokens',
    "This model's maximum prompt length is 4096 tokens",
    'max_tokens is above the maximum number of output tokens',
    'MAXIMUM NUMBER OF TOKENS EXCEEDED',
    'maximumtokens',
    'the maximum is 4096 tokens\nplease shorten',
    'first maximum, second maximum, then tokens',
    'tokens, maximum, tokens',
  ])('%j is a request too long, and no refused option', (body) => {
    expect(classifyThrown(http(400, body)).errorClass).toBe('truncated');
    expect(optionRefused(http(400, `${body} reasoning`))).toBeNull();
  });

  test.each([
    'maximum\nallowed tokens',
    'maximum\r\nallowed tokens',
    'tokens above the maximum',
    'maximum of 4096 token',
    'at most 4096 tokens',
    'the maximum reasoning effort is high',
    'reasoning tokens: the maximum is 100',
  ])('%j is no request too long', (body) => {
    expect(classifyThrown(http(400, body)).errorClass).toBe('fatal_config');
    expect(optionRefused(http(400, `${body} reasoning`))).toBe('reasoning');
  });
});

describe('a service that sends nothing', () => {
  const headersTimeout = () =>
    undici('HeadersTimeoutError', 'UND_ERR_HEADERS_TIMEOUT', 'Headers Timeout Error');
  const bodyTimeout = () =>
    undici('BodyTimeoutError', 'UND_ERR_BODY_TIMEOUT', 'Body Timeout Error');
  const notConnected =
    'Connect Timeout Error (attempted address: 10.255.255.1:81, timeout: 10000ms)';

  // Node 24.21 against a local server that sent nothing: its fetch gave up
  // after 306 seconds with these errors, through the SDK and bare.
  test.each([
    [
      'no headers, through the SDK',
      sdk({ message: 'Cannot connect to API: Headers Timeout Error', cause: headersTimeout() }),
      'timeout',
      'Cannot connect to API: Headers Timeout Error',
    ],
    [
      'a body that stops, through the SDK',
      sdk({
        message: 'Failed to process successful response',
        statusCode: 200,
        cause: new TypeError('terminated', { cause: bodyTimeout() }),
      }),
      'timeout',
      'Failed to process successful response: Body Timeout Error',
    ],
    [
      'no headers, bare',
      new TypeError('fetch failed', { cause: headersTimeout() }),
      'timeout',
      'fetch failed: Headers Timeout Error',
    ],
    [
      'a body that stops, bare',
      new TypeError('terminated', { cause: bodyTimeout() }),
      'timeout',
      'terminated: Body Timeout Error',
    ],
    // The service was not reached: asking again may reach it.
    [
      'a connection that could not be made',
      sdk({
        message: `Cannot connect to API: ${notConnected}`,
        cause: undici('ConnectTimeoutError', 'UND_ERR_CONNECT_TIMEOUT', notConnected),
      }),
      'transient',
      `Cannot connect to API: ${notConnected}`,
    ],
    [
      'what a stream throws when read after a silent service',
      {
        name: 'AI_NoOutputGeneratedError',
        message: 'No output generated. Check the stream for errors.',
      },
      'transient',
      'No output generated. Check the stream for errors.',
    ],
  ])('%s', (_, error, errorClass, detail) => {
    expect(classifyThrown(error)).toEqual({ errorClass, detail });
  });
});

describe('a failed connection tells what the runtime said of it', () => {
  const socket = undici('SocketError', 'UND_ERR_SOCKET', 'other side closed');
  const reset = undici('Error', 'ECONNRESET', 'read ECONNRESET');
  const refused = undici('Error', 'ECONNREFUSED', 'connect ECONNREFUSED 127.0.0.1:81');
  // What fetch throws for a name whose every address refused: no words, the code alone.
  const allRefused = Object.assign(new AggregateError([], ''), { code: 'ECONNREFUSED' });
  const notHttp = Object.assign(
    new Error('Response does not match the HTTP/1.1 protocol (Invalid character in chunk size)'),
    { data: 'ZZZ' },
  );
  const terminated = (cause: unknown) => new TypeError('terminated', { cause });
  const fetchFailed = (cause: unknown) => new TypeError('fetch failed', { cause });
  const cutStream = (cause: unknown) =>
    sdk({
      message: 'Failed to process successful response',
      statusCode: 200,
      cause: terminated(cause),
    });

  const loop = new Error('loop');
  loop.cause = loop;

  /** An error for each message, the first the outer one, each caused by the next. */
  function chained(first: string, ...later: string[]): Error {
    const [next, ...rest] = later;
    return new Error(first, { cause: next === undefined ? undefined : chained(next, ...rest) });
  }

  // The errors as Node 24.21 and the SDK made them of a local server that broke the connection or
  // was not there.
  test.each([
    [
      'a stream cut, the connection closed',
      cutStream(socket),
      'Failed to process successful response: terminated: other side closed',
    ],
    [
      'a stream cut, the connection reset',
      cutStream(reset),
      'Failed to process successful response: terminated: read ECONNRESET',
    ],
    [
      'an answer that is no stream, cut',
      sdk({ message: 'Cannot connect to API: terminated', cause: terminated(socket) }),
      'Cannot connect to API: terminated: other side closed',
    ],
    [
      'closed before any byte: the SDK already says it',
      sdk({ message: 'Cannot connect to API: other side closed', cause: socket }),
      'Cannot connect to API: other side closed',
    ],
    [
      'refused at one address: the SDK already says it',
      sdk({
        message: 'Cannot connect to API: connect ECONNREFUSED 127.0.0.1:81',
        cause: refused,
      }),
      'Cannot connect to API: connect ECONNREFUSED 127.0.0.1:81',
    ],
    [
      'refused at every address of a name',
      sdk({ message: 'Cannot connect to API: ', cause: allRefused }),
      'Cannot connect to API: ECONNREFUSED',
    ],
    ['a cut answer, bare', terminated(socket), 'terminated: other side closed'],
    [
      'a refused connection, bare',
      fetchFailed(refused),
      'fetch failed: connect ECONNREFUSED 127.0.0.1:81',
    ],
    [
      'a wire that is no HTTP: its bytes are not told',
      cutStream(notHttp),
      'Failed to process successful response: terminated: Response does not match the HTTP/1.1 protocol (Invalid character in chunk size)',
    ],
  ])('%s', (_, error, detail) => {
    expect(classifyThrown(error)).toEqual({ errorClass: 'transient', detail });
  });

  // A parse that failed repeats the answer in its words, and what caused it holds pieces of it.
  const parse = {
    message: 'JSON parsing failed: Text: A LINE',
    cause: new SyntaxError('Unexpected token A'),
  };
  test.each([
    [
      'a cause that holds the text of an answer',
      { message: 'socket closed while reading', cause: { ...parse, text: 'A LINE' } },
      'socket closed while reading',
    ],
    [
      'a cause that holds the value of an answer',
      { message: 'socket closed while reading', cause: { ...parse, value: { a: 1 } } },
      'socket closed while reading',
    ],
    [
      'an outer error that holds the value of an answer',
      {
        message: 'Type validation failed: Value: {"a":1}',
        value: { a: 1 },
        cause: new Error('Invalid input, socket'),
      },
      'Type validation failed: Value: {"a":1}',
    ],
  ])('%s: nothing is told from there on', (_, error, detail) => {
    expect(classifyThrown(error)).toEqual({ errorClass: 'transient', detail });
  });

  test.each([
    [
      'a cause with an address is left out, and the next is told',
      fetchFailed(new Error('cannot reach https://host.test/v1?token=abc', { cause: socket })),
      'fetch failed: other side closed',
    ],
    [
      'a cause with an address behind the length of a detail is left out, and the next is told',
      fetchFailed(new Error(`${'b'.repeat(300)} https://host.test/v1`, { cause: socket })),
      'fetch failed: other side closed',
    ],
    [
      'a cause whose message is a number tells its code',
      fetchFailed({ message: 42, code: 'ECONNRESET' }),
      'fetch failed: ECONNRESET',
    ],
    [
      'a cause whose message is an object tells nothing',
      fetchFailed({ message: {} }),
      'fetch failed',
    ],
    [
      'a cause whose code is a number tells nothing',
      fetchFailed({ message: '', code: 104 }),
      'fetch failed',
    ],
    [
      'an outer error with no message leaves the words to its cause',
      new Error('', { cause: socket }),
      'other side closed',
    ],
    ['an outer error with a name alone', { name: 'SocketError' }, 'network error'],
    [
      'an outer error with a code and no message',
      { name: 'SocketError', code: 'UND_ERR_SOCKET' },
      'UND_ERR_SOCKET',
    ],
    ['an empty error', new Error(''), 'Error'],
    ['an outer error whose message is a number', { message: 42 }, '[object Object]'],
    ['a thrown string', 'ECONNRESET by peer', 'ECONNRESET by peer'],
    ['a thrown null', null, 'null'],
    ['an error that is its own cause is told once', loop, 'loop'],
    [
      'of six errors the first five are told',
      chained('link 1', 'link 2', 'link 3', 'link 4', 'link 5', 'link 6'),
      'link 1: link 2: link 3: link 4: link 5',
    ],
    [
      'a long cause is cut at the length of a detail',
      fetchFailed(new Error('b'.repeat(1_000))),
      `fetch failed: ${'b'.repeat(286)}`,
    ],
  ])('%s', (_, error, detail) => {
    expect(classifyThrown(error)).toEqual({ errorClass: 'transient', detail });
  });

  // Each cause after the first is the first's own letter over and over, but for one in the middle.
  // Compared whole, not by their first characters, the three took 3.5 seconds.
  test('long causes that nearly repeat the first are told in time', () => {
    const [half, longest] = ['b'.repeat(25_000), 'b'.repeat(100_000)];
    const near = (letter: string) => half + letter + half;
    const error = fetchFailed(chained(longest, near('c'), near('d'), near('e')));
    let told: ReturnType<typeof classifyThrown> | undefined;
    const spent = processorMs(() => {
      told = classifyThrown(error);
    });
    expect(told).toEqual({
      errorClass: 'transient',
      detail: `fetch failed: ${'b'.repeat(286)}`,
    });
    expect(spent).toBeLessThan(HOSTILE_LIMIT_MS);
  });
});
