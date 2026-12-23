import { randomUUIDv7 } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import {
  lines,
  outputPlaces,
  projects,
  sceneEdges,
  scenes,
  speakers,
} from '../../../database/index.ts';
import type { TestDatabase } from '../../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../../test-database/index.ts';
import { writeFirstLines } from '../../store/load.ts';
import type { FirstLines, LinesWritten, NewLine } from '../../types/lines.ts';
import { emptyProject, newLine, newScene } from './new-rows.ts';

// More than one statement takes.
const MANY_LINES = 1200;

let database: TestDatabase | undefined;
let db: Database;

beforeAll(async () => {
  database = await openTestDatabase();
  db = database.db;
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

async function aLoad(values: Partial<FirstLines> = {}): Promise<FirstLines> {
  if (database === undefined) {
    throw new Error('the database is not open');
  }
  const project = await emptyProject(db, database);
  return {
    ...project,
    places: [],
    scenes: [],
    edges: [],
    entrySceneId: null,
    lines: [],
    ...values,
  };
}

function written(load: FirstLines): Promise<LinesWritten> {
  return db.transaction((transaction) => writeFirstLines(transaction, load));
}

function linesOf(projectId: string) {
  return db
    .select()
    .from(lines)
    .where(eq(lines.projectId, projectId))
    .orderBy(asc(lines.sceneId), asc(lines.position));
}

test('writes the places, the scenes, the steps between them, the speakers and the lines', async () => {
  const [first, second] = [newScene('first'), { ...newScene('second'), title: 'the second' }];
  const window = { kinds: ['dialogue'], widthPx: 640, source: 'config' };
  const place = { id: randomUUIDv7(), name: 'message', origin: 'adapter', window } as const;
  const full: NewLine = {
    id: randomUUIDv7(),
    sceneId: second.id,
    key: 'full line',
    file: 'second.txt',
    locator: 'second.txt:1',
    kind: 'dialogue',
    outputPlaceId: place.id,
    speaker: { state: 'named', designation: 'speaker' },
    speakerDisplay: 'shown name',
    source: '物語 𠮷',
    tokens: ['<b>', '</b>'],
    voice: 'v001',
    label: '*start',
    commandSignature: '[wait]',
    canJoinNext: true,
    barrierAfter: 'voice',
    canBlank: true,
    maxBytes: 80,
    notTranslatedReason: 'key',
  };
  const edge = {
    id: randomUUIDv7(),
    fromSceneId: first.id,
    toSceneId: second.id,
    kind: 'jump',
    origin: 'adapter',
    confidence: 'certain',
    answer: null,
    viaLineId: full.id,
    condition: 'flag == 1',
  } as const;
  const load = await aLoad({
    places: [place],
    scenes: [first, second],
    edges: [edge],
    entrySceneId: first.id,
    lines: [full],
  });
  const { projectId, versionId } = load;

  expect(await written(load)).toEqual({ kind: 'written', lines: 1 });

  const ofProject = { projectId };
  expect(await db.select().from(outputPlaces).where(eq(outputPlaces.projectId, projectId))).toEqual(
    [{ ...place, ...ofProject, rules: {} }],
  );
  const sceneRows = db.select().from(scenes).where(eq(scenes.projectId, projectId));
  expect(await sceneRows.orderBy(asc(scenes.position))).toEqual([
    { ...first, ...ofProject, position: 0, noPathReason: null },
    { ...second, ...ofProject, position: 1, noPathReason: null },
  ]);
  expect(await db.select().from(sceneEdges).where(eq(sceneEdges.projectId, projectId))).toEqual([
    { ...edge, ...ofProject },
  ]);
  const [speaker] = await db.select().from(speakers).where(eq(speakers.projectId, projectId));
  expect(speaker).toMatchObject({ designation: 'speaker' });
  const { speaker: _, ...fields } = full;
  expect(await linesOf(projectId)).toEqual([
    {
      ...fields,
      ...ofProject,
      position: 0,
      speakerState: 'named',
      speakerId: speaker?.id,
      sourceRevision: 1,
      utteranceId: null,
      utterancePart: null,
      utteranceOrigin: null,
      appearedInVersionId: versionId,
      sourceChangedInVersionId: versionId,
      removedInVersionId: null,
    },
  ]);
  const [project] = await db.select().from(projects).where(eq(projects.id, projectId));
  expect(project?.entrySceneId).toBe(first.id);
});

test('the lines of each scene stand from 0 without a gap, in the order given', async () => {
  const [long, short] = [newScene('long'), newScene('short')];
  // A line of the short scene after each hundred of the long one: the scenes are counted apart.
  const mixed = Array.from({ length: MANY_LINES }, (_, index) => {
    const line = newLine(long.id, { source: `long ${index}` });
    const isAfterHundred = index % 100 === 99;
    return isAfterHundred ? [line, newLine(short.id, { source: `short ${index}` })] : [line];
  }).flat();
  const load = await aLoad({ scenes: [long, short], lines: mixed });
  await written(load);
  const rows = await linesOf(load.projectId);
  for (const scene of [long, short]) {
    const placed = rows.filter((row) => row.sceneId === scene.id);
    const given = mixed.filter((line) => line.sceneId === scene.id);
    expect(placed.map(({ id, position }) => ({ id, position }))).toEqual(
      given.map(({ id }, position) => ({ id, position })),
    );
  }
});

test('lines that name one speaker share it, and a line with none says why', async () => {
  const scene = newScene('scene');
  const load = await aLoad({
    scenes: [scene],
    lines: [
      newLine(scene.id, { speaker: { state: 'named', designation: 'A' } }),
      newLine(scene.id, { speaker: { state: 'named', designation: 'B' } }),
      newLine(scene.id, { speaker: { state: 'named', designation: 'A' } }),
      newLine(scene.id, { speaker: { state: 'none' } }),
      newLine(scene.id, { speaker: { state: 'not_in_files' } }),
    ],
  });
  await written(load);
  const rows = await db
    .select({ state: lines.speakerState, designation: speakers.designation })
    .from(lines)
    .leftJoin(speakers, eq(speakers.id, lines.speakerId))
    .where(eq(lines.projectId, load.projectId))
    .orderBy(asc(lines.position));
  expect(rows).toEqual([
    { state: 'named', designation: 'A' },
    { state: 'named', designation: 'B' },
    { state: 'named', designation: 'A' },
    { state: 'none', designation: null },
    { state: 'not_in_files', designation: null },
  ]);
  expect(await db.$count(speakers, eq(speakers.projectId, load.projectId))).toBe(2);
});

test('refuses a project that has lines, and writes nothing', async () => {
  const scene = newScene('scene');
  const load = await aLoad({ scenes: [scene], lines: [newLine(scene.id)] });
  await written(load);
  const other = newScene('other');
  const second = { ...load, scenes: [other], lines: [newLine(other.id)] };
  expect(await written(second)).toEqual({ kind: 'refused', reason: 'has_lines' });
  expect(await linesOf(load.projectId)).toHaveLength(1);
  expect(await db.$count(scenes, eq(scenes.projectId, load.projectId))).toBe(1);
});

test('writes the load as it was given, though the caller changes it meanwhile', async () => {
  const scene = newScene('scene');
  const line = newLine(scene.id, { tokens: ['<b>'] });
  const given = [line];
  const load = await aLoad({ scenes: [scene], entrySceneId: scene.id, lines: given });
  const { projectId } = load;
  const outcome = await db.transaction(async (transaction) => {
    const writing = writeFirstLines(transaction, load);
    load.projectId = randomUUIDv7();
    load.entrySceneId = null;
    line.source = 'changed';
    line.tokens.push('changed');
    given.push(newLine(scene.id));
    return await writing;
  });
  expect(outcome).toEqual({ kind: 'written', lines: 1 });
  expect(await linesOf(projectId)).toMatchObject([{ source: 'source', tokens: ['<b>'] }]);
  const [project] = await db.select().from(projects).where(eq(projects.id, projectId));
  expect(project?.entrySceneId).toBe(scene.id);
});
