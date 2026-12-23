import { t } from 'yapyak';
import type { Trouble } from '../../types/trouble.ts';
import { apiFailureText } from './api-failure.ts';
import { refusalText } from './refusal.ts';

/** What to tell the user when a call ended without what it asked for. */
export function troubleText(trouble: Trouble): string {
  if (trouble.status === 'refused') {
    return refusalText(trouble.refusal);
  }
  // Only an aborted request has no text there.
  return apiFailureText(trouble.failure) ?? t('The request was stopped');
}

/** What the trouble holds beside its text, in English or a code; null when there is nothing more to say. */
export function troubleDetail(trouble: Trouble): string | null {
  if (trouble.status === 'refused') {
    return trouble.refusal.code;
  }
  const { failure } = trouble;
  if (failure.kind === 'no_backend') {
    const { detail } = failure.failure;
    return detail.trim() === '' ? null : detail;
  }
  if (failure.kind === 'unreadable') {
    return String(failure.httpStatus);
  }
  return null;
}
