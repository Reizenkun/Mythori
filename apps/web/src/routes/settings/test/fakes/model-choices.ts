import { modelField } from '@mythori/shared/schemas/model-choices.ts';
import type { ModelChoice } from '@mythori/shared/types/model-choices.ts';
import type { ApiAnswer } from '../../../../lib/types/api.ts';
import type { ChoiceDoors, FieldChoice, ModelOption } from '../../types/choices.ts';
import { heldCalls } from './held-doors.ts';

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

// One door that also keeps what each call asked for.
function heldDoor<Asked, T>() {
  const asked: Asked[] = [];
  const { ask, give } = heldCalls<T>();
  return {
    asked,
    ask: (what: Asked): Promise<ApiAnswer<T>> => {
      asked.push(what);
      return ask();
    },
    give,
  };
}

/** Stand-in doors of the choices whose answers the test lets go one by one. */
export function heldChoiceDoors() {
  const lists = heldDoor<null, FieldChoice[]>();
  const sets = heldDoor<FieldChoice, FieldChoice>();
  const models = heldDoor<string, ModelOption[]>();
  const doors: ChoiceDoors = {
    list: () => lists.ask(null),
    set: sets.ask,
    models: models.ask,
  };
  return { doors, lists, sets, models };
}
