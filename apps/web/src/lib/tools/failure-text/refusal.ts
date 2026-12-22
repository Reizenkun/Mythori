import { t } from 'yapyak';
import type { Refusal } from '../../types/api.ts';

const UNEXPECTED_ERROR = 'server.unexpected';

/** The text for a refusal no page has a text of its own for. */
export function refusalText(refusal: Refusal): string {
  if (refusal.code === UNEXPECTED_ERROR) {
    return t('The data service ran into an error');
  }
  return t('The data service refused the request');
}
