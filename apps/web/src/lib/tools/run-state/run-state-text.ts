import type { RunState } from '@mythori/shared/types/runs.ts';
import { t } from 'yapyak';

/** Where the work stands; null when the workspace never had a run. */
export function runStateText(state: RunState | null): string {
  switch (state) {
    case null:
      return t('Work has not started');
    case 'running':
      return t('Work is running');
    case 'paused':
      return t('Work is paused');
    case 'stopping':
      return t('Work is stopping');
    case 'ended':
      return t('Work has ended');
    default:
      return state satisfies never;
  }
}
