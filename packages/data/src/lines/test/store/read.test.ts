import { randomUUIDv7 } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { lines, scenes } from '../../../database/index.ts';
import type { TestDatabase } from '../../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../../test-database/index.ts';
import type { TestLine, TestProject } from '../../../test-project/index.ts';
import { buildTestProject } from '../../../test-project/index.ts';
import { writeFirstLines } from '../../store/load.ts';
import { listScenes, readScene, readSceneLines, readSceneOrder } from '../../store/read.ts';
import type { LineRow } from '../../types/lines.ts';
import { emptyProject, newScene } from './new-rows.ts';

const LONG_SCENE_LINES = 1200;
const WINDOW = 500;

let database: TestDatabase;
let db: Database;

beforeAll(async () => {
  database = await openTestDatabase();
  db = database.db;
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

function built(...scenes: TestLine[][]): Promise<TestProject> {
  return buildTestProject(db, database, { scenes });
}

/** The lines of the project's scene of the number from `from` up to `to`. */
function windowOf(
  { id: projectId, language, scenes }: TestProject,
  scene: number,
  { from = 0, to = WINDOW }: { from?: number; to?: number } = {},
): Promise<LineRow[]> {
  const sceneId = scenes[scene]?.id ?? '';
  return readSceneLines(db, { projectId, sceneId, language, from, to });
}

/** Takes the line out of the project, as a new version of its source would. */
async function remove(lineId: string | undefined): Promise<void> {
  await db
    .update(lines)
    .set({ removedInVersionId: lines.appearedInVersionId })
    .where(eq(lines.id, lineId ?? ''));
}

/** A line of each state a translation can have, the untranslated one last. */
const LINES_OF_EACH_STATE: TestLine[] = [
  { versions: [{ text: 'by a model' }] },
  { versions: [{ text: 'by a model' }, { text: 'by a human', changedBy: 'human' }] },
  { versions: [{ text: 'on his word', changedBy: 'on_human_word' }] },
  { versions: [{ text: 'by a model' }, { text: null, changedBy: 'human' }] },
  {},
];

describe('readSceneLines', () => {
  test('a long scene read in windows gives every line once and in order', async () => {
    const long = Array.from({ length: LONG_SCENE_LINES }, () => ({}));
    const project = await built([{}], long);
    const read: LineRow[] = [];
    for (let from = 0; from < LONG_SCENE_LINES; from += WINDOW) {
      read.push(...(await windowOf(project, 1, { from, to: from + WINDOW })));
    }
    expect(read.map((line) => line.id)).toEqual(project.scenes[1]?.lineIds);
    expect(read.map((line) => line.position)).toEqual(long.map((_, position) => position));
    const past = { from: LONG_SCENE_LINES, to: LONG_SCENE_LINES + WINDOW };
    expect(await windowOf(project, 1, past)).toEqual([]);
  });

  test('gives a line with its speaker, its original and why it is closed', async () => {
    const project = await built([
      { kind: 'choice', source: '物語 𠮷' },
      { speaker: 'A' },
      { speaker: 'A', speakerDisplay: 'shown name', notTranslatedReason: 'key' },
    ]);
    const common = { sourceRevision: 1, translation: null };
    const open = { speakerDisplay: null, notTranslatedReason: null };
    expect(await windowOf(project, 0)).toEqual(
      [
        {
          ...open,
          position: 0,
          kind: 'choice',
          speakerState: 'none',
          speaker: null,
          source: '物語 𠮷',
        },
        {
          ...open,
          position: 1,
          kind: 'dialogue',
          speakerState: 'named',
          speaker: 'A',
          source: 'line 2',
        },
        {
          position: 2,
          kind: 'dialogue',
          speakerState: 'named',
          speaker: 'A',
          speakerDisplay: 'shown name',
          source: 'line 3',
          notTranslatedReason: 'key',
        },
      ].map((line, index) => ({ ...common, ...line, id: project.scenes[0]?.lineIds[index] })),
    );
  });

  test('gives the translation of each line in the language asked, a cleared one too', async () => {
    const project = await built(LINES_OF_EACH_STATE);
    const read = await windowOf(project, 0);
    expect(read.map((line) => line.translation)).toEqual([
      { text: 'by a model', seq: 1, lastChangedBy: 'model' },
      { text: 'by a human', seq: 2, lastChangedBy: 'human' },
      { text: 'on his word', seq: 1, lastChangedBy: 'on_human_word' },
      { text: null, seq: 2, lastChangedBy: 'human' },
      null,
    ]);
    const inAnother = await windowOf({ ...project, language: 'ru' }, 0);
    expect(inAnother.map((line) => line.translation)).toEqual([null, null, null, null, null]);
  });

  test("leaves out a removed line, and reads nothing of another project's scene", async () => {
    const project = await built([{}, {}, {}]);
    const [first, removed, last] = project.scenes[0]?.lineIds ?? [];
    await remove(removed);
    const read = await windowOf(project, 0);
    expect(read.map((line) => line.id)).toEqual([first, last]);
    const other = await built([{}]);
    expect(await windowOf({ ...other, scenes: project.scenes }, 0)).toEqual([]);
  });
});

describe('listScenes', () => {
  test('counts the lines of each scene: all, translated, and changed last by no model', async () => {
    const project = await built([{ versions: [{ text: 'by a model' }] }], LINES_OF_EACH_STATE, []);
    // Its lines have the same language and are counted in none of the scenes above.
    await built(LINES_OF_EACH_STATE);
    const rows = project.scenes.map(({ id, key }) => ({ id, key, title: null }));
    expect(await listScenes(db, project.id, project.language)).toEqual([
      { ...rows[0], lines: 1, translated: 1, notByModel: 0 },
      { ...rows[1], lines: 5, translated: 3, notByModel: 3 },
      { ...rows[2], lines: 0, translated: 0, notByModel: 0 },
    ]);
    expect(await listScenes(db, project.id, 'ru')).toMatchObject([
      { lines: 1, translated: 0, notByModel: 0 },
      { lines: 5, translated: 0, notByModel: 0 },
      { lines: 0, translated: 0, notByModel: 0 },
    ]);
  });

  test('counts no removed line', async () => {
    const translated = { versions: [{ text: 'by a human', changedBy: 'human' }] } as const;
    const project = await built([translated, translated]);
    await remove(project.scenes[0]?.lineIds[1]);
    expect(await listScenes(db, project.id, project.language)).toMatchObject([
      { lines: 1, translated: 1, notByModel: 1 },
    ]);
  });
});

test("readSceneOrder gives each of the project's scenes its place in the order of the list", async () => {
  const [project] = [await built([], [], []), await built([])];
  // The last goes first, and the two others stand at one position: there their ids decide.
  const ids = project.scenes.map(({ id }) => id);
  const [last, others] = [ids.slice(2), ids.slice(0, 2).sort()];
  await db.update(scenes).set({ position: 5 }).where(inArray(scenes.id, others));
  const order = await readSceneOrder(db, project.id);
  expect([...order]).toEqual([...last, ...others].map((id, place) => [id, place]));
  const listed = await listScenes(db, project.id, project.language);
  expect(listed.map(({ id }) => id)).toEqual([...order.keys()]);
});

describe('the title of a scene', () => {
  test("is the name given in the project, else the game's own, else none", async () => {
    const project = await emptyProject(db, database);
    const scenes = [
      { ...newScene('a'), title: 'own', givenTitle: 'given' },
      { ...newScene('b'), title: 'own' },
      newScene('c'),
    ];
    const load = { ...project, places: [], scenes, edges: [], entrySceneId: null, lines: [] };
    await db.transaction((transaction) => writeFirstLines(transaction, load));
    const { projectId } = project;
    const titles = ['given', 'own', null];
    const listed = await listScenes(db, projectId, 'ko');
    expect(listed.map((scene) => scene.title)).toEqual(titles);
    const heads = await Promise.all(scenes.map(({ id }) => readScene(db, projectId, id)));
    expect(heads.map((head) => head?.title)).toEqual(titles);
  });
});

describe('readScene', () => {
  test('gives the scene with the number of its lines, without the removed ones', async () => {
    const project = await built([{}], [{}, {}, {}]);
    const [, second] = project.scenes;
    await remove(second?.lineIds[2]);
    expect(await readScene(db, project.id, second?.id ?? '')).toEqual({
      id: second?.id,
      key: second?.key,
      title: null,
      lines: 2,
    });
  });

  test("gives neither another project's scene nor one that is not there", async () => {
    const [project, other] = [await built([{}]), await built([{}])];
    expect(await readScene(db, project.id, other.scenes[0]?.id ?? '')).toBeNull();
    expect(await readScene(db, project.id, randomUUIDv7())).toBeNull();
  });
});
