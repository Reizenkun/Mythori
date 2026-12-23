import { saveFact } from '../../../../../lib/tools/fact-edits/index.ts';
import { readFacts } from '../../../../../lib/tools/facts/index.ts';
import type { FactsDoors } from '../types/facts.ts';

/** The doors of the real window: the backend's routes of one project's facts. */
export function windowFactsDoors(projectId: string): FactsDoors {
  return {
    read: (signal) => readFacts(projectId, signal),
    save: (kind, id, edit) => saveFact(projectId, { kind, id }, edit),
  };
}
