import {
  LINE_TRANSLATION_PATH,
  lineEditAnswer,
  linesAnswer,
  SCENE_LINES_PATH,
} from '@mythori/shared/contract/projects-api.ts';
import { request } from '../../../../../../lib/tools/api/index.ts';
import { followEvents } from '../../../../../../lib/tools/events/index.ts';
import type { SceneDoors } from '../types/scene.ts';

/** The doors of the real window: the backend's routes of one scene and its stream of events. */
export function windowSceneDoors(projectId: string, sceneId: string): SceneDoors {
  const ofScene = (path: string): string =>
    path
      .replace(':projectId', encodeURIComponent(projectId))
      .replace(':sceneId', encodeURIComponent(sceneId));
  return {
    lines: ({ from, to }, signal) =>
      request({
        method: 'GET',
        path: `${ofScene(SCENE_LINES_PATH)}?from=${from}&to=${to}`,
        answer: linesAnswer,
        signal,
      }),
    save: (lineId, edit) =>
      request({
        method: 'PUT',
        path: LINE_TRANSLATION_PATH.replace(':projectId', encodeURIComponent(projectId)).replace(
          ':lineId',
          encodeURIComponent(lineId),
        ),
        body: edit,
        answer: lineEditAnswer,
      }),
    follow: followEvents,
  };
}
