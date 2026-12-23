import { NARRATOR_PATH, narratorAnswer } from '@mythori/shared/contract/facts-api.ts';
import {
  LINE_TRANSLATION_PATH,
  lineEditAnswer,
  linesAnswer,
  SCENE_LINES_PATH,
  SCENE_TRANSLATION_CANCEL_PATH,
  SCENE_TRANSLATION_PATH,
  sceneTranslationAnswer,
  translateAnswer,
} from '@mythori/shared/contract/projects-api.ts';
import { RUN_PATH, runSnapshot, runStateAnswer } from '@mythori/shared/contract/run-api.ts';
import { request } from '../../../../../../lib/tools/api/index.ts';
import { followEvents } from '../../../../../../lib/tools/events/index.ts';
import { saveNarrator } from '../../../../../../lib/tools/narrator/index.ts';
import type { NarratorDoors } from '../types/narrator.ts';
import type { SceneDoors } from '../types/scene.ts';

function pathOf(path: string, projectId: string, sceneId: string): string {
  return path
    .replace(':projectId', encodeURIComponent(projectId))
    .replace(':sceneId', encodeURIComponent(sceneId));
}

/** The doors of the real window: the backend's route of who narrates one scene. */
export function windowNarratorDoors(projectId: string, sceneId: string): NarratorDoors {
  const path = pathOf(NARRATOR_PATH, projectId, sceneId);
  return {
    read: (signal) => request({ method: 'GET', path, answer: narratorAnswer, signal }),
    save: (set) => saveNarrator({ projectId, sceneId }, set),
  };
}

/** The doors of the real window: the backend's routes of one scene and its stream of events. */
export function windowSceneDoors(projectId: string, sceneId: string): SceneDoors {
  const ofScene = (path: string): string => pathOf(path, projectId, sceneId);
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
    translation: (signal) =>
      request({
        method: 'GET',
        path: ofScene(SCENE_TRANSLATION_PATH),
        answer: sceneTranslationAnswer,
        signal,
      }),
    run: (signal) => request({ method: 'GET', path: RUN_PATH, answer: runSnapshot, signal }),
    translate: (language) =>
      request({
        method: 'POST',
        path: ofScene(SCENE_TRANSLATION_PATH),
        body: { language },
        answer: translateAnswer,
      }),
    startRun: () => request({ method: 'POST', path: `${RUN_PATH}/start`, answer: runStateAnswer }),
    cancel: () =>
      request({
        method: 'POST',
        path: ofScene(SCENE_TRANSLATION_CANCEL_PATH),
        answer: sceneTranslationAnswer,
      }),
    follow: followEvents,
  };
}
