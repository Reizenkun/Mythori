import { t } from 'yapyak';
import type { ApiFailure } from '../../types/api.ts';
import { ANSWER_DEADLINE_MS } from '../api/request.ts';
import { backendFailureText } from './backend-failure.ts';

type InvalidPart = Extract<ApiFailure, { kind: 'invalid_call' }>['part'];

/** "The data service did not answer in N seconds", in the user's language. */
export function noAnswerText(seconds: number): string {
  return t(
    'The data service did not answer in {seconds, plural, one {# second} other {# seconds}}',
    { seconds },
  );
}

/**
 * What to tell the user when a request to the backend failed; null for a request the page itself
 * stopped. For no_backend it is the sentence of the shell's code, and a caller that shows it also
 * shows `failure.failure.detail`.
 */
export function apiFailureText(failure: ApiFailure): string | null {
  switch (failure.kind) {
    case 'timeout':
      return noAnswerText(ANSWER_DEADLINE_MS / 1000);
    case 'unreachable':
      return t('No connection to the data service');
    case 'no_backend':
      return backendFailureText(failure.failure.code);
    case 'unreadable':
      return unreadableText();
    case 'invalid_call':
      return invalidCallText(failure.part);
    case 'aborted':
      return null;
    default:
      return failure satisfies never;
  }
}

function invalidCallText(part: InvalidPart): string {
  switch (part) {
    // The call's own schema could not read the answer: to the user it is an unreadable one.
    case 'answer':
      return unreadableText();
    case 'path':
    case 'body':
      return t('Something went wrong inside the program');
    default:
      return part satisfies never;
  }
}

function unreadableText(): string {
  return t('The data service gave an unreadable answer');
}
