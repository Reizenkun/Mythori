import { factEditAnswer, NARRATOR_PATH } from '@mythori/shared/contract/facts-api.ts';
import type { FactEditAnswer } from '@mythori/shared/types/project/facts-api.ts';
import type { ApiAnswer } from '../../types/api.ts';
import type { FactEdit } from '../../types/fact-edits.ts';
import { request } from '../api/index.ts';

/**
 * Sends a human's word about who narrates a scene; the same for every language. It takes no
 * signal: what the user saves is sent to its end also when the page is left.
 */
export function saveNarrator(
  { projectId, sceneId }: { projectId: string; sceneId: string },
  set: FactEdit['set'],
): Promise<ApiAnswer<FactEditAnswer>> {
  const path = NARRATOR_PATH.replace(':projectId', encodeURIComponent(projectId)).replace(
    ':sceneId',
    encodeURIComponent(sceneId),
  );
  return request({ method: 'PUT', path, body: { set }, answer: factEditAnswer });
}
