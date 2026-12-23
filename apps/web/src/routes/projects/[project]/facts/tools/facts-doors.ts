import { FACTS_PATH, factsAnswer } from '@mythori/shared/contract/facts-api.ts';
import { request } from '../../../../../lib/tools/api/index.ts';
import { saveFact } from '../../../../../lib/tools/fact-edits/index.ts';
import type { FactsDoors } from '../types/facts.ts';

/** The doors of the real window: the backend's routes of one project's facts. */
export function windowFactsDoors(projectId: string): FactsDoors {
  const path = FACTS_PATH.replace(':projectId', encodeURIComponent(projectId));
  return {
    read: (signal) => request({ method: 'GET', path, answer: factsAnswer, signal }),
    save: (kind, id, edit) => saveFact(projectId, { kind, id }, edit),
  };
}
