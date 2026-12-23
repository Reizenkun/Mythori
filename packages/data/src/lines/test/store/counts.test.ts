import { randomUUIDv7 } from 'node:crypto';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import type { TestDatabase } from '../../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../../test-database/index.ts';
import { countProject } from '../../store/counts.ts';
import { writeHistory } from '../../store/history.ts';
import { writeFirstLines } from '../../store/load.ts';
import { emptyProject, LANGUAGES, newLine, newScene, newVersion } from './new-rows.ts';

let database: TestDatabase | undefined;
let db: Database;
let userId: string;
let workspaceId: string;

beforeAll(async () => {
  database = await openTestDatabase();
  ({ db, userId, workspaceId } = database);
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

const NOTHING = { translations: 0, versions: 0, human: 0, onHumanWord: 0 };

test("counts what was loaded, in the transaction that loads it too, and none of another project's rows", async () => {
  const project = await emptyProject(db, { userId, workspaceId });
  const { projectId } = project;
  const scenes = [newScene('a'), newScene('b'), newScene('empty')];
  const [a = '', b = ''] = scenes.map((scene) => scene.id);
  const named = { speaker: { state: 'named', designation: 'speaker' } } as const;
  const lines = [newLine(a, named), newLine(a), newLine(a), newLine(b, named), newLine(b)];
  const closed = newLine(b, { notTranslatedReason: 'key' });
  const [model = '', human = '', onWord = '', cleared = ''] = lines.map((line) => line.id);
  const places = [
    { id: randomUUIDv7(), name: 'message', origin: 'adapter', window: null },
    { id: randomUUIDv7(), name: 'choice', origin: 'line_kind', window: null },
  ] as const;
  const step = { kind: 'jump', origin: 'human', confidence: null, answer: 'confirmed' } as const;
  const edge = { id: randomUUIDv7(), fromSceneId: a, toSceneId: b, viaLineId: null };
  const edges = [{ ...edge, ...step, condition: null }];
  const versions = [
    newVersion(model),
    newVersion(human),
    newVersion(human, { changedBy: 'human' }),
    newVersion(onWord, { changedBy: 'on_human_word' }),
    newVersion(cleared),
    newVersion(cleared, { changedBy: 'human', text: null }),
  ];
  const [language, otherLanguage] = LANGUAGES;
  const history = { projectId, language, humanAuthorId: userId, versions };

  const counted = await db.transaction(async (transaction) => {
    const load = { ...project, places, scenes, edges, entrySceneId: a };
    await writeFirstLines(transaction, { ...load, lines: [...lines, closed] });
    await writeHistory(transaction, history);
    return await countProject(transaction, projectId);
  });

  expect(counted).toEqual({
    lines: 6,
    closedLines: 1,
    scenes: 3,
    edges: 1,
    speakers: 1,
    places: 2,
    byLanguage: {
      [language]: { translations: 3, versions: 6, human: 2, onHumanWord: 1 },
      [otherLanguage]: NOTHING,
    },
  });
  expect(await countProject(db, projectId)).toEqual(counted);
  const other = await emptyProject(db, { userId, workspaceId });
  expect(await countProject(db, other.projectId)).toEqual({
    lines: 0,
    closedLines: 0,
    scenes: 0,
    edges: 0,
    speakers: 0,
    places: 0,
    byLanguage: { [language]: NOTHING, [otherLanguage]: NOTHING },
  });
});
