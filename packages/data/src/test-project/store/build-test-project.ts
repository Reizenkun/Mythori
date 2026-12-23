import { randomUUIDv7 } from 'node:crypto';
import type { Database, FirstAccount } from '../../database/index.ts';
import type { NewLine, NewScene, NewVersion } from '../../lines/index.ts';
import { writeFirstLines, writeHistory } from '../../lines/index.ts';
import type { ProjectView } from '../../projects/index.ts';
import { createProject } from '../../projects/index.ts';
import type { TestLine, TestProject, TestShape } from '../types/test-project.ts';

const SOURCE_LANGUAGE = 'ja';
const LANGUAGE = 'ko';

/**
 * A game's project of the account's workspace with the scenes the shape asks for, their lines and
 * the translations they had, written as an import writes them.
 */
export async function buildTestProject(
  db: Database,
  account: FirstAccount,
  shape: TestShape,
): Promise<TestProject> {
  const { language = LANGUAGE, kind = 'game_extraction' } = shape;
  const { userId } = account;
  const versions: NewVersion[] = [];
  const newLines: NewLine[] = [];
  const newScenes: NewScene[] = [];
  const scenes = shape.scenes.map((sceneLines, index) => {
    const scene = { id: randomUUIDv7(), key: `scene ${index + 1}` };
    newScenes.push({ ...scene, file: null, title: null, givenTitle: null });
    const made = sceneLines.map((line, position) => lineOf(line, scene, position));
    newLines.push(...made);
    versions.push(...made.flatMap(({ id }, position) => versionsOf(id, sceneLines[position])));
    return { ...scene, lineIds: made.map((line) => line.id) };
  });
  const project = await newProject(db, account, { kind, language });
  const { id: projectId, currentSourceVersionId: versionId } = project;
  if (versionId === null) {
    throw new Error('the test project has no version of its source');
  }
  await db.transaction(async (transaction) => {
    const load = { projectId, versionId, places: [], edges: [], entrySceneId: null };
    await writeFirstLines(transaction, { ...load, scenes: newScenes, lines: newLines });
    await writeHistory(transaction, { projectId, language, humanAuthorId: userId, versions });
  });
  return { id: projectId, language, scenes };
}

async function newProject(
  db: Database,
  { userId, workspaceId }: FirstAccount,
  { kind, language }: Required<Pick<TestShape, 'kind' | 'language'>>,
): Promise<ProjectView> {
  const outcome = await createProject(db, {
    workspaceId,
    createdBy: userId,
    name: 'test project',
    kind,
    sourceLanguage: SOURCE_LANGUAGE,
    notesLanguage: 'en',
    targetLanguages: [language],
  });
  if (outcome.kind === 'refused') {
    throw new Error(`the test project was refused: ${outcome.reason}`);
  }
  return outcome.project;
}

function lineOf(line: TestLine, scene: { id: string; key: string }, position: number): NewLine {
  const { speaker } = line;
  const place = `${scene.key}, line ${position + 1}`;
  return {
    id: randomUUIDv7(),
    sceneId: scene.id,
    key: place,
    file: null,
    locator: place,
    kind: line.kind ?? (speaker === undefined ? 'narration' : 'dialogue'),
    outputPlaceId: null,
    speaker: speaker === undefined ? { state: 'none' } : { state: 'named', designation: speaker },
    speakerDisplay: line.speakerDisplay ?? null,
    source: line.source ?? `line ${position + 1}`,
    tokens: [],
    voice: null,
    label: null,
    commandSignature: '',
    canJoinNext: false,
    barrierAfter: null,
    canBlank: false,
    maxBytes: null,
    notTranslatedReason: line.notTranslatedReason ?? null,
  };
}

function versionsOf(lineId: string, line: TestLine | undefined): NewVersion[] {
  const versions = line?.versions ?? [];
  return versions.map(({ text, changedBy = 'model' }) => ({
    id: randomUUIDv7(),
    lineId,
    text,
    changedBy,
    modelId: changedBy === 'model' ? 'test-model' : null,
    reason: null,
    sourceRevision: 1,
    createdAt: new Date(),
  }));
}
