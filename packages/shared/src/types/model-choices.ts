import type { z } from 'zod';
import type { modelChoiceInput, modelChoiceParams, modelField } from '../schemas/model-choices.ts';

export type ModelField = z.infer<typeof modelField>;
export type ModelChoiceParams = z.infer<typeof modelChoiceParams>;
export type ModelChoiceInput = z.infer<typeof modelChoiceInput>;

/** One of the five fields as the API shows it: both ids null while nothing is chosen. */
export interface ModelChoice {
  field: ModelField;
  serviceId: string | null;
  modelId: string | null;
  params: ModelChoiceParams;
}
