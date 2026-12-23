import { t } from 'yapyak';

/** Why a job failed, by the class of its failure; a class not known here, or none, gets the general text. */
export function jobFailureText(errorClass: string | null): string {
  switch (errorClass) {
    case 'refusal':
      return t('The model refused to work with this text');
    case 'truncated':
      return t('The text or the answer was too long');
    case 'invalid_json':
    case 'schema_violation':
    case 'validation':
      return t('The model gave an answer that could not be read');
    case 'rate_limit':
      return t('The service asked to slow down');
    case 'transient':
      return t('The request to the service failed');
    case 'fatal_config':
      return t('The service did not accept the request');
    case 'timeout':
      return t('The service did not answer in time');
    case 'internal':
      return t('An error inside the program');
    case 'worker_died':
      return t('The job was interrupted several times');
    default:
      return t('Unknown reason');
  }
}
