import {
  ADDRESS_PATH,
  CHARACTER_PATH,
  FACTS_PATH,
  factEditAnswer,
  factsAnswer,
  TERM_PATH,
} from '@mythori/shared/contract/facts-api.ts';
import type { FactKind } from '@mythori/shared/types/project/facts.ts';
import { request } from '../../../../../lib/tools/api/index.ts';
import type { FactsDoors } from '../types/facts.ts';

const EDIT_PATHS: Record<FactKind, string> = {
  character: CHARACTER_PATH,
  term: TERM_PATH,
  address: ADDRESS_PATH,
};

/** The doors of the real window: the backend's routes of one project's facts. */
export function windowFactsDoors(projectId: string): FactsDoors {
  const ofProject = (path: string): string =>
    path.replace(':projectId', encodeURIComponent(projectId));
  return {
    read: (signal) =>
      request({ method: 'GET', path: ofProject(FACTS_PATH), answer: factsAnswer, signal }),
    save: (kind, id, edit) =>
      request({
        method: 'PUT',
        path: ofProject(EDIT_PATHS[kind]).replace(':factId', encodeURIComponent(id)),
        body: edit,
        answer: factEditAnswer,
      }),
  };
}
