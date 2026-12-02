import { APICallError } from 'ai';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { classifyThrown, optionRefused, parseStructured } from '../../tools/classify-error.ts';
import { elapsedMs, HOSTILE_LIMIT_MS } from '../elapsed.ts';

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
  const undici = (name: string, code: string, message: string) =>
    Object.assign(new Error(message), { name, code });
  const headersTimeout = () =>
    undici('HeadersTimeoutError', 'UND_ERR_HEADERS_TIMEOUT', 'Headers Timeout Error');
  const bodyTimeout = () =>
    undici('BodyTimeoutError', 'UND_ERR_BODY_TIMEOUT', 'Body Timeout Error');
  const notConnected =
    'Connect Timeout Error (attempted address: 10.255.255.1:81, timeout: 10000ms)';
  const sdk = (options: { message: string; cause: unknown; statusCode?: number }) =>
    new APICallError({
      url: 'https://example.test/v1/chat/completions',
      requestBodyValues: {},
      isRetryable: true,
      ...options,
    });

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
