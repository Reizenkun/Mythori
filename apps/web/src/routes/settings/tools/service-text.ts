import type { ServiceKind } from '@mythori/shared/types/model-services.ts';
import { t } from 'yapyak';
import type { CardAction, CardNote, DraftFault, ServiceCard } from '../types/services.ts';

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

/** What is being done with the service. */
export function busyText(action: CardAction): string {
  switch (action) {
    case 'check':
      return t('Checking the service');
    case 'key':
      return t('Saving the key');
    case 'remove':
      return t('Deleting the service');
    default:
      return action satisfies never;
  }
}

/** The first line of a note; a trouble has its reason beside it. */
export function noteTitle(note: CardNote): string {
  if (note.kind === 'changed') {
    return t('The service changed during the check. Check it again');
  }
  if (note.kind === 'in_use') {
    return t('Models of this service are chosen for the work. Change those choices first');
  }
  switch (note.action) {
    case 'check':
      // Without an answer nobody knows whether the check was made; a refusal says it was not.
      return note.trouble.status === 'failed'
        ? t('The check gave no result. Check again')
        : t('The service could not be checked');
    case 'key':
      // Without an answer nobody knows whether the key was saved. A second save does no harm.
      return note.trouble.status === 'failed'
        ? t('The key may not be saved. Save it again')
        : t('The key was not saved');
    case 'remove':
      // Without an answer the service may be deleted all the same. Then the list no longer has it.
      return note.trouble.status === 'failed'
        ? t('The service may not be deleted. See the list')
        : t('The service was not deleted');
    default:
      return note.action satisfies never;
  }
}

/** What is wrong with what was typed for a new service. */
export function faultText(fault: DraftFault): string {
  switch (fault) {
    case 'name':
      return t('Enter a name for the service');
    case 'address':
      return t('Enter the address, starting with http:// or https://');
    case 'key_missing':
      return t('Enter the key');
    case 'key_form':
      return t('A key has no spaces, only English letters, digits and symbols');
    case 'other':
      return t('Something typed here cannot be saved');
    default:
      return fault satisfies never;
  }
}

/** The first line of an add that did not end well; the trouble has its reason beside it. */
export function addTitle(isInDoubt: boolean): string {
  return isInDoubt
    ? t('The service may have been added. See the list')
    : t('The service was not added');
}

/** The warning of an address outside this machine that is asked without encryption. */
export function unprotectedText(): string {
  return t('Data sent to this address is not protected');
}
