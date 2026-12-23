import { FACTS_PATH, factsAnswer } from '@mythori/shared/contract/facts-api.ts';
import type { FactsAnswer } from '@mythori/shared/types/project/facts-api.ts';
import { request } from '../../../../../lib/tools/api/index.ts';
import type { ApiAnswer } from '../../../../../lib/types/api.ts';

/** The facts of the project, in the first language it is translated into; the answer names it. */
export function readFacts(projectId: string, signal: AbortSignal): Promise<ApiAnswer<FactsAnswer>> {
  const path = FACTS_PATH.replace(':projectId', encodeURIComponent(projectId));
  return request({ method: 'GET', path, answer: factsAnswer, signal });
}
