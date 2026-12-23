import {
  checkAnswer,
  DECISION_ROWS_PATH,
  FACTS_CHECK_PATH,
  rowsAnswer,
} from '@mythori/shared/contract/decisions-api.ts';
import { request } from '../../../../../lib/tools/api/index.ts';
import { readDecisions } from '../../../../../lib/tools/decisions/index.ts';
import { saveFact } from '../../../../../lib/tools/fact-edits/index.ts';
import { saveNarrator } from '../../../../../lib/tools/narrator/index.ts';
import type { DecisionsDoors } from '../types/decisions.ts';

/** The doors of the real window: the backend's routes of one project's decisions. */
export function windowDecisionsDoors(projectId: string): DecisionsDoors {
  const ofProject = (path: string): string =>
    path.replace(':projectId', encodeURIComponent(projectId));
  return {
    read: (signal) => readDecisions(projectId, signal),
    readRows: ({ question, language, from, to }, signal) => {
      const query = new URLSearchParams({ question, language, from: `${from}`, to: `${to}` });
      const path = `${ofProject(DECISION_ROWS_PATH)}?${query}`;
      return request({ method: 'GET', path, answer: rowsAnswer, signal });
    },
    check: () =>
      request({ method: 'POST', path: ofProject(FACTS_CHECK_PATH), answer: checkAnswer }),
    saveFact: (kind, id, edit) => saveFact(projectId, { kind, id }, edit),
    saveNarrator: (sceneId, set) => saveNarrator({ projectId, sceneId }, set),
  };
}
