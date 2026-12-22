import type { ServiceKind } from '@mythori/shared/types/model-services.ts';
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
      return checkFailureText(service);
    default:
      return service.status satisfies never;
  }
}

function checkFailureText(service: ServiceCard): string {
  switch (service.statusDetail) {
    case 'unreachable':
      // A card without an address shows none, so its words name none.
      return service.baseUrl === null
        ? t('The service does not answer')
        : t('The service does not answer at this address');
    case 'key_rejected':
      return service.hasKey
        ? t('The service did not accept the key')
        : t('The service asks for a key');
    case 'billing':
      return t('The service account has run out of funds');
    // An answer with an error status, or one that is no list.
    case 'bad_response':
      return t('The service did not send its list of models');
    case 'key_unreadable':
      return t('The saved key cannot be read');
    // With a key the program did not follow: a key goes only to the address its giver named. Without
    // one it follows, and what is left is a redirect that names no address.
    case 'redirected':
      return service.hasKey
        ? t('The service sent the program to another address. The key was not sent there')
        : t('The service did not send its list of models');
    case null:
      return t('The service did not pass the check');
    default:
      return service.statusDetail satisfies never;
  }
}

/** The warning of an address outside this machine that is asked without encryption. */
export function unprotectedText(): string {
  return t('Data sent to this address is not protected');
}
