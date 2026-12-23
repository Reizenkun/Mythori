import { createAnthropic } from '@ai-sdk/anthropic';
import { getModelCapabilities } from '@ai-sdk/anthropic/internal';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { ReasoningEffort } from '@mythori/shared/schemas/api.ts';
import { rememberKey } from '../tools/key-free.ts';
import { gateModel } from '../tools/service-gate.ts';
import type { ModelInfo, ModelThinking } from '../types/model-list.ts';
import type {
  CallParams,
  OptionValue,
  ProviderConfig,
  ProviderKind,
  ProviderOptions,
  ThinkingCall,
} from '../types/provider-factory.ts';
import { keyGuardedFetch } from './key-guard.ts';
import { streamGuardedFetch } from './stream-guard.ts';

/**
 * OpenAI-compatible endpoints get only `response_format: json_object` from the
 * AI SDK, without the schema, and models then invent their own shape. For
 * them the schema goes into the system prompt instead.
 */
export function defaultStructuredMode(
  provider: Pick<ProviderConfig, 'kind' | 'structuredMode'>,
): 'native' | 'prompt' {
  if (provider.structuredMode) return provider.structuredMode;
  return provider.kind === 'openai-compatible' || provider.kind === 'openrouter'
    ? 'prompt'
    : 'native';
}

export const DEFAULT_BASE_URLS: Record<ProviderKind, string | null> = {
  anthropic: 'https://api.anthropic.com/v1',
  openai: 'https://api.openai.com/v1',
  google: 'https://generativelanguage.googleapis.com/v1beta',
  openrouter: 'https://openrouter.ai/api/v1',
  'openai-compatible': null,
  'github-copilot': null,
};

/**
 * The models of a service that speaks OpenAI's protocol and whose own document says that its
 * max_tokens counts the thinking (thinkingRoom).
 */
const thinkingCounted = new WeakSet<object>();

function isThinkingCounted(model: unknown): model is object {
  return typeof model === 'object' && model !== null && thinkingCounted.has(model);
}

type Listed = Pick<ModelInfo, 'reasons' | 'maxOutputTokens'>;

const listedModels = new WeakMap<object, Listed>();

/**
 * Remembers what the service's list says of the model's thinking and of the length of its
 * answer, for the room of its calls (thinkingRoom). Null, or a value that is no object: nothing is
 * kept.
 */
export function rememberListed(model: unknown, info: Listed | null): void {
  if (typeof model !== 'object' || model === null || info === null) return;
  listedModels.set(model, { reasons: info.reasons, maxOutputTokens: info.maxOutputTokens });
}

/**
 * Builds an AI SDK language model for `modelId` on the service `serviceId`, set up as `provider`.
 * A model made here is for streamed calls: an answer with a good status that is no stream of
 * events is thrown as a failure. `fetch` is for tests.
 */
export function createLanguageModel(
  serviceId: string,
  provider: ProviderConfig,
  modelId: string,
  fetch?: typeof globalThis.fetch,
) {
  const baseURL = provider.baseUrl || DEFAULT_BASE_URLS[provider.kind] || undefined;
  const guardedFetch = streamGuardedFetch(keyGuardedFetch(fetch, provider.apiKey));
  const model = modelOf(provider, modelId, baseURL, guardedFetch);
  // Each model of a service has a gate of its own, found by the service's id and the model's: a
  // refusal of one model slows no other, a new key keeps the gate, and no key reaches the gate's.
  gateModel(model, serviceId, modelId);
  // For the words of its failed calls, which may repeat the key (structured-call.ts).
  rememberKey(model, provider.apiKey);
  if (provider.kind === 'openrouter') thinkingCounted.add(model);
  return model;
}

/** `fetch` without the header the SDK writes for an empty key; a header of the service's own stays. */
function withoutEmptyBearer(
  fetchImpl: typeof globalThis.fetch | undefined,
): typeof globalThis.fetch {
  return (input, init) => {
    const send = fetchImpl ?? globalThis.fetch;
    const headers = new Headers(init?.headers);
    if (headers.get('authorization') !== 'Bearer') {
      return send(input, init);
    }
    headers.delete('authorization');
    return send(input, { ...init, headers });
  };
}

function modelOf(
  provider: ProviderConfig,
  modelId: string,
  baseURL: string | undefined,
  fetch?: typeof globalThis.fetch,
) {
  const apiKey = provider.apiKey ?? undefined;
  // Given no key, the SDKs of these three read one from the program's environment and send it to
  // the service; given an empty one, they send that, as the check of a service does. OpenAI's
  // writes it as a bare "Bearer", which goes, so that no authorization goes, as with the check.
  const keyOrEmpty = provider.apiKey ?? '';
  const headers = provider.headers;
  switch (provider.kind) {
    case 'anthropic':
      return createAnthropic({ apiKey: keyOrEmpty, baseURL, headers, fetch })(modelId);
    case 'openai': {
      const sent = provider.apiKey ? fetch : withoutEmptyBearer(fetch);
      return createOpenAI({ apiKey: keyOrEmpty, baseURL, headers, fetch: sent })(modelId);
    }
    case 'google':
      return createGoogleGenerativeAI({ apiKey: keyOrEmpty, baseURL, headers, fetch })(modelId);
    case 'openrouter':
    case 'openai-compatible':
      if (!baseURL) throw new Error(`Provider "${provider.name}" needs a base URL`);
      // A fixed internal name: it is also the providerOptions key that carries
      // extra body fields such as service_tier.
      return createOpenAICompatible({
        name: COMPATIBLE_NAME,
        baseURL,
        apiKey,
        headers,
        includeUsage: true,
        fetch,
      })(modelId);
    case 'github-copilot':
      // The Copilot subscription runs only the extraction agent, through the Copilot SDK.
      throw new Error(
        `Provider "${provider.name}" (GitHub Copilot) can only run the extraction agent`,
      );
  }
}

const COMPATIBLE_NAME = 'vn';

const OPTION_FIELDS = {
  tier: new Set(['serviceTier', 'service_tier']),
  reasoning: new Set([
    'reasoningEffort',
    'reasoning_effort',
    'thinking',
    'effort',
    'thinkingConfig',
  ]),
};

/** The same providerOptions without one option (the tier or how much the model thinks); the very same object when they do not set it. */
export function withoutOption<T extends ProviderOptions | undefined>(
  options: T,
  option: keyof typeof OPTION_FIELDS,
): T | undefined {
  const fields = OPTION_FIELDS[option];
  if (!options || !Object.values(options).some((o) => Object.keys(o).some((f) => fields.has(f))))
    return options;
  const kept = Object.entries(options)
    .map(
      ([provider, o]) =>
        [provider, Object.fromEntries(Object.entries(o).filter(([f]) => !fields.has(f)))] as const,
    )
    .filter(([, o]) => Object.keys(o).length > 0);
  return kept.length ? (Object.fromEntries(kept) as T) : undefined;
}

/**
 * What each level asks of a Claude or a Gemini model; «none» is below.
 *
 * `level` is Claude's effort (Claude 4.6 and later think adaptively, and take
 * no budget on Opus 4.7 and later) and Gemini's thinkingLevel (Gemini 3 and
 * later). Claude has no effort below low. Gemini's least level differs by
 * model (minimal on Gemini 3 Flash, low on the Pro models), and a level a
 * model refuses goes out again with no thinkingConfig, at the model's own
 * default, the most on Gemini 3 Pro: so low, which every Gemini 3 model
 * takes, is the least sent. Gemini 3 Pro refuses medium the same way.
 *
 * `budget`, in tokens, is for a model that thinks on a budget (Claude 4.5
 * and older, Gemini 2.5): what the cost estimate counts the level to think a
 * line (10, 40, 120, 300 tokens) over the
 * 40 lines of a translation chunk, so the estimate never counts less than
 * such a model may think; minimal rises to 1024, the least Anthropic takes.
 * The budget counts against the output limit on both APIs, so the request's
 * limit grows by it and the answer keeps the step's: the Anthropic SDK adds
 * it to max_tokens itself, thinkingRoom does it for Gemini, and gives a
 * model that thinks by a level the same room.
 */
const THINKING: Record<
  Exclude<ReasoningEffort, 'none'>,
  { level: 'low' | 'medium' | 'high'; budget: number }
> = {
  minimal: { level: 'low', budget: 1024 },
  low: { level: 'low', budget: 1600 },
  medium: { level: 'medium', budget: 4800 },
  high: { level: 'high', budget: 12_000 },
};

/**
 * How a Claude model thinks by the AI SDK's table of ids (getModelCapabilities),
 * for a model the service's list says nothing of: an id the table does not
 * know as Claude's is taken to think on a budget, and the efforts are the
 * levels THINKING sends.
 */
function tableThinking(modelId: string): ModelThinking {
  const model = getModelCapabilities(modelId);
  return {
    adaptive: model.supportsAdaptiveThinking,
    enabled: !model.supportsAdaptiveThinking,
    disabled: !model.rejectsThinkingDisabled,
    betweenTools: model.supportsBetweenToolsThinking,
    efforts: ['low', 'medium', 'high'],
  };
}

type ClaudeLevel = 'low' | 'medium' | 'high';
/** Claude's levels this program sends, least first. */
const CLAUDE_LEVELS: readonly ClaudeLevel[] = ['low', 'medium', 'high'];

/**
 * The effort a model is sent for `asked`: that level when its list holds it,
 * else the nearest lower level it holds, else the least above; undefined when
 * it holds none of the three. A level outside them (xhigh, max) is never
 * sent: the output room is counted for these three only (thinkingRoom).
 */
function effortTaken(efforts: string[], asked: ClaudeLevel): ClaudeLevel | undefined {
  const held = CLAUDE_LEVELS.filter((level) => efforts.includes(level));
  const askedAt = CLAUDE_LEVELS.indexOf(asked);
  const atOrBelow = held.filter((level) => CLAUDE_LEVELS.indexOf(level) <= askedAt);
  return atOrBelow.at(-1) ?? held[0];
}

/**
 * Thinking off as the model takes it: `disabled`, else `between_tools`
 * (Sonnet 5.5). A model that takes neither always thinks (Opus 5.5, Fable),
 * so it gets the least effort it takes instead. A model whose list holds none
 * of the three levels is sent no effort: an adaptive one its thinking alone,
 * as when it is asked to think, and any other nothing.
 */
function thinkingOff(model: ModelThinking): Record<string, OptionValue> {
  if (model.disabled) return { thinking: { type: 'disabled' } };
  if (model.betweenTools) return { thinking: { type: 'between_tools' } };
  const leastEffort = effortTaken(model.efforts, 'low');
  if (leastEffort !== undefined) return { effort: leastEffort };
  return model.adaptive ? { thinking: { type: 'adaptive' } } : {};
}

/**
 * Claude's thinking: adaptive with the effort, or on a budget, as the
 * service's list says the model takes it (`listed`), else as the SDK's table
 * knows it. «none», and a model that cannot think, turn thinking off. While
 * thinking, the SDK leaves the step's temperature out, as the API asks. An
 * effort the model's list does not hold is refused by the service, so the
 * effort sent is one it holds (effortTaken); with none of the three, the
 * model thinks adaptively at its own default.
 */
function claudeThinking(
  modelId: string,
  reasoning: ReasoningEffort,
  listed: ModelThinking | null | undefined,
): Record<string, OptionValue> {
  const model = listed ?? tableThinking(modelId);
  const canThink = model.adaptive || model.enabled;
  if (reasoning === 'none' || !canThink) return thinkingOff(model);
  const { level, budget } = THINKING[reasoning];
  if (!model.adaptive) return { thinking: { type: 'enabled', budgetTokens: budget } };
  const effort = effortTaken(model.efforts, level);
  if (effort === undefined) return { thinking: { type: 'adaptive' } };
  return { thinking: { type: 'adaptive' }, effort };
}

/**
 * Gemini's thinkingConfig: a budget for Gemini 2.5 (the SDK's docs: Gemini 3
 * and later take a level instead), where 0 turns thinking off on the models
 * that allow it; Gemini 3 and later cannot stop thinking, so «none» is their
 * least level.
 */
function geminiThinking(modelId: string, reasoning: ReasoningEffort): Record<string, OptionValue> {
  const isOnBudget = /(^|[/.])gemini-2(?:[.-]|$)/i.test(modelId);
  const asked = reasoning === 'none' ? null : THINKING[reasoning];
  if (isOnBudget) return { thinkingConfig: { thinkingBudget: asked?.budget ?? 0 } };
  return { thinkingConfig: { thinkingLevel: asked?.level ?? THINKING.minimal.level } };
}

/** The largest budget among the levels sent as `level`: minimal and low both go out as low. */
function levelRoom(level: OptionValue | undefined): number {
  const budgets = Object.values(THINKING)
    .filter((thinking) => thinking.level === level)
    .map((thinking) => thinking.budget);
  return Math.max(0, ...budgets);
}

/** The budget of the level an effort names; 0 for «none» and for no effort. */
function effortRoom(effort: OptionValue | undefined): number {
  const isLevel = typeof effort === 'string' && effort in THINKING;
  return isLevel ? THINKING[effort as keyof typeof THINKING].budget : 0;
}

/** The room of a model whose service counts the thinking by its own document (thinkingRoom). */
function countedRoom(
  effort: OptionValue | undefined,
  { isReasoningRefused, answerLimit }: ThinkingCall,
  listed: Listed | undefined,
): number {
  const isAtDefault = isReasoningRefused || (effort === undefined && listed?.reasons === true);
  const room = isAtDefault ? levelRoom('high') : effortRoom(effort);
  const longest = listed?.maxOutputTokens ?? null;
  return longest === null ? room : Math.min(room, Math.max(0, longest - answerLimit));
}

/**
 * The tokens a call's output limit grows by for the model's thinking, so the
 * answer keeps the step's own limit; 0 when the options set no thinking,
 * except for a model of OpenRouter that thinks unasked (below).
 * Gemini's budget is that room; the Anthropic SDK adds Claude's budget to
 * max_tokens itself. A model that thinks by a level (Claude's effort,
 * Gemini's thinkingLevel) is sent no budget, yet its thinking counts against
 * the limit all the same, so it gets the level's budget (THINKING) as room:
 * without it claude-haiku-5-5 at high spent the step's 8000 tokens on 5 of 9
 * real 40-line chunks and gave no answer, and at medium came within 900
 * tokens of the limit (measured 2026-11-12). OpenAI's max_output_tokens
 * counts the reasoning too (its reasoning guide): an effort gets its level's
 * budget. OpenRouter's max_tokens counts it by its own document, so an effort
 * gets the same there. An OpenAI-compatible service gets none: whether its
 * max_tokens counts the thinking is the service's own, and no document settles
 * it for them all. A Claude model sent adaptive thinking without an effort
 * thinks at its own default, which the program does not know, so it gets the
 * room of the highest level the program sends. So does a model of OpenRouter
 * whose reasoning option was turned down: one that would not go without
 * reasoning was asked again with no option, and 3 of its 4 answers were cut
 * off at the step's 8000 tokens (measured 2026-12-23). And so does one sent no
 * effort that the service's list says reasons; one the list does not speak of
 * gets none. OpenRouter sends a request only to the providers that allow an
 * answer of its max_tokens, so there the room never lifts the limit above the
 * length the list gives for the model.
 */
export function thinkingRoom(options: ProviderOptions | undefined, call?: ThinkingCall): number {
  const effort = options?.anthropic?.effort;
  if (effort !== undefined) return levelRoom(effort);
  const thinking = options?.anthropic?.thinking;
  const isAdaptiveAlone = typeof thinking === 'object' && thinking.type === 'adaptive';
  if (isAdaptiveAlone) return levelRoom('high');
  if (options?.openai !== undefined) return effortRoom(options.openai.reasoningEffort);
  if (call !== undefined && isThinkingCounted(call.model)) {
    const asked = options?.[COMPATIBLE_NAME]?.reasoningEffort;
    return countedRoom(asked, call, listedModels.get(call.model));
  }
  const config = options?.google?.thinkingConfig;
  if (typeof config !== 'object') return 0;
  if (typeof config.thinkingBudget === 'number') return config.thinkingBudget;
  return levelRoom(config.thinkingLevel);
}

/** providerOptions for one call of `modelId`, in the shape each AI SDK provider expects. */
export function providerOptionsFor(
  provider: Pick<ProviderConfig, 'kind'>,
  modelId: string,
  params: CallParams,
): ProviderOptions | undefined {
  const tier = params.serviceTier && params.serviceTier !== 'default' ? params.serviceTier : null;
  const effort = params.reasoning ?? null;
  if (!tier && !effort) return undefined;
  switch (provider.kind) {
    case 'openai':
      return {
        openai: { ...(tier && { serviceTier: tier }), ...(effort && { reasoningEffort: effort }) },
      };
    case 'openrouter':
    case 'openai-compatible':
      // Unknown fields go into the body as written; the effort is the SDK's own
      // option, which it sends as reasoning_effort (a raw field would be overwritten).
      return {
        [COMPATIBLE_NAME]: {
          ...(tier && { service_tier: tier }),
          ...(effort && { reasoningEffort: effort }),
        },
      };
    // Anthropic and Google take no tier.
    case 'anthropic':
      return effort ? { anthropic: claudeThinking(modelId, effort, params.thinking) } : undefined;
    case 'google':
      return effort ? { google: geminiThinking(modelId, effort) } : undefined;
    case 'github-copilot':
      return undefined;
  }
}
