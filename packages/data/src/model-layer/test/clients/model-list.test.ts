import { serviceKind } from '@mythori/shared/schemas/model-services.ts';
import { describe, expect, test } from 'vitest';
import { holdsPieceOf } from '../../../test-key-pieces/index.ts';
import {
  confirmKey,
  listModels,
  ModelListError,
  publishedPrices,
} from '../../clients/model-list.ts';
import { KEY_MARK } from '../../tools/key-free.ts';
import type { ProviderConfig } from '../../types/provider-factory.ts';
import { elapsedMs, HOSTILE_LIMIT_MS } from '../elapsed.ts';

type Route = (url: URL, init?: RequestInit) => { status?: number; body: unknown } | undefined;

function fakeFetch(route: Route): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    );
    const r = route(url, init);
    if (!r) return new Response('not found', { status: 404 });
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
  }) as typeof fetch;
}

function headerOf(init: RequestInit | undefined, name: string): string | undefined {
  const headers = init?.headers as Record<string, string> | undefined;
  return headers?.[name];
}

describe('model lists', () => {
  test('Anthropic pages through has_more and sends its headers', async () => {
    const seen: (string | undefined)[] = [];
    const models = await listModels(
      { kind: 'anthropic', name: 'a', apiKey: 'k' },
      fakeFetch((url, init) => {
        // The page of published prices is another site's: not counted here, and never sent the key (its own test below).
        if (url.hostname !== 'api.anthropic.com') return undefined;
        seen.push(headerOf(init, 'x-api-key'));
        return url.searchParams.get('after_id')
          ? { body: { data: [{ id: 'claude-b', display_name: 'B' }], has_more: false } }
          : {
              body: {
                data: [{ id: 'claude-a', display_name: 'A' }],
                has_more: true,
                last_id: 'claude-a',
              },
            };
      }),
    );
    expect(models.map((m) => [m.id, m.name])).toEqual([
      ['claude-a', 'A'],
      ['claude-b', 'B'],
    ]);
    expect(seen).toEqual(['k', 'k']);
  });

  // Anthropic's list names no price, so the app stored $0.00 for every Claude attempt: a run of 36,518 lines showed no
  // cost, and a cap in dollars never fired (2026-11-16). The prices are read from Anthropic's own pricing page.
  describe('Anthropic prices', () => {
    const PAGE = [
      '## Model pricing',
      '',
      '| Model | Base input tokens | 5m cache writes | 1h cache writes | Cache hits and refreshes | Output tokens |',
      '| :--- | :--- | :--- | :--- | :--- | :--- |',
      '| Claude Opus 5.5 | $4 / MTok | $5 / MTok | $8 / MTok | $0.20 / MTok<sup>2</sup> | $20 / MTok |',
      '| Claude Mythos 5.2 ([limited availability](https://support.claude.com/en/articles/1)) | $8 / MTok | $10 / MTok | $16 / MTok | $0.20 / MTok<sup>1</sup> | $40 / MTok |',
      '| Claude Sonnet 5 | $2 / MTok<sup>3</sup> | $2.50 / MTok | $4 / MTok | $0.20 / MTok | $10 / MTok<sup>3</sup> |',
      '| Claude Haiku 5.5 (for prompts up to 100,000 tokens) | $0.10 / MTok | $0.125 / MTok | $0.20 / MTok | $0.01 / MTok | $0.50 / MTok |',
      '| Claude Haiku 5.5 (for prompts over 100,000 tokens) | $0.50 / MTok | $0.625 / MTok | $1 / MTok | $0.05 / MTok | $2.50 / MTok |',
      '',
      '## Cloud platform pricing',
      '| Model | Base input tokens | Output tokens |',
      '| :--- | :--- | :--- |',
      '| Claude Opus 5.5 | $99 / MTok | $99 / MTok |',
    ].join('\n');
    const LIST = {
      data: [
        { id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' },
        { id: 'claude-mythos-5-2', display_name: 'Claude Mythos 5.2' },
        { id: 'claude-sonnet-5', display_name: 'Claude Sonnet 5' },
        { id: 'claude-haiku-5-5', display_name: 'Claude Haiku 5.5' },
        { id: 'claude-next', display_name: 'Claude Next' },
      ],
    };
    /** Anthropic's list from its API, and `page` (a text, or a status) from its documentation. */
    function service(
      page: string | number,
      asked: { url: string; key: string | undefined }[] = [],
    ): typeof fetch {
      return (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        asked.push({
          url,
          key: (init?.headers as Record<string, string> | undefined)?.['x-api-key'],
        });
        if (new URL(url).pathname.endsWith('/models')) return new Response(JSON.stringify(LIST));
        return typeof page === 'number' ? new Response('no', { status: page }) : new Response(page);
      }) as typeof fetch;
    }
    const priceOf = (models: Awaited<ReturnType<typeof listModels>>, id: string) =>
      models.find((m) => m.id === id)?.pricing;

    test('each model gets its row of the page by its name: input, output and a read from the cache', async () => {
      const asked: { url: string; key: string | undefined }[] = [];
      const models = await listModels(
        { kind: 'anthropic', name: 'a', apiKey: 'k' },
        service(PAGE, asked),
      );
      expect(priceOf(models, 'claude-opus-5-5')).toEqual({ input: 4, output: 20, cacheRead: 0.2 });
      // A note in the name's cell and a footnote mark in a price's are no part of either.
      expect(priceOf(models, 'claude-mythos-5-2')).toEqual({
        input: 8,
        output: 40,
        cacheRead: 0.2,
      });
      expect(priceOf(models, 'claude-sonnet-5')).toEqual({ input: 2, output: 10, cacheRead: 0.2 });
      // Two rows of one model: the first is its price for a prompt of ordinary length.
      expect(priceOf(models, 'claude-haiku-5-5')).toEqual({
        input: 0.1,
        output: 0.5,
        cacheRead: 0.01,
      });
      // A model the page does not name has no price: the user types one.
      expect(priceOf(models, 'claude-next')).toBeNull();
      // The documentation's site is never sent the key.
      const page = asked.filter((call) => !call.url.includes('api.anthropic.com'));
      expect(page.map((call) => call.key)).toEqual([undefined]);
    });

    // The page is another site and gets no key: it may move, while the list's requests follow no redirect.
    test('the page follows a redirect, and the requests with the key follow none', async () => {
      const asked: { url: string; init: RequestInit | undefined }[] = [];
      const recording: typeof fetch = (input, init) => {
        asked.push({ url: String(input), init });
        return service(PAGE)(input, init);
      };
      await listModels({ kind: 'anthropic', name: 'a', apiKey: 'k' }, recording);
      const isList = (call: { url: string }) => call.url.includes('api.anthropic.com');
      const pages = asked.filter((call) => !isList(call));
      expect(pages).toHaveLength(1);
      expect(pages[0]?.init).not.toHaveProperty('redirect');
      expect(asked.filter(isList).map((call) => call.init?.redirect)).toEqual(['manual']);
    });

    test('a page that cannot be read, or holds no such table, leaves the list whole and without prices', async () => {
      for (const page of [
        503,
        'The pricing moved.',
        '| Model | Price |\n| :-- | :-- |\n| Claude Opus 5.5 | four dollars |',
      ]) {
        const models = await listModels(
          { kind: 'anthropic', name: 'a', apiKey: 'k' },
          service(page),
        );
        expect(models.map((m) => m.id)).toHaveLength(5);
        expect(models.every((m) => m.pricing === null)).toBe(true);
      }
    });

    test('a service that speaks Anthropic’s format at its own address sets its own prices: the page is not asked', async () => {
      const asked: { url: string; key: string | undefined }[] = [];
      const models = await listModels(
        { kind: 'anthropic', name: 'relay', apiKey: 'k', baseUrl: 'https://relay.example/v1' },
        service(PAGE, asked),
      );
      expect(models.every((m) => m.pricing === null)).toBe(true);
      expect(asked.map((call) => new URL(call.url).hostname)).toEqual(['relay.example']);
    });
  });

  test('Google keeps only chat models and strips the models/ prefix', async () => {
    const models = await listModels(
      { kind: 'google', name: 'g', apiKey: 'k' },
      fakeFetch(() => ({
        body: {
          models: [
            {
              name: 'models/gemini-x',
              displayName: 'Gemini X',
              inputTokenLimit: 1000000,
              outputTokenLimit: 65536,
              supportedGenerationMethods: ['generateContent'],
            },
            { name: 'models/embed', supportedGenerationMethods: ['embedContent'] },
          ],
        },
      })),
    );
    expect(models).toEqual([
      {
        id: 'gemini-x',
        name: 'Gemini X',
        contextLength: 1000000,
        maxOutputTokens: 65536,
        pricing: null,
        subscription: null,
        serviceTiers: null,
        vision: null,
      },
    ]);
  });

  // The key rode in the address, and every error of a list names the address it asked.
  test('Google gets its key in a header, never in the address, so no error can show it', async () => {
    const key = 'AIzaFAKE-made-up-key';
    const nextPage = 'Ch4+bW9kZWxz/Z2VtaW5p=';
    const asked: { url: URL; key: string | undefined }[] = [];
    const pages = fakeFetch((url, init) => {
      asked.push({ url, key: headerOf(init, 'x-goog-api-key') });
      if (!url.searchParams.has('pageToken'))
        return {
          body: {
            models: [{ name: 'models/gemini-a', supportedGenerationMethods: ['generateContent'] }],
            nextPageToken: nextPage,
          },
        };
      return {
        body: {
          models: [{ name: 'models/gemini-b', supportedGenerationMethods: ['generateContent'] }],
        },
      };
    });
    const models = await listModels({ kind: 'google', name: 'g', apiKey: key }, pages);
    expect(models.map((m) => m.id)).toEqual(['gemini-a', 'gemini-b']);
    expect(asked.map((a) => a.key)).toEqual([key, key]);
    expect(asked.some((a) => a.url.href.includes(key))).toBe(false);
    expect(asked[1]?.url.searchParams.get('pageToken')).toBe(nextPage);

    const failure = await listModels(
      { kind: 'google', name: 'g', apiKey: key },
      fakeFetch(() => ({ status: 500, body: {} })),
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ModelListError);
    expect((failure as Error).message).not.toContain(key);
  });

  // A relay that speaks Google's format took x-goog-api-key for its calls and refused it for its list (HTTP 401), which it gave to the same key as a bearer token.
  test('a Google-format service at its own address that refuses the key header for its list is asked once more with the key as a bearer token', async () => {
    const key = 'sk-FAKE-made-up-key';
    const asked: Record<string, string>[] = [];
    const relay = fakeFetch((url, init) => {
      const headers = init?.headers as Record<string, string>;
      asked.push(headers);
      if (headers.authorization !== `Bearer ${key}`)
        return { status: 401, body: { error: 'unauthorized' } };
      if (!url.searchParams.has('pageToken'))
        return {
          body: {
            models: [{ name: 'models/gemini-a', supportedGenerationMethods: ['generateContent'] }],
            nextPageToken: 'next',
          },
        };
      return {
        body: {
          models: [{ name: 'models/gemini-b', supportedGenerationMethods: ['generateContent'] }],
        },
      };
    });
    const models = await listModels(
      { kind: 'google', name: 'relay', apiKey: key, baseUrl: 'https://relay.example/v1beta' },
      relay,
    );
    expect(models.map((m) => m.id)).toEqual(['gemini-a', 'gemini-b']);
    // The header first, then the bearer token for that page and the next: the second page is not refused once more.
    expect(asked.map((headers) => (headers.authorization ? 'bearer' : 'header'))).toEqual([
      'header',
      'bearer',
      'bearer',
    ]);

    // Google itself is never sent the key as a bearer token: its refusal is the answer.
    const google = fakeFetch((_, init) => {
      asked.push(init?.headers as Record<string, string>);
      return { status: 401, body: {} };
    });
    asked.length = 0;
    const refused = await listModels({ kind: 'google', name: 'g', apiKey: key }, google).catch(
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(ModelListError);
    expect((refused as ModelListError).code).toBe('provider.auth');
    expect(asked).toHaveLength(1);
    // A relay that refuses both ways is refused: the list says the key is wrong.
    const closed = await listModels(
      { kind: 'google', name: 'relay', apiKey: key, baseUrl: 'https://relay.example/v1beta' },
      google,
    ).catch((error: unknown) => error);
    expect((closed as ModelListError).code).toBe('provider.auth');
  });

  test('whether a model reads images, where the list says; unknown elsewhere', async () => {
    const anthropic = await listModels(
      { kind: 'anthropic', name: 'a', apiKey: 'k' },
      fakeFetch(() => ({
        body: {
          data: [
            { id: 'claude-a', capabilities: { image_input: { supported: true } } },
            { id: 'claude-b', capabilities: { image_input: { supported: false } } },
            { id: 'claude-c' },
          ],
        },
      })),
    );
    expect(anthropic.map((m) => m.vision)).toEqual([true, false, null]);
    expect(anthropic.map((m) => m.thinking)).toEqual([null, null, null]);

    const openrouter = await listModels(
      { kind: 'openrouter', name: 'or', apiKey: 'k' },
      fakeFetch(() => ({
        body: {
          data: [
            { id: 'x/sees', architecture: { input_modalities: ['text', 'image'] } },
            { id: 'x/text', architecture: { input_modalities: ['text'] } },
            { id: 'x/nano', capabilities: { vision: true } },
            { id: 'x/plain' },
          ],
        },
      })),
    );
    expect(Object.fromEntries(openrouter.map((m) => [m.id, m.vision]))).toEqual({
      'x/sees': true,
      'x/text': false,
      'x/nano': true,
      'x/plain': null,
    });
  });

  // The app judged a Claude model's thinking by the AI SDK's table of ids, which knows no model newer than itself.
  test('the thinking types and the efforts the Anthropic list says each model takes', async () => {
    const supported = (value: boolean) => ({ supported: value });
    const models = await listModels(
      { kind: 'anthropic', name: 'a', apiKey: 'k' },
      fakeFetch(() => ({
        body: {
          data: [
            {
              id: 'claude-a',
              capabilities: {
                thinking: {
                  supported: true,
                  types: {
                    adaptive: supported(true),
                    enabled: supported(false),
                    disabled: supported(false),
                    between_tools: supported(true),
                  },
                },
                effort: {
                  supported: true,
                  low: supported(true),
                  medium: supported(true),
                  high: supported(true),
                  xhigh: null,
                  max: supported(true),
                },
              },
            },
            {
              id: 'claude-b',
              capabilities: {
                thinking: {
                  supported: true,
                  types: {
                    adaptive: supported(false),
                    enabled: supported(true),
                    disabled: supported(true),
                    between_tools: supported(false),
                  },
                },
                effort: {
                  supported: false,
                  low: supported(false),
                  medium: supported(false),
                  high: supported(false),
                  xhigh: null,
                  max: supported(false),
                },
              },
            },
            { id: 'claude-c', capabilities: { image_input: supported(true) } },
          ],
        },
      })),
    );
    expect(models.map((m) => m.thinking)).toEqual([
      {
        adaptive: true,
        enabled: false,
        disabled: false,
        betweenTools: true,
        efforts: ['low', 'medium', 'high', 'max'],
      },
      { adaptive: false, enabled: true, disabled: true, betweenTools: false, efforts: [] },
      null,
    ]);
  });

  // OpenRouter's list names the request parameters each model takes; the app read none of them, so its picker showed nothing of a model beside its images.
  test('the parameters a list says a model takes: structured output, and that a model takes no reasoning effort', async () => {
    const models = await listModels(
      { kind: 'openrouter', name: 'or', apiKey: 'k' },
      fakeFetch(() => ({
        body: {
          data: [
            {
              id: 'x/full',
              supported_parameters: [
                'max_tokens',
                'reasoning',
                'reasoning_effort',
                'response_format',
                'structured_outputs',
                'tools',
              ],
            },
            { id: 'x/thinks', supported_parameters: ['include_reasoning', 'reasoning', 'tools'] },
            { id: 'x/plain', supported_parameters: ['max_tokens', 'temperature'] },
            { id: 'x/silent' },
          ],
        },
      })),
    );
    const said = Object.fromEntries(
      models.map((m) => [
        m.id,
        {
          structured: m.structured ?? null,
          reasons: m.reasons ?? null,
          efforts: m.reasoningEfforts ?? null,
        },
      ]),
    );
    expect(said).toEqual({
      // The model reasons; which efforts it takes the list does not say.
      'x/full': { structured: true, reasons: true, efforts: null },
      'x/thinks': { structured: false, reasons: true, efforts: null },
      // No reasoning parameter at all: the model takes no effort, and a request does not send one.
      'x/plain': { structured: false, reasons: false, efforts: [] },
      // A list that names no parameters says nothing of either.
      'x/silent': { structured: null, reasons: null, efforts: null },
    });
  });

  test('OpenRouter prices per token become per million', async () => {
    const [m] = await listModels(
      { kind: 'openrouter', name: 'or', apiKey: 'k' },
      fakeFetch(() => ({
        body: {
          data: [
            {
              id: 'x/y',
              context_length: 128000,
              pricing: { prompt: '0.000002', completion: '0.00001' },
            },
          ],
        },
      })),
    );
    expect(m?.pricing).toEqual({ input: 2, output: 10, cacheRead: null });
    expect(m?.contextLength).toBe(128000);
  });

  // OpenRouter added as a plain OpenAI-compatible service stored its prices a million times too low: the unit came from the kind of provider, not from the list.
  test('OpenRouter’s list behind any kind of provider is priced per token, as it says by naming no unit', async () => {
    const openRouterModel = {
      id: 'openai/gpt-4o',
      name: 'OpenAI: GPT-4o',
      context_length: 128000,
      architecture: {
        modality: 'text+image->text',
        input_modalities: ['text', 'image', 'file'],
        output_modalities: ['text'],
        tokenizer: 'GPT',
        instruct_type: null,
      },
      pricing: {
        prompt: '0.0000025',
        completion: '0.00001',
        request: '0',
        image: '0.003613',
        web_search: '0',
        internal_reasoning: '0',
        input_cache_read: '0.00000125',
      },
      top_provider: { context_length: 128000, max_completion_tokens: 16384, is_moderated: true },
      per_request_limits: null,
    };
    for (const kind of ['openrouter', 'openai-compatible'] as const) {
      const [m] = await listModels(
        { kind, name: 'or', baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'k' },
        fakeFetch(() => ({ body: { data: [openRouterModel] } })),
      );
      expect(m?.pricing).toEqual({ input: 2.5, output: 10, cacheRead: 1.25 });
    }
  });

  // OpenRouter lists its routers, whose price is the price of the model they pick, at "-1": stored as -1,000,000 USD a million tokens (8 models in the user's list, 2026-11-11).
  test('a negative listed price is no price', async () => {
    const auto = {
      id: 'openrouter/auto',
      name: 'Auto Router',
      context_length: 2000000,
      pricing: { prompt: '-1', completion: '-1' },
    };
    const [m] = await listModels(
      { kind: 'openrouter', name: 'or', apiKey: 'k' },
      fakeFetch(() => ({ body: { data: [auto] } })),
    );
    expect(m?.pricing).toBeNull();
  });

  test('nano-gpt style detailed list reports plan coverage', async () => {
    const [m] = await listModels(
      {
        kind: 'openai-compatible',
        name: 'nano',
        baseUrl: 'https://example.test/api/v1',
        apiKey: 'k',
      },
      fakeFetch((url) =>
        url.searchParams.get('detailed')
          ? {
              body: {
                data: [
                  {
                    id: 'z-ai/glm',
                    context_length: 1048576,
                    max_output_tokens: 131072,
                    pricing: {
                      prompt: 0.6,
                      completion: 1.1,
                      cacheReadInputPer1kTokens: 0.0002,
                      currency: 'USD',
                      unit: 'per_million_tokens',
                    },
                    subscription: { included: true },
                    supported_service_tiers: ['default', 'flex'],
                  },
                ],
              },
            }
          : undefined,
      ),
    );
    expect(m).toEqual({
      id: 'z-ai/glm',
      name: null,
      contextLength: 1048576,
      maxOutputTokens: 131072,
      pricing: { input: 0.6, output: 1.1, cacheRead: 0.2 },
      subscription: 'included',
      serviceTiers: ['default', 'flex'],
      vision: null,
    });
  });

  test('Experiential Labs: nano-dollar prices and Flex by its price, from the model list alone', async () => {
    const nano = (input: number, output: number, flex: object | null = null) => ({
      input_nano_usd_per_million_tokens: input,
      output_nano_usd_per_million_tokens: output,
      cached_input_nano_usd_per_million_tokens: null,
      flex,
      priority: null,
    });
    const asked: string[] = [];
    const route: Route = (url) => {
      asked.push(url.pathname);
      if (url.pathname !== '/v1/models') return undefined;
      return {
        body: {
          data: [
            {
              id: 'luna',
              context_window_tokens: 1050000,
              maximum_output_tokens: 128000,
              pricing: nano(100_000_000, 500_000_000),
            },
            {
              id: 'sol',
              pricing: nano(4_000_000_000, 20_000_000_000, {
                input_nano_usd_per_million_tokens: 2_000_000_000,
              }),
            },
          ],
        },
      };
    };
    const provider = {
      kind: 'openai-compatible' as const,
      name: 'xl',
      baseUrl: 'https://api.experientiallabs.ai/v1',
      apiKey: 'k',
    };
    const models = await listModels(provider, fakeFetch(route));
    const by = (id: string) => models.find((m) => m.id === id);
    expect(by('luna')).toMatchObject({
      contextLength: 1050000,
      maxOutputTokens: 128000,
      pricing: { input: 0.1, output: 0.5, cacheRead: null },
      serviceTiers: ['default'],
    });
    expect(by('sol')).toMatchObject({ serviceTiers: ['default', 'flex'] });
    // No service's own catalog is read by its address (the user's call, 2026-11-08).
    expect(asked.filter((path) => path !== '/v1/models')).toEqual([]);
  });

  test('xAI: its language models, prices in cents per 100 million tokens, windows from the general list', async () => {
    const seen: string[] = [];
    const models = await listModels(
      { kind: 'openai-compatible', name: 'xAI', baseUrl: 'https://api.x.ai/v1', apiKey: 'xai-k' },
      fakeFetch((url, init) => {
        seen.push(`${url.pathname} ${headerOf(init, 'authorization')}`);
        if (url.pathname === '/v1/language-models')
          return {
            body: {
              models: [
                {
                  id: 'grok-4.7',
                  input_modalities: ['text', 'image'],
                  prompt_text_token_price: 20000,
                  cached_prompt_text_token_price: 5000,
                  completion_text_token_price: 60000,
                  capabilities: {
                    reasoning_effort: ['low', 'medium', 'high', 'xhigh'],
                    default_reasoning_effort: 'high',
                  },
                },
                {
                  id: 'grok-4.20-0309-non-reasoning',
                  input_modalities: ['text'],
                  prompt_text_token_price: 12500,
                  cached_prompt_text_token_price: 2000,
                  completion_text_token_price: 25000,
                  capabilities: { reasoning_effort: [], default_reasoning_effort: null },
                },
              ],
            },
          };
        // The general list holds image models too; only its windows are used.
        if (url.pathname === '/v1/models')
          return {
            body: {
              object: 'list',
              data: [
                { id: 'grok-4.7', context_length: 500000 },
                { id: 'grok-4.20-0309-non-reasoning', context_length: 1000000 },
                { id: 'grok-imagine-image' },
              ],
            },
          };
        return undefined;
      }),
    );
    const plain = { name: null, maxOutputTokens: null, subscription: null, serviceTiers: null };
    expect(models).toEqual([
      {
        ...plain,
        id: 'grok-4.20-0309-non-reasoning',
        contextLength: 1000000,
        pricing: { input: 1.25, output: 2.5, cacheRead: 0.2 },
        vision: false,
        reasoningEfforts: [],
      },
      {
        ...plain,
        id: 'grok-4.7',
        contextLength: 500000,
        pricing: { input: 2, output: 6, cacheRead: 0.5 },
        vision: true,
        reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
      },
    ]);
    expect(seen).toEqual(['/v1/models Bearer xai-k', '/v1/language-models Bearer xai-k']);
  });

  // The app knows no service by its address: the same catalog behind a gateway is read the same way.
  test('a list of language models beside a general list without prices is read wherever it is', async () => {
    const models = await listModels(
      {
        kind: 'openai-compatible',
        name: 'Шлюз',
        baseUrl: 'https://gateway.example/v1',
        apiKey: 'k',
      },
      fakeFetch((url) => {
        if (url.pathname === '/v1/language-models')
          return {
            body: {
              models: [
                {
                  id: 'grok-4.7',
                  input_modalities: ['text'],
                  prompt_text_token_price: 20000,
                  completion_text_token_price: 60000,
                },
              ],
            },
          };
        if (url.pathname === '/v1/models')
          return { body: { data: [{ id: 'grok-4.7', context_length: 500000 }] } };
        return undefined;
      }),
    );
    expect(models).toMatchObject([
      { id: 'grok-4.7', contextLength: 500000, pricing: { input: 2, output: 6 } },
    ]);
  });

  // Only the window was taken from the general list, and the output limit it named was lost.
  test('beside a list of language models, a model keeps the output limit the general list names', async () => {
    const prices = { prompt_text_token_price: 20000, completion_text_token_price: 60000 };
    const models = await listModels(
      { kind: 'openai-compatible', name: 'x', baseUrl: 'https://gateway.example/v1', apiKey: 'k' },
      fakeFetch((url) => {
        if (url.pathname === '/v1/language-models')
          return {
            body: {
              models: [
                { id: 'grok-4.7', ...prices },
                { id: 'grok-new', ...prices },
              ],
            },
          };
        if (url.pathname === '/v1/models')
          return {
            body: { data: [{ id: 'grok-4.7', context_length: 500000, max_output_tokens: 8192 }] },
          };
        return undefined;
      }),
    );
    expect(models).toMatchObject([
      { id: 'grok-4.7', contextLength: 500000, maxOutputTokens: 8192 },
      { id: 'grok-new', contextLength: null, maxOutputTokens: null },
    ]);
  });

  // xAI's general list came to hold an image model priced per picture (`pricing` as a list of sizes): the reader took that for a priced list and gave up the language models, with their images, efforts and prices.
  test('a price that names no price of text does not make a general list a priced one', async () => {
    const models = await listModels(
      {
        kind: 'openai-compatible',
        name: 'Шлюз',
        baseUrl: 'https://gateway.example/v1',
        apiKey: 'k',
      },
      fakeFetch((url) => {
        if (url.pathname === '/v1/language-models')
          return {
            body: {
              models: [
                {
                  id: 'grok-4.7',
                  input_modalities: ['text', 'image'],
                  prompt_text_token_price: 20000,
                  completion_text_token_price: 60000,
                  capabilities: { reasoning_effort: ['low', 'high'] },
                },
              ],
            },
          };
        if (url.pathname === '/v1/models')
          return {
            body: {
              data: [
                { id: 'grok-4.7', context_length: 500000 },
                {
                  id: 'grok-imagine-image-2.0',
                  pricing: [{ quality: 'low', resolution: '1k', price_per_image: 400000000 }],
                },
              ],
            },
          };
        return undefined;
      }),
    );
    // The language models, not the general list with its picture model.
    expect(models).toMatchObject([
      {
        id: 'grok-4.7',
        contextLength: 500000,
        pricing: { input: 2, output: 6 },
        vision: true,
        reasoningEfforts: ['low', 'high'],
      },
    ]);
    expect(models).toHaveLength(1);
  });

  test('a plain OpenAI-compatible server without ?detailed still works', async () => {
    const models = await listModels(
      { kind: 'openai-compatible', name: 'llama', baseUrl: 'http://127.0.0.1:8080/v1/' },
      fakeFetch((url) =>
        url.search ? { status: 400, body: {} } : { body: { data: [{ id: 'gemma-4-26b' }] } },
      ),
    );
    expect(models.map((m) => m.id)).toEqual(['gemma-4-26b']);
  });

  // An entry without an id failed the user's check with a 500: stored, it broke the table's key (NOT NULL model_id).
  test.each([
    ['alone', [{}], []],
    ['first of two', [{}, { id: 'a' }], ['a']],
    ['a number', [{ id: 'a' }, { id: 7 }], ['a']],
  ])('an entry without a string id is left out of the list (%s)', async (_, data, expected) => {
    const models = await listModels(
      { kind: 'openai-compatible', name: 'x', baseUrl: 'https://example.test/v1' },
      fakeFetch(() => ({ body: { data } })),
    );
    expect(models.map((m) => m.id)).toStrictEqual(expected);
  });

  // An entry that is no object, or a Google entry without a string name, threw a TypeError: the whole list was lost.
  test('an entry of an OpenAI-style list that is no object is left out, not the list', async () => {
    const models = await listModels(
      { kind: 'openai-compatible', name: 'x', baseUrl: 'https://example.test/v1' },
      fakeFetch(() => ({ body: { data: [null, 7, { id: 'a' }] } })),
    );
    expect(models.map((m) => m.id)).toEqual(['a']);
  });

  test.each([
    [
      'that is no object',
      [null, { name: 'models/b', supportedGenerationMethods: ['generateContent'] }],
    ],
    [
      'without a string name',
      [
        { supportedGenerationMethods: ['generateContent'] },
        { name: 7, supportedGenerationMethods: ['generateContent'] },
        { name: 'models/b', supportedGenerationMethods: ['generateContent'] },
      ],
    ],
  ])('a Google entry %s is left out, not the list', async (_, entries) => {
    const models = await listModels(
      { kind: 'google', name: 'g', apiKey: 'k' },
      fakeFetch(() => ({ body: { models: entries } })),
    );
    expect(models.map((m) => m.id)).toEqual(['b']);
  });

  test('an entry of an Anthropic list that is no object is left out, not the list', async () => {
    const models = await listModels(
      { kind: 'anthropic', name: 'a', apiKey: 'k' },
      fakeFetch((url) =>
        url.hostname === 'api.anthropic.com'
          ? { body: { data: [null, { id: 'claude-c', display_name: 'C' }], has_more: false } }
          : undefined,
      ),
    );
    expect(models.map((m) => m.id)).toEqual(['claude-c']);
  });

  test('an entry of a list of language models that is no object is left out, not the list', async () => {
    const models = await listModels(
      { kind: 'openai-compatible', name: 'x', baseUrl: 'https://example.test/v1' },
      fakeFetch((url) => {
        if (url.pathname === '/v1/language-models')
          return {
            body: {
              models: [
                null,
                { id: 'grok', prompt_text_token_price: 20000, completion_text_token_price: 60000 },
              ],
            },
          };
        if (url.pathname === '/v1/models') return { body: { data: [{ id: 'grok' }] } };
        return undefined;
      }),
    );
    expect(models.map((m) => m.id)).toEqual(['grok']);
  });

  // A field of the wrong shape threw a TypeError, and the whole list was lost.
  test.each([
    ['a word', 'free'],
    ['a number', 1],
    ['a yes', true],
  ])('a pricing that is %s names no price, and the list is read', async (_, pricing) => {
    const models = await listModels(
      { kind: 'openai-compatible', name: 'x', baseUrl: 'https://example.test/v1' },
      fakeFetch(() => ({
        body: {
          data: [
            { id: 'a', pricing },
            { id: 'b', pricing: { prompt: '0.000002', completion: '0.00001' } },
          ],
        },
      })),
    );
    expect(models.map((m) => [m.id, m.pricing])).toEqual([
      ['a', null],
      ['b', { input: 2, output: 10, cacheRead: null }],
    ]);
  });

  test.each([
    ['an object', {}],
    ['a number', 7],
    ['a word', 'generateContent'],
  ])('a Google entry whose methods are %s is left out, not the list', async (_, methods) => {
    const models = await listModels(
      { kind: 'google', name: 'g', apiKey: 'k' },
      fakeFetch(() => ({
        body: {
          models: [
            { name: 'models/a', supportedGenerationMethods: methods },
            { name: 'models/b', supportedGenerationMethods: ['generateContent'] },
          ],
        },
      })),
    );
    expect(models.map((m) => m.id)).toEqual(['b']);
  });

  // A list that is no array was read as an empty one: an answer that could not be read showed as a service with no models.
  const notLists: [string, unknown][] = [
    ['an object', {}],
    ['a word', 'models'],
    ['a number', 7],
  ];
  const anthropicOnly = (body: object) =>
    fakeFetch((url) => (url.hostname === 'api.anthropic.com' ? { body } : undefined));

  test.each(notLists)('an Anthropic list whose data is %s is refused', async (_, data) => {
    const run = listModels({ kind: 'anthropic', name: 'a', apiKey: 'k' }, anthropicOnly({ data }));
    await expect(run).rejects.toMatchObject({ code: 'provider.bad_response' });
  });

  test.each(notLists)('a Google list whose models are %s is refused', async (_, models) => {
    const run = listModels(
      { kind: 'google', name: 'g', apiKey: 'k' },
      fakeFetch(() => ({ body: { models } })),
    );
    await expect(run).rejects.toMatchObject({ code: 'provider.bad_response' });
  });

  test.each([
    ['names no list', {}],
    ['names a null one', { data: null, models: null }],
  ])('an Anthropic or Google answer that %s is an empty list, as before', async (_, body) => {
    const anthropic = await listModels(
      { kind: 'anthropic', name: 'a', apiKey: 'k' },
      anthropicOnly(body),
    );
    const google = await listModels(
      { kind: 'google', name: 'g', apiKey: 'k' },
      fakeFetch(() => ({ body })),
    );
    expect([anthropic, google]).toEqual([[], []]);
  });

  // A rejected key or a server that does not answer was asked twice, once with ?detailed and once without: each check of a hanging server waited out two timeouts.
  test('a rejected key or no answer to the detailed list is not asked again without it', async () => {
    const asked: string[] = [];
    const rejected = fakeFetch((url) => {
      asked.push(url.search);
      return { status: 401, body: {} };
    });
    await expect(
      listModels(
        { kind: 'openai-compatible', name: 'o', baseUrl: 'https://example.test/v1', apiKey: 'bad' },
        rejected,
      ),
    ).rejects.toMatchObject({ code: 'provider.auth' });
    const silent = (async (input: string | URL | Request) => {
      asked.push(new URL(String(input)).search);
      throw new DOMException('The operation timed out.', 'TimeoutError');
    }) as typeof fetch;
    await expect(
      listModels(
        { kind: 'openai-compatible', name: 'o', baseUrl: 'https://example.test/v1', apiKey: 'k' },
        silent,
      ),
    ).rejects.toMatchObject({ code: 'provider.unreachable' });
    expect(asked).toEqual(['?detailed=true', '?detailed=true']);
  });

  test('a rejected key is reported as an auth problem', async () => {
    const run = listModels(
      { kind: 'openai', name: 'o', apiKey: 'bad' },
      fakeFetch(() => ({ status: 401, body: {} })),
    );
    await expect(run).rejects.toBeInstanceOf(ModelListError);
    await expect(run).rejects.toMatchObject({ code: 'provider.auth' });
  });
});

// Every slash at the end of a base address, and every space before the note of
// a price row's name, began a reading of the rest of the run: 100,000 of them
// took 3 to 6 seconds.
describe('a base address and the name of a price row', () => {
  const head =
    '| Model | Base input tokens | Cache hits and refreshes | Output tokens |\n| :--- | :--- | :--- | :--- |\n';
  const prices = ' | $4 / MTok | $0.20 / MTok | $20 / MTok |';
  const provider = (baseUrl: string) => ({
    kind: 'openai-compatible' as const,
    name: 'x',
    baseUrl,
  });

  test.each([
    ['a name, spaces and a letter', `${head}| Claude X${' '.repeat(100_000)}y${prices}`],
    ['brackets, a line break and a letter', `${head}| ${'('.repeat(100_000)}\rx${prices}`],
    [
      'rows of a name, spaces and a letter',
      head + `| Claude X${' '.repeat(2000)}y${prices}\n`.repeat(2000),
    ],
  ])('a price page of %s is read in time', (_, page) => {
    expect(elapsedMs(() => publishedPrices(page))).toBeLessThan(HOSTILE_LIMIT_MS);
  });

  test('a base address with a long run of slashes inside is read in time', async () => {
    const answer = (async () =>
      new Response(JSON.stringify({ data: [{ id: 'a' }] }))) as typeof fetch;
    const start = performance.now();
    const models = await listModels(
      provider(`https://example.test/v1${'/'.repeat(100_000)}x`),
      answer,
    );
    const took = performance.now() - start;
    expect(took).toBeLessThan(HOSTILE_LIMIT_MS);
    expect(models.map((m) => m.id)).toEqual(['a']);
  });

  test.each([
    ['https://example.test/v1', 'https://example.test/v1/models?detailed=true'],
    ['https://example.test/v1/', 'https://example.test/v1/models?detailed=true'],
    ['https://example.test/v1//', 'https://example.test/v1/models?detailed=true'],
    ['https://example.test/v1///', 'https://example.test/v1/models?detailed=true'],
    ['https://example.test//v1/', 'https://example.test//v1/models?detailed=true'],
    ['https://example.test/v1/?a=/', 'https://example.test/v1/?a=/models?detailed=true'],
  ])('the base address %s asks %s first', async (baseUrl, first) => {
    const asked: string[] = [];
    const answer = (async (input: string | URL | Request) => {
      asked.push(String(input));
      return new Response(JSON.stringify({ data: [{ id: 'a' }] }));
    }) as typeof fetch;
    await listModels(provider(baseUrl), answer);
    expect(asked[0]).toBe(first);
  });

  test.each([
    ['Claude Opus 5.5', ['Claude Opus 5.5']],
    [
      'Claude Mythos 5.2 ([limited availability](https://support.claude.com/en/articles/1))',
      ['Claude Mythos 5.2'],
    ],
    ['Claude Haiku 5.5 (for prompts up to 100,000 tokens)', ['Claude Haiku 5.5']],
    ['Claude Haiku 5.5(note)', ['Claude Haiku 5.5']],
    ['Claude Haiku 5.5   (note)', ['Claude Haiku 5.5']],
    ['Claude Haiku 5.5\t(note)', ['Claude Haiku 5.5']],
    ['Claude X (a) (b)', ['Claude X']],
    ['Claude X (a) b', ['Claude X']],
    ['Claude X (', ['Claude X']],
    ['Claude X )', ['Claude X )']],
    ['(note)', []],
    ['Claude (a)\r(b)', ['Claude (a)']],
    ['Claude (a)\rb', ['Claude (a)\rb']],
    ['Claude\u00a0(a)', ['Claude']],
    ['Claude [a]', ['Claude [a]']],
    ['Claude X <sup>1</sup>', ['Claude X <sup>1</sup>']],
  ])('the price row %j is named %j', (cell, names) => {
    expect([...publishedPrices(`${head}| ${cell}${prices}`).keys()]).toEqual(names);
  });
});

// Whatever a service or the connection said of the key, the error of its list does not repeat it.
describe('the error of a list and of a key request leaves without the key', () => {
  const KEY = 'sk-canary-4f9a1c7e2b8d6a3f5c0e';
  const OTHER_KEY = 'sk-another-90b7d2e8c1f6a5d4b3';
  const ADDRESS = 'https://service.example/v1';

  type Ask = (provider: ProviderConfig, fetchImpl: typeof fetch) => Promise<unknown>;
  const requests: { name: string; kind: ProviderConfig['kind']; ask: Ask }[] = [
    ...serviceKind.options.map((kind) => ({ name: `the list of ${kind}`, kind, ask: listModels })),
    { name: 'the key request of openrouter', kind: 'openrouter', ask: confirmKey },
  ];

  const aProvider = (kind: ProviderConfig['kind']): ProviderConfig => ({
    kind,
    name: 'service',
    baseUrl: ADDRESS,
    apiKey: KEY,
  });

  // The words Node's fetch refuses a header with when the key in it holds a line break.
  const quotingTheKey: typeof fetch = async () => {
    throw new TypeError(`Headers.append: "Bearer ${KEY}" is an invalid header value.`);
  };

  async function listErrorOf(asked: Promise<unknown>): Promise<ModelListError> {
    const error = await asked.catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(ModelListError);
    return error as ModelListError;
  }

  test.each(requests)('$name, when fetch quotes it in an error', async ({ kind, ask }) => {
    const error = await listErrorOf(ask(aProvider(kind), quotingTheKey));
    expect(error.code).toBe('provider.unreachable');
    expect(error.message).toContain(KEY_MARK);
    expect(holdsPieceOf(error, KEY)).toBe(false);
  });

  const answers = requests.flatMap((request) =>
    [400, 500].map((status) => ({ status, ...request })),
  );

  test.each(answers)('$name, when an answer $status repeats it', async ({ status, kind, ask }) => {
    const refusing = fakeFetch(() => ({ status, body: { error: `not a valid key: ${KEY}` } }));
    const error = await listErrorOf(ask(aProvider(kind), refusing));
    expect(error.code).toBe('provider.bad_response');
    expect(holdsPieceOf(error, KEY)).toBe(false);
  });

  test.each(requests)('$name, when the provider got another key meanwhile', async (request) => {
    const provider = aProvider(request.kind);
    const asked = request.ask(provider, quotingTheKey);
    provider.apiKey = OTHER_KEY;
    const error = await listErrorOf(asked);
    expect(error.message).toContain(KEY_MARK);
    expect(holdsPieceOf(error, KEY)).toBe(false);
  });
});
