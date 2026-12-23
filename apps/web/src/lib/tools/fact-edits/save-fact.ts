import {
  ADDRESS_PATH,
  CHARACTER_PATH,
  factEditAnswer,
  TERM_PATH,
} from '@mythori/shared/contract/facts-api.ts';
import type { FactEditAnswer } from '@mythori/shared/types/project/facts-api.ts';
import type { ApiAnswer } from '../../types/api.ts';
import type { FactEdit, ListedKind } from '../../types/fact-edits.ts';
import { request } from '../api/index.ts';

const EDIT_PATHS: Record<ListedKind, string> = {
  character: CHARACTER_PATH,
  term: TERM_PATH,
  address: ADDRESS_PATH,
};

/**
 * Sends a human's edit of one fact. It takes no signal: an edit the user saves is sent to its end
 * also when the page is left.
 */
export function saveFact(
  projectId: string,
  fact: { kind: ListedKind; id: string },
  edit: FactEdit,
): Promise<ApiAnswer<FactEditAnswer>> {
  const path = EDIT_PATHS[fact.kind]
    .replace(':projectId', encodeURIComponent(projectId))
    .replace(':factId', encodeURIComponent(fact.id));
  return request({ method: 'PUT', path, body: edit, answer: factEditAnswer });
}
