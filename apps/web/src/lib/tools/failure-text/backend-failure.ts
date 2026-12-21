import { t } from 'yapyak';

/** What to tell the user for a code of the shell; an unknown code gets the general text. */
export function backendFailureText(code: string): string {
  switch (code) {
    case 'journal':
      return t('The program could not open its log file');
    case 'program':
      return t('The program could not find the files of the data service');
    case 'start':
      return t('The data service could not be started');
    case 'job':
      return t("The program could not take control of the data service's processes");
    case 'exited':
      return t('The data service stopped before it was ready');
    case 'silent':
      return t('The data service did not become ready in time');
    case 'port_line':
      return t('The data service gave an unreadable answer');
    case 'master_key':
      return t('The program could not read its encryption key');
    case 'ended':
      return t('The data service stopped unexpectedly');
    case 'stopped':
      return t('The data service is being stopped');
    case 'no_answer':
      return t('The program did not answer');
    case 'call_failed':
      return t('The request to the program failed');
    case 'bad_answer':
      return t('The program gave an unreadable answer');
    default:
      return t('Something went wrong with the data service');
  }
}
