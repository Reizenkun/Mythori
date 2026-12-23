import type { LinesBundle } from '@mythori/shared/types/project-bundle.ts';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import type { Database } from '../../../database/index.ts';
import {
  lines,
  lineTranslations,
  lineTranslationVersions,
  outputPlaces,
  projectImportParts,
  projectLanguages,
  projects,
  sceneEdges,
  scenes,
  speakers,
} from '../../../database/index.ts';
import { countProject } from '../../../lines/index.ts';
import type { TestDatabase } from '../../../test-database/index.ts';
import {
  HELD_TEST_TIMEOUT_MS,
  heldLock,
  openTestDatabase,
  TEST_DATABASE_TIMEOUT_MS,
  untilWaiting,
} from '../../../test-database/index.ts';
import { importLines } from '../../store/import-lines.ts';
import { bundleDigest } from '../../tools/bundle-digest.ts';
import { importedId } from '../../tools/imported-id.ts';
import type { LinesImport } from '../../types/import.ts';
import { LANGUAGE, smallBundle } from '../small-bundle.ts';

vi.mock('../../../lines/index.ts', { spy: true });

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

afterEach(() => {
  vi.resetAllMocks();
});

const COUNTS = {
  lines: 7,
  closedLines: 1,
  scenes: 2,
  edges: 2,
  speakers: 3,
  places: 2,
  byLanguage: { [LANGUAGE]: { translations: 3, versions: 8, human: 2, onHumanWord: 1 } },
};

function imported(bundle: unknown): Promise<LinesImport> {
  return importLines(db, { workspaceId, userId }, bundle);
}

function idIn(mark: string, kind: string, oldKey: string): string {
  return importedId(workspaceId, mark, kind, oldKey);
}

/** How many projects of the mark there are. */
function projectsOf(mark: string): Promise<number> {
  return db.$count(projects, eq(projects.importMark, mark));
}

describe('a bundle imported', () => {
  test('stands in the database field by field, and counts as the bundle', async () => {
    const mark = 'whole';
    const outcome = await imported(smallBundle(mark));
    const projectId = idIn(mark, 'project', mark);
    const digest = bundleDigest(smallBundle(mark));
    expect(outcome).toEqual({ kind: 'imported', projectId, counts: COUNTS, digest });

    const [project] = await db.select().from(projects).where(eq(projects.id, projectId));
    expect(project).toMatchObject({
      workspaceId,
      name: 'Lantern Bay',
      kind: 'game_extraction',
      sourceLanguage: 'ja',
      notesLanguage: 'ko',
      entrySceneId: idIn(mark, 'scene', 'harbour'),
      importMark: mark,
      createdBy: userId,
    });
    const languages = await db
      .select()
      .from(projectLanguages)
      .where(eq(projectLanguages.projectId, projectId));
    expect(languages).toMatchObject([
      { language: LANGUAGE, startedAt: new Date(1_760_000_001_000) },
    ]);
    const parts = await db
      .select()
      .from(projectImportParts)
      .where(eq(projectImportParts.projectId, projectId));
    expect(parts).toMatchObject([
      { part: 'lines', format: 1, digest, baseDigest: null, counts: COUNTS },
    ]);
  });

  test('has its places, scenes, steps and speakers', async () => {
    const mark = 'around the lines';
    await imported(smallBundle(mark));
    const projectId = idIn(mark, 'project', mark);
    const bundle = smallBundle(mark);
    const places = await db
      .select()
      .from(outputPlaces)
      .where(eq(outputPlaces.projectId, projectId))
      .orderBy(asc(outputPlaces.origin));
    expect(places).toMatchObject(
      bundle.places.map((place) => ({ ...place, id: idIn(mark, 'place', place.name) })),
    );
    const sceneRows = await db
      .select()
      .from(scenes)
      .where(eq(scenes.projectId, projectId))
      .orderBy(asc(scenes.position));
    expect(sceneRows).toMatchObject(
      bundle.scenes.map((scene, position) => ({
        ...scene,
        id: idIn(mark, 'scene', scene.key),
        position,
      })),
    );
    const [harbour, lighthouse] = sceneRows.map((scene) => scene.id);
    const way = { fromSceneId: harbour, toSceneId: lighthouse };
    const edges = await db
      .select()
      .from(sceneEdges)
      .where(eq(sceneEdges.projectId, projectId))
      .orderBy(asc(sceneEdges.origin));
    expect(edges).toEqual([
      {
        ...way,
        id: idIn(mark, 'edge', '7'),
        projectId,
        kind: 'choice',
        origin: 'adapter',
        confidence: 'certain',
        answer: null,
        viaLineId: idIn(mark, 'line', 'l4'),
        condition: 'visited = 0',
      },
      {
        ...way,
        id: idIn(mark, 'edge', '8'),
        projectId,
        kind: 'jump',
        origin: 'human',
        confidence: null,
        answer: 'confirmed',
        viaLineId: null,
        condition: null,
      },
    ]);
    const named = await db
      .select({ designation: speakers.designation })
      .from(speakers)
      .where(eq(speakers.projectId, projectId));
    expect(named.map((row) => row.designation).sort()).toEqual(['Ann', 'Аня', '등대지기'].sort());
  });

  test('has each line in its scene, with who speaks it', async () => {
    const mark = 'lines';
    await imported(smallBundle(mark));
    const rows = await db
      .select({ line: lines, speaker: speakers.designation })
      .from(lines)
      .leftJoin(speakers, eq(speakers.id, lines.speakerId))
      .where(eq(lines.projectId, idIn(mark, 'project', mark)))
      .orderBy(asc(lines.key));
    const positions = [0, 1, 2, 3, 0, 1, 2];
    const states = ['named', 'named', 'none', 'none', 'not_in_files', 'named', 'named'];
    const given = smallBundle(mark).lines.toSorted((one, other) => (one.key < other.key ? -1 : 1));
    expect(rows.map(({ line, speaker }) => ({ ...line, speaker }))).toMatchObject(
      given.map(({ sceneKey, place, translation: _, ...line }, index) => ({
        ...line,
        id: idIn(mark, 'line', line.key),
        sceneId: idIn(mark, 'scene', sceneKey),
        outputPlaceId: idIn(mark, 'place', place),
        position: positions[index],
        speakerState: states[index],
        sourceRevision: 1,
      })),
    );
  });

  test('has every version in the order given, and the last one as the translation', async () => {
    const mark = 'history';
    await imported(smallBundle(mark));
    const projectId = idIn(mark, 'project', mark);
    const versions = await db
      .select()
      .from(lineTranslationVersions)
      .where(eq(lineTranslationVersions.projectId, projectId));
    const seqs: Record<string, number> = { 1: 1, 2: 2, 3: 3, 4: 1, 5: 2, 6: 1, 8: 1, 9: 2 };
    const expected = smallBundle(mark).versions.map((version) => {
      const { key, lineKey, isByCurrentOriginal, createdAt, ...rest } = version;
      return expect.objectContaining({
        ...rest,
        id: idIn(mark, 'version', key),
        lineId: idIn(mark, 'line', lineKey),
        language: LANGUAGE,
        seq: seqs[key],
        authorId: version.changedBy === 'model' ? null : userId,
        sourceRevision: isByCurrentOriginal === true ? 1 : null,
        createdAt: new Date(createdAt),
      });
    });
    expect(versions).toHaveLength(expected.length);
    expect(versions).toEqual(expect.arrayContaining(expected));

    const current = await db
      .select({
        key: lines.key,
        text: lineTranslations.text,
        seq: lineTranslations.currentSeq,
        by: lineTranslations.lastChangedBy,
        revision: lineTranslations.sourceRevision,
      })
      .from(lineTranslations)
      .innerJoin(lines, eq(lines.id, lineTranslations.lineId))
      .where(eq(lineTranslations.projectId, projectId))
      .orderBy(asc(lines.key));
    expect(current).toEqual([
      { key: 'l1', text: 'texto 3', seq: 3, by: 'human', revision: 1 },
      { key: 'l2', text: 'texto 5', seq: 2, by: 'on_human_word', revision: null },
      { key: 'l4', text: null, seq: 2, by: 'human', revision: null },
      { key: 'l5', text: 'texto 6', seq: 1, by: 'model', revision: 1 },
    ]);
  });

  test('is known to the statistics the plans of its reads are made by', async () => {
    const mark = 'statistics';
    await imported(smallBundle(mark));
    // The table is small: the values that more than one of its rows holds are all listed.
    const { rows } = await db.execute<{ tablename: string }>(sql`
      select tablename from pg_stats
      where attname = 'project_id'
        and ${idIn(mark, 'project', mark)} = any (most_common_vals::text::text[])
      order by tablename
    `);
    expect(rows.map(({ tablename }) => tablename)).toEqual([
      'line_translation_versions',
      'line_translations',
      'lines',
      'output_places',
      'scene_edges',
      'scenes',
      'speakers',
    ]);
  });

  test('is the bundle as it was given, though the caller changes it meanwhile', async () => {
    const mark = 'changed meanwhile';
    const bundle = smallBundle(mark);
    const target = { workspaceId, userId };
    const importing = importLines(db, target, bundle);
    bundle.mark = 'another';
    bundle.lines.length = 0;
    target.workspaceId = '';
    target.userId = '';
    expect(await importing).toMatchObject({ kind: 'imported', counts: COUNTS });
    expect(await projectsOf(mark)).toBe(1);
  });
});

describe('a bundle whose project is there', () => {
  test('changes nothing: the same one, and one with another text', async () => {
    const mark = 'twice';
    const first = await imported(smallBundle(mark));
    const projectId = idIn(mark, 'project', mark);
    const standing = { projectId, counts: COUNTS, digest: bundleDigest(smallBundle(mark)) };
    expect(first).toEqual({ kind: 'imported', ...standing });
    expect(await imported(smallBundle(mark))).toEqual({ kind: 'already_imported', ...standing });

    const changed = smallBundle(mark);
    const source = 'another original';
    changed.lines = changed.lines.map((line) => (line.key === 'l1' ? { ...line, source } : line));
    const digest = bundleDigest(changed);
    expect(digest).not.toBe(standing.digest);
    expect(await imported(changed)).toEqual({ kind: 'already_differs', ...standing, digest });
    const found = await db.$count(lines, eq(lines.source, source));
    expect(found).toBe(0);
  });

  test('answers so to an import that another one of the project overtook', {
    timeout: HELD_TEST_TIMEOUT_MS,
  }, async () => {
    const mark = 'overtaken';
    const projectId = idIn(mark, 'project', mark);
    const held = heldLock(db, async (transaction) => {
      await transaction.insert(projects).values({
        id: projectId,
        workspaceId,
        name: 'Lantern Bay',
        kind: 'game_extraction',
        sourceLanguage: 'ja',
        notesLanguage: 'ko',
        importMark: mark,
        createdBy: userId,
      });
      const digest = bundleDigest(smallBundle(mark));
      const part = { projectId, part: 'lines', format: 1, digest, counts: {} } as const;
      await transaction.insert(projectImportParts).values(part);
    });
    try {
      await held.locked;
      const importing = imported(smallBundle(mark));
      await untilWaiting(held, importing);
      held.release();
      expect(await importing).toMatchObject({ kind: 'already_imported', projectId });
    } finally {
      held.release();
      await held.done;
    }
  });
});

describe('a bundle that is not taken', () => {
  type Change = (bundle: LinesBundle) => void;

  /** Changes the item of the list at the place given. */
  function change<Item>(list: Item[], index: number, values: Partial<Item>): void {
    const item = list[index];
    if (item === undefined) {
      throw new Error(`the bundle has no item ${index}`);
    }
    list[index] = { ...item, ...values };
  }

  test.each<[string, string[], Change]>([
    [
      'a line of an unknown scene',
      ['lines.0.sceneKey'],
      ({ lines }) => change(lines, 0, { sceneKey: 'x' }),
    ],
    [
      'a line at an unknown place',
      ['lines.0.place'],
      ({ lines }) => change(lines, 0, { place: 'x' }),
    ],
    ['a line key twice', ['lines.6.key'], ({ lines }) => change(lines, 6, { key: 'l6' })],
    [
      'a place twice',
      ['places.1.name', 'lines.4.place'],
      ({ places }) => change(places, 1, { name: 'message' }),
    ],
    [
      'a step from an unknown scene',
      ['edges.0.from'],
      ({ edges }) => change(edges, 0, { from: 'x' }),
    ],
    ['a step to an unknown scene', ['edges.0.to'], ({ edges }) => change(edges, 0, { to: 'x' })],
    [
      'a step by an unknown line',
      ['edges.0.viaLineKey'],
      ({ edges }) => change(edges, 0, { viaLineKey: 'x' }),
    ],
    [
      'two answers about one way',
      ['edges.1'],
      ({ edges }) => change(edges, 0, { origin: 'human', confidence: null, answer: 'rejected' }),
    ],
    [
      'an unknown first scene',
      ['entrySceneKey'],
      (bundle) => {
        bundle.entrySceneKey = 'x';
      },
    ],
    [
      'a version of an unknown line',
      ['versions.0.lineKey'],
      ({ versions }) => change(versions, 0, { lineKey: 'x' }),
    ],
    [
      'a version key twice',
      ['versions.7.key'],
      ({ versions }) => change(versions, 7, { key: '1' }),
    ],
    [
      'a translation that is not the last version',
      ['lines.0.translation'],
      ({ lines }) => change(lines, 0, { translation: 'texto 1' }),
    ],
    [
      'a line without the translation of its last version',
      ['lines.1.translation'],
      ({ lines }) => change(lines, 1, { translation: null }),
    ],
    [
      'a translation without a version',
      ['lines.5.translation'],
      ({ lines }) => change(lines, 5, { translation: 'texto' }),
    ],
    [
      'a line whose form is wrong',
      ['lines.0.maxBytes'],
      ({ lines }) => change(lines, 0, { maxBytes: 0 }),
    ],
    [
      'its own language as the target',
      ['project'],
      ({ project }) => {
        project.targetLanguage = 'ja';
      },
    ],
  ])('names what is wrong and leaves nothing: %s', async (_, paths, broken) => {
    const mark = 'refused';
    const bundle = smallBundle(mark);
    broken(bundle);
    const outcome = await imported(bundle);
    const issues = outcome.kind === 'refused' ? outcome.issues : [];
    expect(issues.map((issue) => issue.path)).toEqual(paths);
    expect(await projectsOf(mark)).toBe(0);
  });

  test('is refused without a word of the project', async () => {
    const bundle = smallBundle('no word');
    const marker = 'a-text-of-the-project';
    const line = { ...bundle.lines[0], sceneKey: marker, kind: marker, [marker]: marker };
    const outcome = await imported({ ...bundle, lines: [line] });
    expect(outcome.kind).toBe('refused');
    expect(JSON.stringify(outcome)).not.toContain(marker);
  });
});

test('a project whose rows do not count as the bundle leaves nothing', async () => {
  const mark = 'counted wrong';
  vi.mocked(countProject).mockResolvedValueOnce({ ...COUNTS, closedLines: 0 });
  await expect(imported(smallBundle(mark))).rejects.toThrow('the project was not imported');
  expect(await projectsOf(mark)).toBe(0);
  const outcome = await imported(smallBundle(mark));
  expect(outcome).toMatchObject({ kind: 'imported', counts: COUNTS });
});
