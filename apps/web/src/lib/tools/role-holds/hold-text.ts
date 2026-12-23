import type { RoleHoldView } from '@mythori/shared/types/runs.ts';
import { format, t } from 'yapyak';
import { joinedDetail } from '../failure-text/index.ts';

const WHEN = { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' } as const;

/** Why a model waits. The other classes of a failed job are no reason of a hold: not known here. */
export function holdReasonText(reason: string): string {
  switch (reason) {
    case 'no_model':
      return t('Not chosen');
    case 'key_unreadable':
      return t('The saved key cannot be read');
    case 'fatal_config':
      return t('The service did not accept the request');
    case 'rate_limit':
      return t('The service asked to slow down');
    case 'transient':
      return t('The request to the service failed');
    case 'timeout':
      return t('The service did not answer in time');
    default:
      return t('Unknown reason');
  }
}

/** Since when a model waits; null when no date can hold the time: the formatter would throw. */
export function sinceText({ since }: RoleHoldView): string | null {
  if (Number.isNaN(new Date(since).getTime())) {
    return null;
  }
  return t('Waiting since {time}', { time: format.dateTime(since, WHEN) });
}

/** The reason of a hold and its words as the backend stored them; null when it has neither. */
export function holdDetail({ reason, detail }: RoleHoldView): string | null {
  return joinedDetail(reason, detail);
}

/**
 * Whether the details of a hold are codes of the program alone, in English: a reason with no stored
 * words, or a key that cannot be read, for which the backend today writes a code of its own.
 */
export function isCodedHold({ reason, detail }: RoleHoldView): boolean {
  return reason === 'key_unreadable' || detail === null || detail.trim() === '';
}
