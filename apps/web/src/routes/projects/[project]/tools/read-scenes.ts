import { SCENES_PATH, scenesAnswer } from '@mythori/shared/contract/projects-api.ts';
import type { ScenesAnswer } from '@mythori/shared/types/project/projects-api.ts';
import { request } from '../../../../lib/tools/api/index.ts';
import type { ApiAnswer } from '../../../../lib/types/api.ts';

/**
 * The project with its scenes in the backend's order, their lines counted in the first language the
 * project is translated into.
 */
export function readScenes(
  projectId: string,
  signal: AbortSignal,
): Promise<ApiAnswer<ScenesAnswer>> {
  const path = SCENES_PATH.replace(':projectId', encodeURIComponent(projectId));
  return request({ method: 'GET', path, answer: scenesAnswer, signal });
}
