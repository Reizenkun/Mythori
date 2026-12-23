import {
  changeAnswer,
  changeLinesAnswer,
  FACT_CHANGE_LINES_PATH,
  FACT_CHANGE_PATH,
} from '@mythori/shared/contract/facts-api.ts';
import type { ChangeLinesAnswer } from '@mythori/shared/types/project/facts-api.ts';
import { request } from '../../../../../../../lib/tools/api/index.ts';
import { namesCards } from '../../../../../../../lib/tools/fact-text/index.ts';
import { readFacts } from '../../../../../../../lib/tools/facts/index.ts';
import type { ApiAnswer } from '../../../../../../../lib/types/api.ts';
import type { ChangePlace, NamedChange } from '../types/change.ts';
import { LINES_SHOWN } from './lines-window.ts';

function ofChange(path: string, { projectId, version }: ChangePlace): string {
  return path
    .replace(':projectId', encodeURIComponent(projectId))
    .replace(':version', encodeURIComponent(version));
}

/**
 * The correction, its lines counted in the first language the project is translated into. The
 * facts are read too when it tells of characters: it holds the ids of their cards alone.
 */
export async function readChange(
  place: ChangePlace,
  signal: AbortSignal,
): Promise<ApiAnswer<NamedChange>> {
  const path = ofChange(FACT_CHANGE_PATH, place);
  const answer = await request({ method: 'GET', path, answer: changeAnswer, signal });
  if (answer.status !== 'ok') {
    return answer;
  }
  if (!namesCards(answer.value.change.rows)) {
    return { status: 'ok', value: { ...answer.value, names: new Map() } };
  }
  const facts = await readFacts(place.projectId, signal);
  if (facts.status !== 'ok') {
    return facts;
  }
  const names = new Map(facts.value.characters.map(({ id, sourceName }) => [id, sourceName]));
  return { status: 'ok', value: { ...answer.value, names } };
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
