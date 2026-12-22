import type { ServiceCheckFailure, ServiceKind } from '@mythori/shared/types/model-services.ts';
import { t } from 'yapyak';
import type { ServiceCard } from '../types/services.ts';

/** The name of a kind of service: a product's own name is the same in every language. */
export function kindName(kind: ServiceKind): string {
  switch (kind) {
    case 'anthropic':
      return 'Anthropic';
    case 'openai':
      return 'OpenAI';
    case 'google':
      return 'Google';
    case 'openrouter':
      return 'OpenRouter';
    case 'openai-compatible':
      return t('Other service');
    default:
      return kind satisfies never;
  }
}

/** What the last check of the service found. */
export function statusText(service: ServiceCard): string {
  switch (service.status) {
    case 'unchecked':
      return t('Not checked yet');
    case 'ok':
      return t('The service works');
    case 'error':
      return checkFailureText(service.statusDetail);
    default:
      return service.status satisfies never;
  }
}

function checkFailureText(detail: ServiceCheckFailure | null): string {
  switch (detail) {
    case 'unreachable':
      return t('The service does not answer at this address');
    case 'key_rejected':
      return t('The service did not accept the key');
    case 'billing':
      return t('The service account has run out of funds');
    case 'bad_response':
      return t('The service gave an answer the program cannot read');
    case 'key_unreadable':
      return t('The saved key cannot be read');
    case null:
      return t('The service did not pass the check');
    default:
      return detail satisfies never;
  }
}

/** The warning of an address outside this machine that is asked without encryption. */
export function unprotectedText(): string {
  return t('Data sent to this address is not protected');
}
