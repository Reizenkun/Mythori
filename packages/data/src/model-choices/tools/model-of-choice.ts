import type { ReasoningEffort } from '@mythori/shared/schemas/api.ts';
import { reasoningEffort } from '@mythori/shared/schemas/api.ts';
import type { ModelChoiceParams } from '@mythori/shared/types/model-choices.ts';
import type { MasterKey } from '../../keys/index.ts';
import type { ModelInfo } from '../../model-layer/index.ts';
import {
  createLanguageModel,
  defaultStructuredMode,
  providerOptionsFor,
  rememberListed,
} from '../../model-layer/index.ts';
import { providerConfigOf } from '../../model-services/index.ts';
import type { Chosen, ResolvedModel } from '../types/model-choices.ts';

/** The efforts of thinking, least first: none is not one of them. */
const THINKING_EFFORTS = reasoningEffort.options.filter((effort) => effort !== 'none');

/**
 * The processing tier a call may ask for: none when the service's list says the model does not
 * offer it, so it runs on the ordinary tier. As asked when the list does not say.
 */
function offeredTier(
  info: ModelInfo | null,
  tier: ModelChoiceParams['serviceTier'],
): ModelChoiceParams['serviceTier'] {
  const tiers = info?.serviceTiers ?? null;
  if (tier === undefined || tiers === null) {
    return tier;
  }
  return tiers.includes(tier) ? tier : undefined;
}

/**
 * The reasoning effort a call may ask for, as the service's list says the model takes them, since
 * asking an effort the model does not take fails the request; the rule Claude's thinking is sent
 * by (provider-factory.ts). As asked when no effort is chosen, when the list does not say, or when
 * it takes the one asked. None, which it does not take, gives way to the least effort it takes. An
 * effort of thinking gives way to the nearest one below that it takes, else the least above; none
 * never stands in for one. Nothing when the list takes none of these.
 */
function offeredReasoning(
  info: ModelInfo | null,
  reasoning: ReasoningEffort | undefined,
): ReasoningEffort | undefined {
  const listed = info?.reasoningEfforts ?? null;
  if (reasoning === undefined || listed === null || listed.includes(reasoning)) {
    return reasoning;
  }
  const taken = THINKING_EFFORTS.filter((effort) => listed.includes(effort));
  if (reasoning === 'none') {
    return taken[0];
  }
  const askedAt = THINKING_EFFORTS.indexOf(reasoning);
  const below = taken.filter((effort) => THINKING_EFFORTS.indexOf(effort) < askedAt);
  // The asked one is not taken: with none below, every effort taken lies above it.
  return below.at(-1) ?? taken[0];
}

/**
 * The model's price from the service's list; a model the user's plan covers costs nothing per
 * token. Null when unknown: no entry in the list, or a price missing from it.
 */
function pricingOf(info: ModelInfo | null): ResolvedModel['pricing'] {
  if (info === null) {
    return null;
  }
  if (info.subscription === 'included') {
    return { input: 0, output: 0, cacheRead: 0 };
  }
  const price = info.pricing;
  if (price === null || price.input === null || price.output === null) {
    return null;
  }
  return { input: price.input, output: price.output, cacheRead: price.cacheRead };
}

/**
 * The chosen model, ready to call, with the settings it is called with: a setting left out of the
 * choice stays out, for the caller's own default. A tier or an effort the service's list says the
 * model does not take is not asked. Each call makes a new model, tied to the gate of its service
 * and model. Throws KeyUnreadableError when the service's key cannot be read.
 */
export function modelOfChoice(chosen: Chosen, masterKey: MasterKey): ResolvedModel {
  const { service, modelId, params, info } = chosen;
  const provider = providerConfigOf(service, masterKey);
  const providerOptions = providerOptionsFor(provider, modelId, {
    serviceTier: offeredTier(info, params.serviceTier),
    reasoning: offeredReasoning(info, params.reasoning),
    thinking: info?.thinking ?? null,
  });
  const model = createLanguageModel(service.id, provider, modelId);
  rememberListed(model, info);
  return {
    model,
    serviceId: service.id,
    modelId,
    structured: defaultStructuredMode(provider),
    ...(params.temperature !== undefined && { temperature: params.temperature }),
    ...(params.maxOutputTokens !== undefined && { maxOutputTokens: params.maxOutputTokens }),
    ...(params.callsAtOnce !== undefined && { callsAtOnce: params.callsAtOnce }),
    ...(providerOptions !== undefined && { providerOptions }),
    pricing: pricingOf(info),
  };
}
