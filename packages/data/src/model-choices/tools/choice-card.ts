import { modelField } from '@mythori/shared/schemas/model-choices.ts';
import type { ModelChoice } from '@mythori/shared/types/model-choices.ts';
import type { ChoiceRow } from '../types/model-choices.ts';

/** A field's choice as the API shows it: the only way a row leaves the part. */
export function choiceOf(row: ChoiceRow): ModelChoice {
  return { field: row.field, serviceId: row.serviceId, modelId: row.modelId, params: row.params };
}

/** The five fields in their order, each with its choice; a field never chosen shows empty. */
export function fiveChoices(rows: ChoiceRow[]): ModelChoice[] {
  return modelField.options.map((field) => {
    const row = rows.find((candidate) => candidate.field === field);
    if (row === undefined) {
      return { field, serviceId: null, modelId: null, params: {} };
    }
    return choiceOf(row);
  });
}
