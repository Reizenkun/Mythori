import { randomUUIDv7 } from 'node:crypto';
import type { Database, FirstAccount } from '../../../database/index.ts';
import type { ProjectView } from '../../../projects/index.ts';
import { createProject } from '../../../projects/index.ts';
import type { NewLine, NewScene, NewVersion } from '../../types/lines.ts';

/** The languages an empty project of these tests is translated into. */
export const LANGUAGES = ['ko', 'ru'] as const;

/** A project with no line yet. */
export async function emptyProject(
  db: Database,
  { userId, workspaceId }: FirstAccount,
): Promise<{ projectId: string; versionId: string }> {
  const outcome = await createProject(db, {
    workspaceId,
    createdBy: userId,
    name: 'project',
    kind: 'developer_files',
    sourceLanguage: 'ja',
    notesLanguage: 'en',
    targetLanguages: [...LANGUAGES],
  });
  if (outcome.kind === 'refused') {
    throw new Error(`the project was refused: ${outcome.reason}`);
  }
  return { projectId: outcome.project.id, versionId: versionOf(outcome.project) };
}

function versionOf({ currentSourceVersionId }: ProjectView): string {
  if (currentSourceVersionId === null) {
    throw new Error('the project has no version of its source');
  }
  return currentSourceVersionId;
}

export function newScene(key: string): NewScene {
  return { id: randomUUIDv7(), key, file: null, title: null, givenTitle: null };
}

/** The smallest line of the scene, others' fields to change it. */
export function newLine(sceneId: string, values: Partial<NewLine> = {}): NewLine {
  return {
    id: randomUUIDv7(),
    sceneId,
    key: null,
    file: null,
    locator: 'locator',
    kind: 'narration',
    outputPlaceId: null,
    speaker: { state: 'none' },
    speakerDisplay: null,
    source: 'source',
    tokens: [],
    voice: null,
    label: null,
    commandSignature: '',
    canJoinNext: false,
    barrierAfter: null,
    canBlank: false,
    maxBytes: null,
    notTranslatedReason: null,
    ...values,
  };
}

/** A model's version of the line, others' fields to change it. */
export function newVersion(lineId: string, values: Partial<NewVersion> = {}): NewVersion {
  return {
    id: randomUUIDv7(),
    lineId,
    text: 'text',
    changedBy: 'model',
    modelId: null,
    reason: null,
    sourceRevision: 1,
    createdAt: new Date(),
    ...values,
  };
}
