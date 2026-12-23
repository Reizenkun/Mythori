import {
  changeAnswer,
  changeLinesAnswer,
  FACT_CHANGE_LINES_PATH,
  FACT_CHANGE_PATH,
} from '@mythori/shared/contract/facts-api.ts';
import type { ChangeAnswer, ChangeLinesAnswer } from '@mythori/shared/types/project/facts-api.ts';
import { request } from '../../../../../../../lib/tools/api/index.ts';
import type { ApiAnswer } from '../../../../../../../lib/types/api.ts';
import type { ChangePlace } from '../types/change.ts';
import { LINES_SHOWN } from './lines-window.ts';

function ofChange(path: string, { projectId, version }: ChangePlace): string {
  return path
    .replace(':projectId', encodeURIComponent(projectId))
    .replace(':version', encodeURIComponent(version));
}

/** The correction, its lines counted in the first language the project is translated into. */
export function readChange(
  change: ChangePlace,
  signal: AbortSignal,
): Promise<ApiAnswer<ChangeAnswer>> {
  const path = ofChange(FACT_CHANGE_PATH, change);
  return request({ method: 'GET', path, answer: changeAnswer, signal });
}

/** The lines of one window, the first being at `from`, with their translations into that language. */
export function readChangeLines(
  change: ChangePlace,
  from: number,
  signal: AbortSignal,
): Promise<ApiAnswer<ChangeLinesAnswer>> {
  const path = `${ofChange(FACT_CHANGE_LINES_PATH, change)}?from=${from}&to=${from + LINES_SHOWN}`;
  return request({ method: 'GET', path, answer: changeLinesAnswer, signal });
}
