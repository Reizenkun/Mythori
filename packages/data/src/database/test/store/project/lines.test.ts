import { randomUUIDv7 } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { TestDatabase } from '../../../../test-database/index.ts';
import {
  insertTestProject,
  openTestDatabase,
  TEST_DATABASE_TIMEOUT_MS,
  TEST_ROWS_TIMEOUT_MS,
} from '../../../../test-database/index.ts';
import {
  lineSourceHistory,
  lines,
  outputPlaces,
  sceneEdges,
  scenes,
  speakers,
} from '../../../store/schema/project/lines.ts';
import { projects } from '../../../store/schema/project/projects.ts';
import type { Database } from '../../../types/database.ts';
import {
  CHECK_VIOLATION,
  FOREIGN_KEY_VIOLATION,
  sqlState,
  UNIQUE_VIOLATION,
} from '../../sql-state.ts';
import { filledProject, insertLine } from './filled-project.ts';

type Filled = Awaited<ReturnType<typeof filledProject>>;
type LineValues = Partial<typeof lines.$inferInsert>;
type EarlierValues = Partial<typeof lineSourceHistory.$inferInsert>;
type EdgeValues = Partial<typeof sceneEdges.$inferInsert>;

// Typed as never: the column's own type would refuse it before the database could.
const NOT_A_WORD = 'not-a-word' as never;
// No row has it.
const MISSING_UUID = randomUUIDv7();
const UTTERANCE = {
  utteranceId: randomUUIDv7(),
  utterancePart: 0,
  utteranceOrigin: 'derived',
} as const;

let testDatabase: TestDatabase;
let db: Database;
// Two projects no test changes, for the rows that are refused.
let own: Filled;
let other: Filled;

beforeAll(async () => {
  testDatabase = await openTestDatabase();
  db = testDatabase.db;
}, TEST_DATABASE_TIMEOUT_MS);

beforeAll(async () => {
  own = await newFilled();
  other = await newFilled();
}, TEST_ROWS_TIMEOUT_MS);

afterAll(async () => {
  await testDatabase?.close();
}, TEST_DATABASE_TIMEOUT_MS);

function newFilled(): Promise<Filled> {
  return filledProject(db, testDatabase);
}

// Each insert below gives only the fields its table requires, and takes others to change.
function insertPlace(projectId: string, values: Partial<typeof outputPlaces.$inferInsert> = {}) {
  const required = { id: randomUUIDv7(), name: 'new place', origin: 'line_kind' } as const;
  return db.insert(outputPlaces).values({ projectId, ...required, ...values });
}

function insertScene(projectId: string, values: Partial<typeof scenes.$inferInsert> = {}) {
  const required = { id: randomUUIDv7(), key: 'new scene', position: 0 };
  return db.insert(scenes).values({ projectId, ...required, ...values });
}

function insertSpeaker(projectId: string, values: Partial<typeof speakers.$inferInsert> = {}) {
  const required = { id: randomUUIDv7(), designation: 'new speaker' };
  return db.insert(speakers).values({ projectId, ...required, ...values });
}

function insertEarlier(project: Filled, values: EarlierValues = {}) {
  const { projectId, lineId, versionId } = project;
  const text = { source: 'earlier source', speakerState: 'none' } as const;
  const required = { lineId, revision: 1, replacedInVersionId: versionId, ...text };
  return db.insert(lineSourceHistory).values({ projectId, ...required, ...values });
}

/** An edge from the project's scene to itself: a menu that comes back to its start is one. */
function insertEdge({ projectId, sceneId }: Filled, values: EdgeValues = {}) {
  const pair = { fromSceneId: sceneId, toSceneId: sceneId };
  const found = { kind: 'jump', origin: 'adapter', confidence: 'certain' } as const;
  return db
    .insert(sceneEdges)
    .values({ id: randomUUIDv7(), projectId, ...pair, ...found, ...values });
}

function setEntryScene(projectId: string, sceneId: string) {
  return db.update(projects).set({ entrySceneId: sceneId }).where(eq(projects.id, projectId));
}

/** How many rows each table of this file holds of the project. */
async function rowCounts(projectId: string): Promise<Record<string, number>> {
  return {
    places: await db.$count(outputPlaces, eq(outputPlaces.projectId, projectId)),
    scenes: await db.$count(scenes, eq(scenes.projectId, projectId)),
    speakers: await db.$count(speakers, eq(speakers.projectId, projectId)),
    lines: await db.$count(lines, eq(lines.projectId, projectId)),
    edges: await db.$count(sceneEdges, eq(sceneEdges.projectId, projectId)),
    earlier: await db.$count(lineSourceHistory, eq(lineSourceHistory.projectId, projectId)),
  };
}

describe('the smallest row of each table, and the defaults it gives back', () => {
  let projectId: string;

  beforeAll(async () => {
    projectId = await insertTestProject(db, testDatabase);
  }, TEST_ROWS_TIMEOUT_MS);

  test('output_places', async () => {
    const [row] = await insertPlace(projectId).returning();
    const given = { id: expect.any(String), projectId, name: 'new place', origin: 'line_kind' };
    expect(row).toEqual({ ...given, rules: {}, window: null });
  });

  test('scenes', async () => {
    const [row] = await insertScene(projectId).returning();
    expect(row).toEqual({
      id: expect.any(String),
      projectId,
      key: 'new scene',
      file: null,
      title: null,
      givenTitle: null,
      position: 0,
      noPathReason: null,
    });
  });

  test('speakers', async () => {
    const [row] = await insertSpeaker(projectId).returning();
    expect(row).toEqual({ id: expect.any(String), projectId, designation: 'new speaker' });
  });

  test('lines', async () => {
    const project = await newFilled();
    const [row] = await insertLine(db, project).returning();
    expect(row).toEqual({
      id: expect.any(String),
      projectId: project.projectId,
      sceneId: null,
      position: 0,
      key: null,
      file: null,
      locator: 'locator',
      kind: 'narration',
      outputPlaceId: null,
      speakerState: 'none',
      speakerId: null,
      speakerDisplay: null,
      source: 'source',
      sourceRevision: 1,
      tokens: [],
      voice: null,
      label: null,
      commandSignature: '',
      canJoinNext: false,
      barrierAfter: null,
      canBlank: false,
      maxBytes: null,
      utteranceId: null,
      utterancePart: null,
      utteranceOrigin: null,
      notTranslatedReason: null,
      appearedInVersionId: project.versionId,
      sourceChangedInVersionId: project.versionId,
      removedInVersionId: null,
    });
  });

  test('scene_edges', async () => {
    const project = await newFilled();
    const [row] = await insertEdge(project).returning();
    expect(row).toEqual({
      id: expect.any(String),
      projectId: project.projectId,
      fromSceneId: project.sceneId,
      toSceneId: project.sceneId,
      kind: 'jump',
      origin: 'adapter',
      confidence: 'certain',
      answer: null,
      viaLineId: null,
      condition: null,
    });
  });

  test('line_source_history', async () => {
    const project = await newFilled();
    const [row] = await insertEarlier(project).returning();
    expect(row).toEqual({
      projectId: project.projectId,
      lineId: project.lineId,
      revision: 1,
      source: 'earlier source',
      speakerState: 'none',
      speakerId: null,
      speakerDisplay: null,
      replacedInVersionId: project.versionId,
    });
  });
});

describe('a word outside its list is refused', () => {
  test.each<[string, () => PromiseLike<unknown>]>([
    ['output_places.origin', () => insertPlace(own.projectId, { origin: NOT_A_WORD })],
    ['lines.kind', () => insertLine(db, own, { kind: NOT_A_WORD })],
    ['lines.speaker_state', () => insertLine(db, own, { speakerState: NOT_A_WORD })],
    ['lines.barrier_after', () => insertLine(db, own, { barrierAfter: NOT_A_WORD })],
    [
      'lines.utterance_origin',
      () => insertLine(db, own, { ...UTTERANCE, utteranceOrigin: NOT_A_WORD }),
    ],
    ['scene_edges.kind', () => insertEdge(own, { kind: NOT_A_WORD })],
    ['scene_edges.origin', () => insertEdge(own, { origin: NOT_A_WORD, confidence: null })],
    ['scene_edges.confidence', () => insertEdge(own, { confidence: NOT_A_WORD })],
    [
      'scene_edges.answer',
      () => insertEdge(own, { origin: 'human', confidence: null, answer: NOT_A_WORD }),
    ],
    ['line_source_history.speaker_state', () => insertEarlier(own, { speakerState: NOT_A_WORD })],
  ])('%s', async (_name, statement) => {
    expect(await sqlState(statement())).toBe(CHECK_VIOLATION);
  });
});

describe('a number has a least value: one below it is refused, and it is taken', () => {
  test.each<[string, number, (project: Filled, value: number) => PromiseLike<unknown>]>([
    ['scenes.position', 0, ({ projectId }, position) => insertScene(projectId, { position })],
    ['lines.position', 0, (project, position) => insertLine(db, project, { position })],
    [
      'lines.source_revision',
      1,
      (project, sourceRevision) => insertLine(db, project, { sourceRevision }),
    ],
    ['lines.max_bytes', 1, (project, maxBytes) => insertLine(db, project, { maxBytes })],
    [
      'lines.utterance_part',
      0,
      (project, utterancePart) => insertLine(db, project, { ...UTTERANCE, utterancePart }),
    ],
    [
      'line_source_history.revision',
      1,
      (project, revision) => insertEarlier(project, { revision }),
    ],
  ])('%s: %d', async (_name, least, insertWith) => {
    const project = await newFilled();
    expect(await sqlState(insertWith(project, least - 1))).toBe(CHECK_VIOLATION);
    expect(await sqlState(insertWith(project, least))).toBe('ok');
  });
});

describe('fields of a line that must agree', () => {
  test('a named speaker is given, and none is given for the other two states', async () => {
    const { speakerId } = own;
    const refused: LineValues[] = [
      { speakerState: 'named', speakerId: null },
      { speakerState: 'none', speakerId },
      { speakerState: 'not_in_files', speakerId },
    ];
    for (const values of refused) {
      expect(await sqlState(insertLine(db, own, values))).toBe(CHECK_VIOLATION);
    }
    const project = await newFilled();
    const taken: LineValues[] = [
      { speakerState: 'named', speakerId: project.speakerId },
      { speakerState: 'none' },
      { speakerState: 'not_in_files' },
    ];
    for (const values of taken) {
      expect(await sqlState(insertLine(db, project, values))).toBe('ok');
    }
  });

  test('an earlier original keeps to the same rule of its speaker', async () => {
    const { speakerId } = own;
    const refused: EarlierValues[] = [
      { speakerState: 'named', speakerId: null },
      { speakerState: 'none', speakerId },
      { speakerState: 'not_in_files', speakerId },
    ];
    for (const values of refused) {
      expect(await sqlState(insertEarlier(own, values))).toBe(CHECK_VIOLATION);
    }
    const project = await newFilled();
    const taken: EarlierValues[] = [
      { revision: 1, speakerState: 'named', speakerId: project.speakerId },
      { revision: 2, speakerState: 'none' },
      { revision: 3, speakerState: 'not_in_files' },
    ];
    for (const values of taken) {
      expect(await sqlState(insertEarlier(project, values))).toBe('ok');
    }
  });

  const { utteranceId, utterancePart, utteranceOrigin } = UTTERANCE;
  test.each<[string, LineValues]>([
    ['the utterance alone', { utteranceId }],
    ['the part alone', { utterancePart }],
    ['the origin alone', { utteranceOrigin }],
    ['no utterance', { utterancePart, utteranceOrigin }],
    ['no part', { utteranceId, utteranceOrigin }],
    ['no origin', { utteranceId, utterancePart }],
  ])('a place in an utterance is refused in pieces: %s', async (_name, values) => {
    expect(await sqlState(insertLine(db, own, values))).toBe(CHECK_VIOLATION);
  });
});

describe('an edge is what the adapter found or what a human answered', () => {
  const answered = { origin: 'human', confidence: null } as const;

  test.each<[string, EdgeValues]>([
    ['the adapter, certain', { confidence: 'certain' }],
    ['the adapter, inferred', { confidence: 'inferred' }],
    ['a human: it is there', { ...answered, answer: 'confirmed' }],
    ['a human: it is not', { ...answered, answer: 'rejected' }],
    ['a human does not know', { ...answered, answer: 'not_known' }],
  ])('takes %s', async (_name, values) => {
    expect(await sqlState(insertEdge(await newFilled(), values))).toBe('ok');
  });

  test.each<[string, EdgeValues]>([
    ["an adapter's row with an answer", { answer: 'confirmed' }],
    ["an adapter's row with neither a confidence nor an answer", { confidence: null }],
    ["a human's row with a confidence", { origin: 'human', answer: 'confirmed' }],
    ["a human's row without an answer", answered],
  ])('refuses %s', async (_name, values) => {
    expect(await sqlState(insertEdge(own, values))).toBe(CHECK_VIOLATION);
  });

  test('takes one answer about two scenes, and any number of steps the adapter found', async () => {
    const project = await newFilled();
    const { projectId, sceneId } = project;
    const otherSceneId = randomUUIDv7();
    await insertScene(projectId, { id: otherSceneId });
    const human = { ...answered, answer: 'confirmed' } as const;
    expect(await sqlState(insertEdge(project))).toBe('ok');
    expect(await sqlState(insertEdge(project))).toBe('ok');
    expect(await sqlState(insertEdge(project, human))).toBe('ok');
    const again = insertEdge(project, { ...answered, answer: 'rejected' });
    expect(await sqlState(again)).toBe(UNIQUE_VIOLATION);
    const there = { ...human, toSceneId: otherSceneId };
    expect(await sqlState(insertEdge(project, there))).toBe('ok');
    const back = { ...human, fromSceneId: otherSceneId, toSceneId: sceneId };
    expect(await sqlState(insertEdge(project, back))).toBe('ok');
  });
});

describe('a key is held by one row of a project, and another project takes the same', () => {
  test.each<[string, (project: Filled) => PromiseLike<unknown>]>([
    ['output_places: the name', ({ projectId }) => insertPlace(projectId)],
    ['scenes: the key', ({ projectId }) => insertScene(projectId)],
    ['speakers: the designation', ({ projectId }) => insertSpeaker(projectId)],
    ['lines: the key', (project) => insertLine(db, project, { key: 'new line' })],
    ['lines: the part of an utterance', (project) => insertLine(db, project, UTTERANCE)],
    ['line_source_history: the revision', (project) => insertEarlier(project)],
  ])('%s', async (_name, insertInto) => {
    const project = await newFilled();
    const otherProject = await newFilled();
    expect(await sqlState(insertInto(project))).toBe('ok');
    expect(await sqlState(insertInto(project))).toBe(UNIQUE_VIOLATION);
    expect(await sqlState(insertInto(otherProject))).toBe('ok');
  });

  test('two lines take one position, with no key and no utterance', async () => {
    const project = await newFilled();
    const { sceneId } = project;
    expect(await sqlState(insertLine(db, project, { sceneId, position: 1 }))).toBe('ok');
    expect(await sqlState(insertLine(db, project, { sceneId, position: 1 }))).toBe('ok');
  });
});

describe('a row that names a row it may not is refused', () => {
  test.each<[string, () => PromiseLike<unknown>]>([
    ['output_places.project_id', () => insertPlace(MISSING_UUID)],
    ['scenes.project_id', () => insertScene(MISSING_UUID)],
    ['speakers.project_id', () => insertSpeaker(MISSING_UUID)],
  ])('%s: a project that is not there', async (_name, statement) => {
    expect(await sqlState(statement())).toBe(FOREIGN_KEY_VIOLATION);
  });

  test.each<[string, () => PromiseLike<unknown>]>([
    ['projects.entry_scene_id', () => setEntryScene(own.projectId, other.sceneId)],
    ['lines.scene_id', () => insertLine(db, own, { sceneId: other.sceneId })],
    ['lines.output_place_id', () => insertLine(db, own, { outputPlaceId: other.placeId })],
    [
      'lines.speaker_id',
      () => insertLine(db, own, { speakerState: 'named', speakerId: other.speakerId }),
    ],
    [
      'lines.appeared_in_version_id',
      () => insertLine(db, own, { appearedInVersionId: other.versionId }),
    ],
    [
      'lines.source_changed_in_version_id',
      () => insertLine(db, own, { sourceChangedInVersionId: other.versionId }),
    ],
    [
      'lines.removed_in_version_id',
      () => insertLine(db, own, { removedInVersionId: other.versionId }),
    ],
    ['scene_edges.from_scene_id', () => insertEdge(own, { fromSceneId: other.sceneId })],
    ['scene_edges.to_scene_id', () => insertEdge(own, { toSceneId: other.sceneId })],
    ['scene_edges.via_line_id', () => insertEdge(own, { viaLineId: other.lineId })],
    ['line_source_history.line_id', () => insertEarlier(own, { lineId: other.lineId })],
    [
      'line_source_history.speaker_id',
      () => insertEarlier(own, { speakerState: 'named', speakerId: other.speakerId }),
    ],
    [
      'line_source_history.replaced_in_version_id',
      () => insertEarlier(own, { replacedInVersionId: other.versionId }),
    ],
  ])('%s: a row of another project', async (_name, statement) => {
    expect(await sqlState(statement())).toBe(FOREIGN_KEY_VIOLATION);
  });

  test('a row that names rows of its own project is taken', async () => {
    const project = await newFilled();
    const { projectId, versionId, speakerId } = project;
    const speaker = { speakerState: 'named', speakerId } as const;
    expect(await sqlState(setEntryScene(projectId, project.sceneId))).toBe('ok');
    const removed = insertLine(db, project, { ...speaker, removedInVersionId: versionId });
    expect(await sqlState(removed)).toBe('ok');
    expect(await sqlState(insertEarlier(project, speaker))).toBe('ok');
    expect(await sqlState(insertEdge(project, { viaLineId: project.lineId }))).toBe('ok');
  });
});

test('a deleted project takes its rows with it, and leaves those of another', async () => {
  const deleted = await newFilled();
  const kept = await newFilled();
  for (const project of [deleted, kept]) {
    await insertEarlier(project);
    await insertEdge(project, { viaLineId: project.lineId });
    await setEntryScene(project.projectId, project.sceneId);
  }
  const oneOfEach = { places: 1, scenes: 1, speakers: 1, lines: 1, edges: 1, earlier: 1 };
  expect(await rowCounts(deleted.projectId)).toEqual(oneOfEach);
  const deletion = db.delete(projects).where(eq(projects.id, deleted.projectId));
  expect(await sqlState(deletion)).toBe('ok');
  const none = { places: 0, scenes: 0, speakers: 0, lines: 0, edges: 0, earlier: 0 };
  expect(await rowCounts(deleted.projectId)).toEqual(none);
  expect(await rowCounts(kept.projectId)).toEqual(oneOfEach);
});
