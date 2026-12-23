import { TRANSLATE_SCENE_KIND } from '@mythori/shared/contract/projects-api.ts';
import type { ServerEvent } from '../../../../../../../lib/types/events.ts';
import { PROJECT_ID } from './scene-lines.ts';

const CREATED_AT = 1_796_185_571_949;

export const PING = `event: ping\ndata: ${CREATED_AT}\n\n`;

/** The event that tells of new translations in this scene. */
export function linesChanged(sceneId: string): ServerEvent {
  return {
    id: null,
    channel: 'lines',
    type: 'lines.changed',
    payload: { projectId: PROJECT_ID, sceneId, language: 'pt-BR' },
    createdAt: CREATED_AT,
  };
}

/** The event that tells that a job with this scope began. */
export function jobStarted(scope: string, kind: string = TRANSLATE_SCENE_KIND): ServerEvent {
  return {
    id: null,
    channel: 'work',
    type: 'job.started',
    payload: { id: 7, kind, scope },
    createdAt: CREATED_AT,
  };
}

/** The event as the stream writes it. */
export function frameOf(event: ServerEvent): string {
  const idLine = event.id === null ? '' : `id: ${event.id}\n`;
  return `${idLine}event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}
