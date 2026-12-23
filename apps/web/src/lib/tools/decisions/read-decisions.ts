import { DECISIONS_PATH, decisionsAnswer } from '@mythori/shared/contract/decisions-api.ts';
import type { DecisionsAnswer } from '@mythori/shared/types/project/decisions-api.ts';
import type { ApiAnswer } from '../../types/api.ts';
import { request } from '../api/index.ts';

/** The open decisions about a project's facts, counted by their questions, and the last check. */
export function readDecisions(
  projectId: string,
  signal: AbortSignal,
): Promise<ApiAnswer<DecisionsAnswer>> {
  const path = DECISIONS_PATH.replace(':projectId', encodeURIComponent(projectId));
  return request({ method: 'GET', path, answer: decisionsAnswer, signal });
}
