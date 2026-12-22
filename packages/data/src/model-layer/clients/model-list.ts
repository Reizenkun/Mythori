import { withoutKey } from '../tools/key-free.ts';
import type { ModelInfo, ModelThinking } from '../types/model-list.ts';
import type { ProviderConfig } from '../types/provider-factory.ts';
import { keyGuardedFetch } from './key-guard.ts';
import { DEFAULT_BASE_URLS } from './provider-factory.ts';

// Fetches the list of models a provider offers, so the user picks from it
// instead of typing ids. Every provider answers differently; the result is
// normalised. Fields a provider does not report stay null — notably pricing
// and context for most OpenAI-compatible servers.

export class ModelListError extends Error {
  readonly code: 'provider.unreachable' | 'provider.auth' | 'provider.bad_response';

  constructor(
    code: 'provider.unreachable' | 'provider.auth' | 'provider.bad_response',
    message: string,
  ) {
    super(message);
    this.code = code;
  }
}

/** The error of a list with the key out of its words: an error of fetch may quote the header it could not send. Any other error is as it was. */
function keyFree(error: unknown, provider: ProviderConfig): unknown {
  if (!(error instanceof ModelListError)) return error;
  return new ModelListError(error.code, withoutKey(error.message, provider.apiKey));
}

type Fetch = typeof fetch;

async function getJson(
  fetchImpl: Fetch,
  url: string,
  headers: Record<string, string>,
): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchImpl(url, { headers });
  } catch (error) {
    throw new ModelListError('provider.unreachable', `${url}: ${String(error)}`);
  }
  if (res.status === 401 || res.status === 403)
    throw new ModelListError('provider.auth', `${url}: HTTP ${res.status}`);
  if (!res.ok) throw new ModelListError('provider.bad_response', `${url}: HTTP ${res.status}`);
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new ModelListError('provider.bad_response', `${url}: not JSON`);
  }
  // Every reader takes the fields of an object: off null it threw a TypeError, which a check of
  // the service passed on as a fault of the program, and off a number or a word it read no list.
  const isObject = typeof body === 'object' && body !== null && !Array.isArray(body);
  if (!isObject) throw new ModelListError('provider.bad_response', `${url}: not a JSON object`);
  return body;
}

const finiteNumber = (value: unknown): number | null => {
  const parsed = typeof value === 'string' ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : null;
};

// A run of slashes at the end is entered only at its first slash: every slash
// of a run began a reading of the rest of it, and 100,000 took 5.6 seconds.
const base = (provider: ProviderConfig) =>
  (provider.baseUrl || DEFAULT_BASE_URLS[provider.kind] || '').replace(/(?<!\/)\/+$/, '');

/** The entries of a list that are objects: one that is not (null, a number) is left out, not the whole list. */
function entriesOf<T>(list: T[] | undefined): T[] {
  if (!Array.isArray(list)) return [];
  return list.filter((entry) => typeof entry === 'object' && entry !== null);
}

/**
 * The entries of one page of a list: none when the page names no list. A list
 * that is no array is refused: read as an empty one, an answer that could not
 * be read showed as a service with no models.
 */
function pageEntries<T>(list: T[] | null | undefined, url: string, field: string): T[] {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list))
    throw new ModelListError('provider.bad_response', `${url}: no "${field}" array`);
  return entriesOf(list);
}

const flag = (value: unknown): boolean | null => (typeof value === 'boolean' ? value : null);
const takesImages = (modalities: unknown): boolean | null =>
  Array.isArray(modalities) ? modalities.includes('image') : null;

/** What the Anthropic list says a model takes: each capability's leaf is `{ supported }`. */
interface AnthropicCapabilities {
  image_input?: { supported?: unknown };
  thinking?: { types?: Record<string, { supported?: unknown } | null | undefined> };
  effort?: Record<string, unknown>;
}

const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

function thinkingOf(capabilities: AnthropicCapabilities | undefined): ModelThinking | null {
  const types = capabilities?.thinking?.types;
  if (!types) return null;
  const accepts = (type: string) => types[type]?.supported === true;
  const effort = capabilities?.effort ?? {};
  const efforts = CLAUDE_EFFORTS.filter(
    (level) => (effort[level] as { supported?: unknown } | null | undefined)?.supported === true,
  );
  return {
    adaptive: accepts('adaptive'),
    enabled: accepts('enabled'),
    disabled: accepts('disabled'),
    betweenTools: accepts('between_tools'),
    efforts,
  };
}

type Prices = NonNullable<ModelInfo['pricing']>;

/** Anthropic's published prices, as its documentation gives them to a program. */
const ANTHROPIC_PRICES_URL = 'https://platform.claude.com/docs/en/about-claude/pricing.md';

const cellsOf = (row: string) =>
  row
    .split('|')
    .slice(1, -1)
    .map((cell) => cell.trim());
/** USD per million tokens out of a cell such as "$0.20 / MTok<sup>1</sup>"; null for any other. */
function dollarsOf(cell: string | undefined): number | null {
  const price = cell?.match(/^\$([0-9]+(?:\.[0-9]+)?)\s*\/\s*MTok/);
  return price ? Number(price[1]) : null;
}

/**
 * A row's name without the note after it («Claude Haiku 5.5 (for prompts up
 * to 100,000 tokens)»). A note opens at a bracket and runs to the cell's end,
 * so a bracket with a line break after it opens none. Read without a pattern:
 * the one that did it began again at every space before a note, and 100,000
 * spaces took 3 seconds.
 */
function nameOf(cell: string): string {
  const lineBreaks = ['\n', '\r', '\u2028', '\u2029'];
  const lastBreak = Math.max(...lineBreaks.map((lineBreak) => cell.lastIndexOf(lineBreak)));
  const note = cell.indexOf('(', lastBreak + 1);
  if (note === -1) return cell;
  return cell.slice(0, note).trimEnd();
}

/**
 * The prices of the page's first table of models, by the model's name as the
 * list names it too («Claude Opus 5.5»). A note after the name is no part of
 * it; of two rows of one model the first counts, its price for a prompt of
 * ordinary length (one model costs more past 100,000 tokens of prompt, and
 * the app's requests are a few thousand). The tables further down price
 * other platforms.
 */
export function publishedPrices(page: string): Map<string, Prices> {
  const prices = new Map<string, Prices>();
  const lines = page.split('\n');
  const head = lines.findIndex((line) => /^\|\s*Model\s*\|/.test(line));
  const headLine = lines[head];
  if (headLine === undefined) return prices;
  const columns = cellsOf(headLine).map((title) => title.toLowerCase());
  const at = {
    input: columns.findIndex((title) => title.startsWith('base input')),
    cacheRead: columns.findIndex((title) => title.startsWith('cache hits')),
    output: columns.findIndex((title) => title.startsWith('output')),
  };
  for (const line of lines.slice(head + 2)) {
    if (!line.startsWith('|')) break;
    const row = cellsOf(line);
    const name = nameOf(row[0] ?? '');
    const input = dollarsOf(row[at.input]);
    const output = dollarsOf(row[at.output]);
    if (!name || input === null || output === null || prices.has(name)) continue;
    prices.set(name, { input, output, cacheRead: dollarsOf(row[at.cacheRead]) });
  }
  return prices;
}

/**
 * What Anthropic charges for each model, read from its pricing page: its
 * list of models names no price, so the app stored $0.00 for every Claude
 * attempt (a run of 36,518 lines showed no cost, and a cap in dollars never
 * fired, 2026-11-16). Only for Anthropic's own address: a service that
 * speaks its format elsewhere sets its own prices. The page is not the API:
 * it gets no key, ten seconds, and when it cannot be read or has changed its
 * shape the list comes without prices, as it always did, and the user types
 * them.
 */
async function anthropicPrices(
  provider: ProviderConfig,
  fetchImpl: Fetch,
): Promise<Map<string, Prices>> {
  const isOwnAddress = base(provider) === base({ ...provider, baseUrl: undefined });
  if (!isOwnAddress) return new Map();
  try {
    const res = await fetchImpl(ANTHROPIC_PRICES_URL, { signal: AbortSignal.timeout(10_000) });
    return res.ok ? publishedPrices(await res.text()) : new Map();
  } catch {
    return new Map();
  }
}

async function anthropic(
  provider: ProviderConfig,
  fetchImpl: Fetch,
  pricesFetch: Fetch,
): Promise<ModelInfo[]> {
  const out: ModelInfo[] = [];
  const prices = await anthropicPrices(provider, pricesFetch);
  let after: string | undefined;
  const headers = {
    'x-api-key': provider.apiKey ?? '',
    'anthropic-version': '2023-06-01',
    ...provider.headers,
  };
  for (let page = 0; page < 20; page++) {
    const url = `${base(provider)}/models?limit=1000${after ? `&after_id=${encodeURIComponent(after)}` : ''}`;
    const body = (await getJson(fetchImpl, url, headers)) as {
      data?: { id: string; display_name?: string; capabilities?: AnthropicCapabilities }[];
      has_more?: boolean;
      last_id?: string;
    };
    for (const model of pageEntries(body.data, url, 'data')) {
      out.push({
        id: model.id,
        name: model.display_name ?? null,
        contextLength: null,
        maxOutputTokens: null,
        pricing: prices.get(model.display_name ?? '') ?? null,
        subscription: null,
        serviceTiers: null,
        vision: flag(model.capabilities?.image_input?.supported),
        thinking: thinkingOf(model.capabilities),
      });
    }
    if (!body.has_more || !body.last_id) break;
    after = body.last_id;
  }
  return out;
}

interface GooglePage {
  models?: {
    name: string;
    displayName?: string;
    inputTokenLimit?: number;
    outputTokenLimit?: number;
    supportedGenerationMethods?: string[];
  }[];
  nextPageToken?: string;
}

/**
 * The first page of a Google-format list, with the headers that got it. A
 * service that speaks Google's format at an address of its own may take the
 * key header for its calls and refuse it for its list: one such relay answered
 * the list 401 to `x-goog-api-key` and gave it to the same key as a bearer
 * token. So its refusal is asked once more that way. Google itself is never
 * sent the key as a bearer token: its refusal is the answer.
 */
async function firstGooglePage(
  provider: ProviderConfig,
  fetchImpl: Fetch,
  url: string,
): Promise<{ body: GooglePage; headers: Record<string, string> }> {
  // The key goes in a header: an address is written into every error of a list.
  const headers = { 'x-goog-api-key': provider.apiKey ?? '', ...provider.headers };
  try {
    return { body: (await getJson(fetchImpl, url, headers)) as GooglePage, headers };
  } catch (error) {
    const isRefused = error instanceof ModelListError && error.code === 'provider.auth';
    if (!isRefused || !provider.baseUrl) throw error;
  }
  const asBearer = { authorization: `Bearer ${provider.apiKey ?? ''}`, ...provider.headers };
  return { body: (await getJson(fetchImpl, url, asBearer)) as GooglePage, headers: asBearer };
}

async function google(provider: ProviderConfig, fetchImpl: Fetch): Promise<ModelInfo[]> {
  const out: ModelInfo[] = [];
  const list = `${base(provider)}/models?pageSize=1000`;
  const first = await firstGooglePage(provider, fetchImpl, list);
  let body = first.body;
  for (let page = 0; page < 20; page++) {
    for (const model of pageEntries(body.models, list, 'models')) {
      // Methods that are no array say nothing: the entry is left out, as one without generateContent.
      const methods = model.supportedGenerationMethods;
      const isChatModel = Array.isArray(methods) && methods.includes('generateContent');
      if (!isChatModel) continue;
      // A model without a name has no id to be picked by.
      if (typeof model.name !== 'string') continue;
      out.push({
        id: model.name.replace(/^models\//, ''),
        name: model.displayName ?? null,
        contextLength: finiteNumber(model.inputTokenLimit),
        maxOutputTokens: finiteNumber(model.outputTokenLimit),
        pricing: null,
        subscription: null,
        serviceTiers: null,
        vision: null,
      });
    }
    if (!body.nextPageToken) break;
    body = (await getJson(
      fetchImpl,
      `${list}&pageToken=${encodeURIComponent(body.nextPageToken)}`,
      first.headers,
    )) as GooglePage;
  }
  return out;
}

interface OpenAiStyleModel {
  id: string;
  name?: string;
  context_length?: number;
  context_window_tokens?: number;
  max_output_tokens?: number;
  maximum_output_tokens?: number;
  top_provider?: { max_completion_tokens?: number };
  pricing?: Record<string, unknown>;
  subscription?: { included?: boolean };
  supported_service_tiers?: string[];
  /** OpenRouter and its kin: what the model takes in. */
  architecture?: { input_modalities?: unknown };
  input_modalities?: unknown;
  /** nano-gpt's detailed list and others like it. */
  capabilities?: { vision?: unknown };
  /** OpenRouter and its kin: the request parameters the model takes (`structured_outputs`, `reasoning`, `tools`…). */
  supported_parameters?: unknown;
}

/** Prices in nano-dollars per million tokens, each processing tier priced on its own (Experiential Labs). */
function nanoPricing(
  pricing: Record<string, unknown>,
): Pick<ModelInfo, 'pricing' | 'serviceTiers'> {
  const dollars = (key: string) => {
    const value = finiteNumber(pricing[key]);
    return value === null ? null : value / 1e9;
  };
  return {
    pricing: {
      input: dollars('input_nano_usd_per_million_tokens'),
      output: dollars('output_nano_usd_per_million_tokens'),
      cacheRead: dollars('cached_input_nano_usd_per_million_tokens'),
    },
    serviceTiers: [
      'default',
      ...(pricing.flex ? ['flex'] : []),
      ...(pricing.priority ? ['priority'] : []),
    ],
  };
}

/**
 * The prices a list gives per token or per million tokens, per million
 * tokens; null when it gives none, also under a `pricing` that prices
 * something else (a picture model's price per image).
 */
function listedPricing(pricing: Record<string, unknown> | undefined): ModelInfo['pricing'] {
  if (!pricing) return null;
  // nano-gpt names its unit (`per_million_tokens`); OpenRouter, whose form
  // this is, names none and prices per token, whatever kind of provider serves it.
  const isPerMillion = typeof pricing.unit === 'string' && /million/i.test(pricing.unit);
  const scale = isPerMillion ? 1 : 1_000_000;
  // OpenRouter lists a router, priced as the model it picks, at "-1": no price, not a negative one.
  const amount = (key: string) => {
    const value = finiteNumber(pricing[key]);
    return value === null || value < 0 ? null : value;
  };
  const price = (key: string) => {
    const value = amount(key);
    return value === null ? null : value * scale;
  };
  const cacheReadPer1k = amount('cacheReadInputPer1kTokens');
  const listed = {
    input: price('prompt'),
    output: price('completion'),
    cacheRead: cacheReadPer1k !== null ? cacheReadPer1k * 1000 : price('input_cache_read'),
  };
  return listed.input === null && listed.output === null ? null : listed;
}

/** Whether a plan covers the model (nano-gpt says), or that the list does not say. */
function subscriptionOf(subscription: OpenAiStyleModel['subscription']): ModelInfo['subscription'] {
  if (!subscription) return null;
  return subscription.included ? 'included' : 'billed';
}

/**
 * What a list of the parameters a model takes says of it; nothing for a list
 * that names none. A model with no reasoning parameter takes no effort; with
 * one it reasons, and which efforts it takes the list does not say.
 */
function fromParameters(
  parameters: unknown,
): Pick<ModelInfo, 'structured' | 'reasons' | 'reasoningEfforts'> {
  if (!Array.isArray(parameters)) return {};
  const takes = (name: string) => parameters.includes(name);
  const reasons = takes('reasoning') || takes('reasoning_effort');
  return {
    structured: takes('structured_outputs'),
    reasons,
    ...(reasons ? {} : { reasoningEfforts: [] }),
  };
}

function fromOpenAiStyle(model: OpenAiStyleModel): ModelInfo {
  // A `pricing` that is no object (a word, a number) names no price.
  const isPricingObject = typeof model.pricing === 'object' && model.pricing !== null;
  const pricing = isPricingObject ? model.pricing : undefined;
  const nano =
    pricing && 'input_nano_usd_per_million_tokens' in pricing ? nanoPricing(pricing) : null;
  return {
    id: model.id,
    name: model.name ?? null,
    contextLength: finiteNumber(model.context_length) ?? finiteNumber(model.context_window_tokens),
    maxOutputTokens:
      finiteNumber(model.max_output_tokens) ??
      finiteNumber(model.maximum_output_tokens) ??
      finiteNumber(model.top_provider?.max_completion_tokens),
    pricing: nano?.pricing ?? listedPricing(pricing),
    subscription: subscriptionOf(model.subscription),
    serviceTiers: Array.isArray(model.supported_service_tiers)
      ? model.supported_service_tiers
      : (nano?.serviceTiers ?? null),
    vision:
      takesImages(model.architecture?.input_modalities) ??
      takesImages(model.input_modalities) ??
      flag(model.capabilities?.vision),
    ...fromParameters(model.supported_parameters),
  };
}

async function openAiStyle(provider: ProviderConfig, fetchImpl: Fetch): Promise<ModelInfo[]> {
  const headers: Record<string, string> = { ...provider.headers };
  if (provider.apiKey) headers.authorization = `Bearer ${provider.apiKey}`;
  const url = `${base(provider)}/models`;
  // nano-gpt and some gateways give pricing and plan coverage only when asked.
  // A server that takes no such query answers it otherwise; a rejected key or a
  // server that does not answer would fail the plain request the same way.
  const detailed = await getJson(fetchImpl, `${url}?detailed=true`, headers).catch(
    (error: unknown) => {
      if (error instanceof ModelListError && error.code === 'provider.bad_response') return null;
      throw error;
    },
  );
  let body = detailed as { data?: OpenAiStyleModel[] } | null;
  if (!body?.data?.length)
    body = (await getJson(fetchImpl, url, headers)) as { data?: OpenAiStyleModel[] };
  if (!Array.isArray(body.data))
    throw new ModelListError('provider.bad_response', `${url}: no "data" array`);
  // What a plan covers comes only from the model list: no service's own catalog is read by its address (2026-11-08).
  return entriesOf(body.data).map((model) => fromOpenAiStyle(model));
}

interface XaiModel {
  id: string;
  input_modalities?: unknown;
  prompt_text_token_price?: unknown;
  cached_prompt_text_token_price?: unknown;
  completion_text_token_price?: unknown;
  capabilities?: { reasoning_effort?: unknown };
}

/** xAI prices in US cents per 100 million tokens. */
const xaiDollars = (value: unknown): number | null => {
  const cents = finiteNumber(value);
  return cents === null ? null : cents / 10_000;
};

/**
 * A list of language models beside the general one, in the form xAI keeps:
 * the prices, what each model takes in and its reasoning efforts; only the
 * general list, which also holds image and video models, has each model's
 * window and output limit. Prices are the base ones: past a request's long-context threshold
 * (200K) xAI bills it at a higher rate. Null when the service keeps none.
 */
async function languageModels(
  provider: ProviderConfig,
  fetchImpl: Fetch,
  general: ModelInfo[],
): Promise<ModelInfo[] | null> {
  const headers: Record<string, string> = { ...provider.headers };
  if (provider.apiKey) headers.authorization = `Bearer ${provider.apiKey}`;
  const body = (await getJson(fetchImpl, `${base(provider)}/language-models`, headers).catch(
    () => null,
  )) as { models?: XaiModel[] } | null;
  if (!Array.isArray(body?.models)) return null;
  const generalModels = new Map(general.map((model) => [model.id, model]));
  return entriesOf(body.models).map((model) => {
    const efforts = model.capabilities?.reasoning_effort;
    const inGeneral = generalModels.get(model.id);
    return {
      id: model.id,
      name: null,
      contextLength: inGeneral?.contextLength ?? null,
      maxOutputTokens: inGeneral?.maxOutputTokens ?? null,
      pricing: {
        input: xaiDollars(model.prompt_text_token_price),
        output: xaiDollars(model.completion_text_token_price),
        cacheRead: xaiDollars(model.cached_prompt_text_token_price),
      },
      subscription: null,
      serviceTiers: null,
      vision: takesImages(model.input_modalities),
      reasoningEfforts: Array.isArray(efforts)
        ? efforts.filter((e): e is string => typeof e === 'string')
        : null,
    };
  });
}

/**
 * The general list, or the language models a service lists beside it when the
 * general one names no price: read by what the service answers, never by its
 * address, so the same service behind another one is read the same way.
 */
async function pricedModels(provider: ProviderConfig, fetchImpl: Fetch): Promise<ModelInfo[]> {
  const general = await openAiStyle(provider, fetchImpl);
  if (general.some((model) => model.pricing)) return general;
  return (await languageModels(provider, fetchImpl, general)) ?? general;
}

/** `pricesFetch` asks another site than the service's for prices: it gets no key, and may follow a redirect. */
function modelsOf(
  provider: ProviderConfig,
  fetchImpl: Fetch,
  pricesFetch: Fetch,
): Promise<ModelInfo[]> {
  if (provider.kind === 'anthropic') return anthropic(provider, fetchImpl, pricesFetch);
  if (provider.kind === 'google') return google(provider, fetchImpl);
  return pricedModels(provider, fetchImpl);
}

/**
 * Bump when the reader learns to read something more from a service's list,
 * or reads one otherwise (2: structured output, and that a model takes no
 * reasoning effort; 3: a `pricing` without a price of text is no price; 4: that
 * a model reasons, from a list that names no effort; 5: prices per token or
 * per million by the list's own unit, not the kind of provider; 6: a negative
 * price is none; 7: how a Claude model thinks; 8: the output limit the general
 * list names is kept beside a list of language models). A list stored by an
 * older reader is fetched again by itself: the
 * user's services were last listed days before the app could read which
 * models take images, and showed none of it.
 */
export const MODEL_LIST_VERSION = 8;

export async function listModels(
  provider: ProviderConfig,
  fetchImpl: Fetch = fetch,
): Promise<ModelInfo[]> {
  // A copy: the caller may give the provider another key while the list is awaited.
  const asked = { ...provider };
  const guarded = keyGuardedFetch(fetchImpl, asked.apiKey) ?? fetchImpl;
  try {
    const models = await modelsOf(asked, guarded, fetchImpl);
    // An entry without an id cannot be picked, and stored it fails the whole check.
    const named = models.filter((model) => typeof model.id === 'string');
    return named.sort((a, b) => a.id.localeCompare(b.id));
  } catch (error) {
    throw keyFree(error, asked);
  }
}

/**
 * Asks a service whose list of models is public about the key itself. OpenRouter answers its
 * list to a wrong key and to none alike (measured 2026-12-02), so only its key request tells a
 * key it refuses. Another kind gets no request: its list asks for the key. Fails as the list
 * does, with a ModelListError.
 */
export async function confirmKey(
  provider: ProviderConfig,
  fetchImpl: Fetch = fetch,
): Promise<void> {
  if (provider.kind !== 'openrouter') return;
  const asked = { ...provider };
  const guarded = keyGuardedFetch(fetchImpl, asked.apiKey) ?? fetchImpl;
  const headers: Record<string, string> = { ...asked.headers };
  if (asked.apiKey) headers.authorization = `Bearer ${asked.apiKey}`;
  try {
    await getJson(guarded, `${base(asked)}/key`, headers);
  } catch (error) {
    throw keyFree(error, asked);
  }
}
