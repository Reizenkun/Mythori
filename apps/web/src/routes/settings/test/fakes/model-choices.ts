import { modelField } from '@mythori/shared/schemas/model-choices.ts';
import type { ModelChoice } from '@mythori/shared/types/model-choices.ts';
import type { ModelOption } from '../../types/choices.ts';

/** The five fields as the backend sends them, none chosen but the ones given. */
export function fiveChoices(...chosen: ModelChoice[]): ModelChoice[] {
  return modelField.options.map((field) => {
    const given = chosen.find((choice) => choice.field === field);
    return given ?? { field, serviceId: null, modelId: null, params: {} };
  });
}

/** A model of a service's list as the backend sends it, with all that the list says of it. */
export function backendModel({ id, name }: ModelOption) {
  return {
    id,
    name,
    contextLength: 200_000,
    maxOutputTokens: null,
    pricing: { input: 3, output: 15, cacheRead: null },
    subscription: null,
    serviceTiers: ['flex'],
    vision: true,
    reasoningEfforts: ['low', 'high'],
    structured: true,
    thinking: null,
  };
}
