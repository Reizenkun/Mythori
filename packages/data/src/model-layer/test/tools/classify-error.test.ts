import { APICallError, JSONParseError, TypeValidationError } from 'ai';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import {
  classifyFinish,
  classifyThrown,
  optionRefused,
  parseStructured,
} from '../../tools/classify-error.ts';
import { namedPerMinute, rateHeaders } from '../../tools/service-gate.ts';

const apiError = (
  statusCode: number | undefined,
  responseBody = '',
  message = '',
  extra: object = {},
) => ({
  statusCode,
  responseBody,
  message,
  ...extra,
});

describe('classifyThrown', () => {
  test.each([
    [
      'payment required',
      apiError(402, '{"code":"insufficient_balance"}', 'Payment Required'),
      'fatal_config',
    ],
    [
      'OpenAI quota as 429',
      apiError(429, '{"error":{"code":"insufficient_quota"}}'),
      'fatal_config',
    ],
    ['plain rate limit', apiError(429, '{"error":"slow down"}'), 'rate_limit'],
    [
      'Gemini block in an error body',
      apiError(400, '{"promptFeedback":{"blockReason":"PROHIBITED_CONTENT"}}'),
      'refusal',
    ],
    [
      'OpenAI moderation',
      apiError(400, '{"error":{"code":"content_policy_violation"}}'),
      'refusal',
    ],
    ['bad key', apiError(401, 'invalid api key'), 'fatal_config'],
    ['unknown model', apiError(404, 'model not found'), 'fatal_config'],
    ['context overflow', apiError(400, 'maximum context length is 128000 tokens'), 'truncated'],
    ['server error', apiError(503, 'unavailable'), 'transient'],
    ['dropped connection', apiError(undefined, '', 'fetch failed: ECONNRESET'), 'transient'],
    // Bun's fetch, six minutes without a byte from a model that was still thinking.
    [
      'the connection gave up waiting',
      new DOMException('The operation timed out.', 'TimeoutError'),
      'timeout',
    ],
    [
      'the same, wrapped by the SDK',
      apiError(undefined, '', 'Cannot connect to API', {
        cause: new DOMException('The operation timed out.', 'TimeoutError'),
      }),
      'timeout',
    ],
    ['a gateway that timed out', apiError(504, 'Gateway Timeout'), 'transient'],
  ])('%s', (_, error, expected) => {
    expect(classifyThrown(error).errorClass).toBe(expected as never);
  });

  // A free tier's limit points to the billing page, where a payment method raises it: the run waits, it is not stopped for money.
  describe('a 429 that names the billing page is a limit unless it says the money is gone', () => {
    const openAiFreeTier = JSON.stringify({
      error: {
        message:
          'Rate limit reached for default-gpt-3.5-turbo in organization org-abc on requests per min. Limit: 3 / min. Please try again in 20s. Contact us through our help center at help.openai.com if you continue to have issues. Please add a payment method to your account to increase your rate limit. Visit https://platform.openai.com/account/billing to add a payment method.',
        type: 'requests',
        param: null,
        code: 'rate_limit_exceeded',
      },
    });
    const geminiFreeTier = JSON.stringify({
      error: {
        code: 429,
        message:
          'You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://ai.google.dev/gemini-api/docs/rate-limits.',
        status: 'RESOURCE_EXHAUSTED',
        details: [
          {
            '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
            violations: [
              {
                quotaMetric:
                  'generativelanguage.googleapis.com/generate_content_free_tier_requests',
                quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier',
              },
            ],
          },
          { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '43s' },
        ],
      },
    });
    const openAiNoQuota = JSON.stringify({
      error: {
        message:
          'You exceeded your current quota, please check your plan and billing details. For more information on this error, read the docs: https://platform.openai.com/docs/guides/error-codes/api-errors.',
        type: 'insufficient_quota',
        param: null,
        code: 'insufficient_quota',
      },
    });
    const anthropicNoCredit = JSON.stringify({
      type: 'error',
      error: {
        type: 'invalid_request_error',
        message:
          'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.',
      },
    });

    test('a free tier spent for the minute waits as the service asks', () => {
      expect(classifyThrown(apiError(429, openAiFreeTier, 'Rate limit reached'))).toMatchObject({
        errorClass: 'rate_limit',
        perMinute: 3,
      });
      expect(
        classifyThrown(apiError(429, geminiFreeTier, 'You exceeded your current quota')),
      ).toMatchObject({ errorClass: 'rate_limit', retryAfterMs: 43_000 });
    });

    test('a quota or a balance that is spent still stops the run for the user', () => {
      expect(
        classifyThrown(apiError(429, openAiNoQuota, 'You exceeded your current quota')).detail,
      ).toMatch(/^billing:/);
      expect(
        classifyThrown(apiError(400, anthropicNoCredit, 'Your credit balance is too low')).detail,
      ).toMatch(/^billing:/);
    });
  });

  // Only a refusal moves a scene to the restricted model: a request or an account the service turned down stops the run instead.
  describe('a refusal is told by what was refused, not by a word', () => {
    test.each([
      [
        'OpenAI flagging a prompt',
        apiError(
          400,
          '{"error":{"message":"Invalid prompt: your prompt was flagged as potentially violating our usage policy. Please try again with a different prompt.","type":"invalid_request_error","param":null,"code":"invalid_prompt"}}',
        ),
      ],
      [
        'OpenRouter moderating the input',
        apiError(
          403,
          '{"error":{"code":403,"message":"This model requires moderation.","metadata":{"reasons":["harassment"],"flagged_input":"..."}}}',
        ),
      ],
    ])('%s is a refusal', (_, error) => {
      expect(classifyThrown(error).errorClass).toBe('refusal');
    });

    test.each([
      [
        'a parameter named safety',
        apiError(
          400,
          '{"error":{"message":"Unknown parameter: \'safety_identifier\'.","type":"invalid_request_error","param":"safety_identifier"}}',
        ),
      ],
      [
        'an account flagged for review',
        apiError(403, '{"error":{"message":"Your account has been flagged for review."}}'),
      ],
    ])('%s stops the run', (_, error) => {
      expect(classifyThrown(error).errorClass).toBe('fatal_config');
    });
  });

  // Asked again the same way, a request the service turned down as it stands is turned down again: the job's retries would go on it.
  test.each([
    [
      'a parameter the service does not take',
      apiError(
        422,
        '{"detail":[{"loc":["body","temperature"],"msg":"Input should be less than or equal to 2"}]}',
      ),
      'fatal_config',
    ],
    ['a method the address does not take', apiError(405, ''), 'fatal_config'],
    [
      'a request too large for the service',
      apiError(
        413,
        '{"type":"error","error":{"type":"request_too_large","message":"Request exceeds the maximum allowed number of bytes."}}',
      ),
      'truncated',
    ],
    ['a request that waited too long', apiError(408, 'Request Timeout'), 'transient'],
    ['a conflict the AI SDK retries too', apiError(409, 'conflict'), 'transient'],
  ])('%s', (_, error, expected) => {
    expect(classifyThrown(error).errorClass).toBe(expected as never);
  });

  // A request too long is cut smaller and asked again; «context» alone also names a parameter or a place, and such a request is turned down as it stands.
  describe('a 400 is a request too long only when it says the context is exceeded', () => {
    test.each([
      [
        'OpenAI',
        '{"error":{"message":"This model\'s maximum context length is 128000 tokens. However, your messages resulted in 130000 tokens.","type":"invalid_request_error","param":"messages","code":"context_length_exceeded"}}',
      ],
      [
        'Anthropic',
        '{"type":"error","error":{"type":"invalid_request_error","message":"input length and `max_tokens` exceed context limit: 197202 + 21333 > 200000, decrease input length or `max_tokens` and try again"}}',
      ],
      [
        'Anthropic, the prompt alone',
        '{"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long: 208000 tokens > 200000 maximum"}}',
      ],
      [
        'llama.cpp',
        '{"error":{"code":400,"message":"the request exceeds the available context size, try increasing it","type":"exceed_context_size_error"}}',
      ],
      [
        'Mistral',
        '{"object":"error","message":"Prompt contains 40000 tokens and 0 draft tokens, too large for model with 32768 maximum context length","type":"invalid_request_error"}',
      ],
      [
        'Gemini',
        '{"error":{"code":400,"message":"The input token count (1234567) exceeds the maximum number of tokens allowed (1048576).","status":"INVALID_ARGUMENT"}}',
      ],
    ])('%s is truncated', (_, body) => {
      expect(classifyThrown(apiError(400, body)).errorClass).toBe('truncated');
    });

    test.each([
      [
        'a value the model does not take here',
        '{"error":{"message":"Invalid value for \'response_format\': \'json_schema\' is not supported with this model in this context.","type":"invalid_request_error","param":"response_format"}}',
      ],
      [
        'a parameter named context',
        '{"type":"error","error":{"type":"invalid_request_error","message":"context_management: Extra inputs are not permitted"}}',
      ],
    ])('%s stops the run', (_, body) => {
      expect(classifyThrown(apiError(400, body)).errorClass).toBe('fatal_config');
    });
  });

  test('retry-after is honoured', () => {
    expect(
      classifyThrown(apiError(429, '', '', { responseHeaders: { 'retry-after': '7' } }))
        .retryAfterMs,
    ).toBe(7000);
  });

  // Nano GPT was the first to refuse; any service may, each in the headers of its kind.
  describe('the wait a refusal asks, in every form a service writes it', () => {
    const waitOf = (headers: Record<string, string>, body = '') =>
      classifyThrown(apiError(429, body, '', { responseHeaders: headers })).retryAfterMs;
    const inSeconds = (s: number) => Math.floor(Date.now() / 1000) + s;

    test('Retry-After in milliseconds, in seconds or as an HTTP date', () => {
      expect(waitOf({ 'retry-after-ms': '1500', 'retry-after': '2' })).toBe(1500);
      expect(waitOf({ 'retry-after': '0.5' })).toBe(500);
      const waitUntilDate = waitOf({ 'retry-after': new Date(Date.now() + 30_000).toUTCString() });
      expect(waitUntilDate).toBeGreaterThanOrEqual(28_000);
      expect(waitUntilDate).toBeLessThan(30_001);
    });

    test('the reset of a count of requests that is spent, in each family', () => {
      expect(
        waitOf({ 'x-ratelimit-remaining-requests': '0', 'x-ratelimit-reset-requests': '6m0s' }),
      ).toBe(360_000);
      expect(
        waitOf({ 'x-ratelimit-remaining-requests': '0', 'x-ratelimit-reset-requests': '1m2.5s' }),
      ).toBe(62_500);
      const waitUntilResetTime = waitOf({
        'anthropic-ratelimit-requests-remaining': '0',
        'anthropic-ratelimit-requests-reset': new Date(Date.now() + 20_000).toISOString(),
      });
      expect(waitUntilResetTime).toBeGreaterThanOrEqual(19_000);
      expect(waitUntilResetTime).toBeLessThan(20_001);
      expect(waitOf({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '12' })).toBe(12_000);
      const waitUntilUnixReset = waitOf({
        'x-ratelimit-remaining': '0',
        'x-ratelimit-reset': String(inSeconds(45)),
      });
      expect(waitUntilUnixReset).toBeGreaterThanOrEqual(43_000);
      expect(waitUntilUnixReset).toBeLessThan(46_000);
      expect(waitOf({ 'ratelimit-remaining': '0', 'ratelimit-reset': '7' })).toBe(7000);
    });

    test("Google's RetryInfo in the body, when no header says it", () => {
      const body =
        '{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","details":[{"@type":"type.googleapis.com/google.rpc.RetryInfo","retryDelay":"51s"}]}}';
      expect(waitOf({}, body)).toBe(51_000);
    });

    test('a count with requests left, or a value no form reads, asks no wait; a day-long one is cut to a quarter of an hour', () => {
      expect(
        waitOf({ 'x-ratelimit-remaining-requests': '5', 'x-ratelimit-reset-requests': '6m0s' }),
      ).toBeUndefined();
      expect(
        waitOf({
          'x-ratelimit-remaining-requests': '',
          'x-ratelimit-reset-requests': 'soon',
          'retry-after': 'later',
        }),
      ).toBeUndefined();
      expect(waitOf({ 'retry-after': '86400' })).toBe(15 * 60_000);
    });
  });

  test('an answer that has requests left spreads the next ones over the time to the reset', () => {
    expect(
      rateHeaders({ 'x-ratelimit-remaining-requests': '4', 'x-ratelimit-reset-requests': '2s' }),
    ).toEqual({ gapMs: 500 });
    expect(
      rateHeaders({ 'x-ratelimit-remaining-requests': '0', 'x-ratelimit-reset-requests': '20ms' }),
    ).toEqual({ waitMs: 20 });
    expect(rateHeaders({ 'content-type': 'application/json' })).toEqual({});
    expect(rateHeaders(undefined)).toEqual({});
  });

  test('a 429 keeps what the service said, and the rate it names', () => {
    const body =
      '{"code":"rate_limit_exceeded","message":"Subscription text requests are limited to 60 per minute. Please slow down and try again shortly."}';
    expect(classifyThrown(apiError(429, body, 'Too Many Requests'))).toMatchObject({
      errorClass: 'rate_limit',
      detail: expect.stringContaining('limited to 60 per minute'),
      perMinute: 60,
    });
    expect(classifyThrown(apiError(429, '{"error":"slow down"}')).perMinute).toBeUndefined();
  });

  test.each([
    ['Subscription text requests are limited to 60 per minute.', 60],
    ['at most 20 requests/min', 20],
    [
      'Rate limit reached for gpt-4o on requests per min (RPM): Limit 500, Used 500, Requested 1.',
      500,
    ],
    // Only the digits before the words were read: 200, 0 (no rate) and 5.
    ['limited to 1,200 requests per minute', 1200],
    ['at most 1,000 per minute', 1000],
    ['0.5 requests per minute', 0.5],
    ['on requests per min (RPM): Limit 10,000, Used 10,000, Requested 1.', 10_000],
    ['10 requests per day', undefined],
    ['slow down', undefined],
  ])('the rate named in "%s"', (text, expected) => {
    expect(namedPerMinute(text)).toBe(expected as never);
  });

  // OpenRouter passes a provider's failure on with HTTP 200 and `error` in place of `choices`: the SDK says only «Invalid JSON response».
  const gateway = (error: object) => {
    const value = { id: 'gen-1', error };
    return {
      name: 'AI_APICallError',
      statusCode: 200,
      message: 'Invalid JSON response',
      cause: {
        name: 'AI_TypeValidationError',
        message: `Type validation failed: Value: ${JSON.stringify(value)}.`,
        value,
      },
    };
  };

  test.each([
    [
      'a content block',
      {
        message: 'Gemini blocked the request: PROHIBITED_CONTENT',
        code: 403,
        metadata: { error_type: 'content_policy_violation' },
      },
      'refusal',
    ],
    ['no credits', { message: 'Insufficient credits', code: 402 }, 'fatal_config'],
    ['too many requests', { message: 'Rate limit exceeded', code: 429 }, 'rate_limit'],
    ['a provider down', { message: 'Provider returned error', code: 502 }, 'transient'],
  ])('a gateway answering 200 with %s is read through the wrapper', (_, error, expected) => {
    expect(classifyThrown(gateway(error)).errorClass).toBe(expected as never);
  });

  // An answer the SDK could not read is repeated in its error: the model's own line of the game, not the service's words.
  describe("an answer the SDK could not read is no refusal, whatever the model's text says", () => {
    const said = 'Safety first, she said. The post was flagged by moderation.';
    const answer = {
      id: 'chatcmpl-1',
      object: 'chat.completion',
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: JSON.stringify({ items: [{ n: 1, text: said }] }),
          },
          finish_reason: 'stop',
        },
      ],
      usage: 'n/a',
    };
    const chunk = {
      id: 'chatcmpl-1',
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: { content: said }, finish_reason: 7 }],
    };
    const invalid = new Error('Invalid input: expected string, received number');

    test.each([
      [
        'a stream chunk of the wrong shape',
        new TypeValidationError({ value: chunk, cause: invalid }),
      ],
      [
        'a stream chunk that is not JSON',
        new JSONParseError({
          text: `{"choices":[{"delta":{"content":"${said}"`,
          cause: new SyntaxError('Unexpected end of JSON input'),
        }),
      ],
      [
        'a whole answer of the wrong shape, with HTTP 200',
        new APICallError({
          message: 'Invalid JSON response',
          url: 'https://example.test/v1/chat/completions',
          requestBodyValues: {},
          statusCode: 200,
          responseBody: JSON.stringify(answer),
          cause: new TypeValidationError({ value: answer, cause: invalid }),
        }),
      ],
    ])('%s', (_, error) => {
      expect(classifyThrown(error).errorClass).toBe('transient');
    });
  });

  test('a 200 with a broken body and no error inside is a passing failure, and no status', () => {
    expect(
      classifyThrown({
        name: 'AI_APICallError',
        statusCode: 200,
        message: 'Invalid JSON response',
        cause: new SyntaxError('Unexpected token'),
      }).errorClass,
    ).toBe('transient');
  });

  test('an error wrapped in a plain one, or in itself, is read and ends', () => {
    expect(
      classifyThrown({ message: 'Agent failed', cause: new Error('content_policy_violation') })
        .errorClass,
    ).toBe('refusal');
    const loop: { message: string; cause?: unknown } = { message: 'loop' };
    loop.cause = loop;
    expect(classifyThrown(loop).errorClass).toBe('transient');
  });
});

// The call is sent again without the option the service turned down: only a request refused for that option, or the user's settings are dropped for nothing.
describe('optionRefused', () => {
  test.each([
    [
      'a tier the model does not offer',
      apiError(
        400,
        '{"error":{"message":"The service_tier \'flex\' is not available for this model.","param":"service_tier"}}',
      ),
      'tier',
    ],
    [
      'a tier with no room right now',
      apiError(
        429,
        '{"error":{"message":"Resource Unavailable: flex capacity","type":"resource_unavailable"}}',
      ),
      'tier',
    ],
    [
      'an effort the model does not take',
      apiError(
        400,
        '{"error":{"message":"This model does not support reasoning_effort.","param":"reasoning_effort"}}',
      ),
      'reasoning',
    ],
    // OpenRouter's words do not name the parameter.
    [
      'reasoning the model cannot go without',
      apiError(
        400,
        '{"error":{"code":400,"message":"Reasoning is mandatory for this endpoint and cannot be disabled."}}',
      ),
      'reasoning',
    ],
    [
      'a value the service does not take',
      apiError(
        422,
        '{"detail":[{"loc":["body","reasoning_effort"],"msg":"Input should be \'low\', \'medium\' or \'high\'"}]}',
      ),
      'reasoning',
    ],
  ])('%s', (_, error, expected) => {
    expect(optionRefused(error)).toBe(expected as never);
  });

  test.each([
    [
      'a model that does not exist',
      apiError(
        404,
        '{"error":{"message":"The model `gpt-flex-mini` does not exist or you do not have access to it.","code":"model_not_found"}}',
      ),
    ],
    [
      'a key that was rejected',
      apiError(
        401,
        '{"error":{"message":"Incorrect API key provided for the flex project.","code":"invalid_api_key"}}',
      ),
    ],
    [
      'a model the account may not use',
      apiError(
        403,
        '{"error":{"message":"Your project does not have access to the reasoning model o3-pro."}}',
      ),
    ],
    [
      'a request too long, counting its reasoning',
      apiError(
        400,
        '{"error":{"message":"This model\'s maximum context length is 128000 tokens: context length exceeded (input + reasoning tokens).","code":"context_length_exceeded"}}',
      ),
    ],
  ])('%s is no refused option', (_, error) => {
    expect(optionRefused(error)).toBeNull();
  });
});

describe('classifyFinish', () => {
  test('content filter and Anthropic refusals are refusals', () => {
    expect(classifyFinish('content-filter')?.errorClass).toBe('refusal');
    expect(classifyFinish('other', 'refusal')?.errorClass).toBe('refusal');
    expect(classifyFinish('stop', 'SAFETY')?.errorClass).toBe('refusal');
  });
  test('length is truncation, stop is fine', () => {
    expect(classifyFinish('length')?.errorClass).toBe('truncated');
    expect(classifyFinish('stop', 'stop')).toBeNull();
  });
  test('an interrupted stream is a passing failure, whatever it brought', () => {
    expect(classifyFinish('interrupted')?.errorClass).toBe('transient');
  });
});

describe('parseStructured', () => {
  const schema = z.object({ items: z.array(z.object({ n: z.number(), text: z.string() })) });
  test('broken JSON is invalid_json, never a refusal', () => {
    const r = parseStructured('{"items": [', schema);
    expect(r.ok ? null : r.classified.errorClass).toBe('invalid_json');
  });
  test('valid JSON with the wrong shape is schema_violation', () => {
    const r = parseStructured('{"items":[{"n":"one"}]}', schema);
    expect(r.ok ? null : r.classified.errorClass).toBe('schema_violation');
  });
  test('fenced JSON is accepted', () => {
    expect(parseStructured('```json\n{"items":[{"n":1,"text":"а"}]}\n```', schema).ok).toBe(true);
  });
});

test('classifyThrown: a thrown value that is no error object is transient, and says what it was', () => {
  expect(classifyThrown('boom')).toEqual({ errorClass: 'transient', detail: 'boom' });
  expect(classifyThrown(undefined)).toEqual({ errorClass: 'transient', detail: 'undefined' });
});

test.each([301, 302, 303, 307, 308])(
  'classifyThrown: a redirect %i is for the user to settle',
  (status) => {
    const { errorClass, detail } = classifyThrown(apiError(status, ''));
    expect(errorClass).toBe('fatal_config');
    expect(detail).toBe(
      `HTTP ${status}: the service answered with a redirect, which was not followed`,
    );
  },
);

test.each(['<a href="/billing">Found</a>', 'content policy violation'])(
  'classifyThrown: a redirect is told before the words of its page: %s',
  (body) => {
    expect(classifyThrown(apiError(302, body))).toEqual({
      errorClass: 'fatal_config',
      detail: 'HTTP 302: the service answered with a redirect, which was not followed',
    });
  },
);

test.each([300, 304])('classifyThrown: an answer %i is no redirect to follow', (status) => {
  expect(classifyThrown(apiError(status, '')).errorClass).toBe('transient');
});
