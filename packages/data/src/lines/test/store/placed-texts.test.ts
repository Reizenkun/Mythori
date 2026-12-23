import { randomUUIDv7 } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { lines as linesTable } from '../../../database/index.ts';
import type { TestDatabase } from '../../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../../test-database/index.ts';
import { writeHistory } from '../../store/history.ts';
import { writeFirstLines } from '../../store/load.ts';
import { readPlacedTranslations } from '../../store/placed-texts.ts';
import type {
  NewLine,
  NewPlace,
  NewScene,
  NewVersion,
  PlacedTranslation,
} from '../../types/lines.ts';
import { emptyProject, LANGUAGES, newLine, newScene, newVersion } from './new-rows.ts';

let database: TestDatabase | undefined;
let db: Database;

beforeAll(async () => {
  database = await openTestDatabase();
  db = database.db;
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

const [KOREAN, RUSSIAN] = LANGUAGES;

/** What a project of one scene is made of. */
interface Rows {
  scene: NewScene;
  places?: readonly NewPlace[];
  lines: readonly NewLine[];
  /** What the lines were translated into, by the language. */
  versions: Partial<Record<(typeof LANGUAGES)[number], NewVersion[]>>;
}

async function projectWith({ scene, places = [], lines, versions }: Rows): Promise<string> {
  if (database === undefined) {
    throw new Error('the database is not open');
  }
  const { userId } = database;
  const project = await emptyProject(db, database);
  const { projectId } = project;
  const rows = { places, scenes: [scene], edges: [], lines };
  await db.transaction(async (transaction) => {
    await writeFirstLines(transaction, { ...project, ...rows, entrySceneId: null });
    for (const language of LANGUAGES) {
      const history = { projectId, language, humanAuthorId: userId };
      await writeHistory(transaction, { ...history, versions: versions[language] ?? [] });
    }
  });
  return projectId;
}

/** By their texts: the reading gives them in no order. */
function inOrder(texts: readonly PlacedTranslation[]): PlacedTranslation[] {
  return [...texts].sort((one, other) => (one.placed.text < other.placed.text ? -1 : 1));
}

test('gives the newest translation in each language, with the tokens of the line and its place', async () => {
  const scene = newScene('scene');
  const talkPlace: NewPlace = {
    id: randomUUIDv7(),
    name: 'talk',
    origin: 'adapter',
    window: { lineBreak: '[br]' },
  };
  const menuPlace: NewPlace = {
    id: randomUUIDv7(),
    name: 'menu',
    origin: 'line_kind',
    window: null,
  };
  const inTalk = newLine(scene.id, {
    kind: 'dialogue',
    outputPlaceId: talkPlace.id,
    tokens: ['<b>', '</b>'],
  });
  const inMenu = newLine(scene.id, {
    kind: 'choice',
    outputPlaceId: menuPlace.id,
    tokens: ['<i>'],
  });
  const projectId = await projectWith({
    scene,
    places: [talkPlace, menuPlace],
    lines: [inTalk, inMenu],
    versions: {
      [KOREAN]: [
        newVersion(inTalk.id, { text: 'before' }),
        newVersion(inTalk.id, { text: '<b>now</b>' }),
        newVersion(inMenu.id, { text: 'open' }),
      ],
      [RUSSIAN]: [newVersion(inTalk.id, { text: 'other language' })],
    },
  });
  const talk = { lineId: inTalk.id, placeId: talkPlace.id };
  const ofTalk = { kind: 'dialogue', tokens: ['<b>', '</b>', '[br]'] };
  expect(inOrder(await readPlacedTranslations(db, projectId))).toEqual([
    { ...talk, language: KOREAN, placed: { ...ofTalk, text: '<b>now</b>' } },
    {
      lineId: inMenu.id,
      placeId: menuPlace.id,
      language: KOREAN,
      placed: { kind: 'choice', tokens: ['<i>'], text: 'open' },
    },
    { ...talk, language: RUSSIAN, placed: { ...ofTalk, text: 'other language' } },
  ]);
});

test('leaves out a removed line, a closed one, and one with no translation or a cleared one', async () => {
  const scene = newScene('scene');
  const kept = newLine(scene.id);
  const removed = newLine(scene.id);
  const cleared = newLine(scene.id);
  const untranslated = newLine(scene.id);
  const closed = newLine(scene.id, { notTranslatedReason: 'key' });
  const projectId = await projectWith({
    scene,
    lines: [kept, removed, cleared, untranslated, closed],
    versions: {
      [KOREAN]: [
        ...[kept, removed, cleared, closed].map((line) => newVersion(line.id)),
        newVersion(cleared.id, { changedBy: 'human', text: null }),
      ],
    },
  });
  await db
    .update(linesTable)
    .set({ removedInVersionId: linesTable.appearedInVersionId })
    .where(eq(linesTable.id, removed.id));
  expect(await readPlacedTranslations(db, projectId)).toEqual([
    {
      lineId: kept.id,
      placeId: null,
      language: KOREAN,
      placed: { kind: 'narration', tokens: [], text: 'text' },
    },
  ]);
});
