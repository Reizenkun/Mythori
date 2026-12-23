import { changesAnswer, FACT_CHANGES_PATH } from '@mythori/shared/contract/facts-api.ts';
import type { ChangesAnswer } from '@mythori/shared/types/project/facts-api.ts';
import { request } from '../../../../../lib/tools/api/index.ts';
import type { ApiAnswer } from '../../../../../lib/types/api.ts';

/**
 * The corrections of the project's facts that touch a line, the newest first, their lines counted
 * in the first language the project is translated into.
 */
export function readCorrections(
  projectId: string,
  signal: AbortSignal,
): Promise<ApiAnswer<ChangesAnswer>> {
  const path = FACT_CHANGES_PATH.replace(':projectId', encodeURIComponent(projectId));
  return request({ method: 'GET', path, answer: changesAnswer, signal });
}
