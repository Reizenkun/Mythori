import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import { t } from 'yapyak';

/** The name of a field where the user picks a model. */
export function fieldName(field: ModelField): string {
  switch (field) {
    case 'junior':
      return t('Junior model');
    case 'middle':
      return t('Middle model');
    case 'strong':
      return t('Strong model');
    case 'uncensored':
      return t('Uncensored model');
    case 'extraction_agent':
      return t('Extraction agent model');
    default:
      return field satisfies never;
  }
}
