import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import {
  lineTranslations,
  lineTranslationVersions,
  projectLanguages,
} from '../../../database/index.ts';
import type { TestDatabase } from '../../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../../test-database/index.ts';
import { writeHistory } from '../../store/history.ts';
import { writeFirstLines } from '../../store/load.ts';
import type { LineHistory } from '../../types/lines.ts';
import { emptyProject, LANGUAGES, newLine, newScene, newVersion } from './new-rows.ts';

const [LANGUAGE, OTHER_LANGUAGE] = LANGUAGES;
// More than one statement takes.
const MANY_VERSIONS = 2500;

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

/** A project with one scene of so many lines, none translated. */
async function projectOf(count: number): Promise<{ projectId: string; lineIds: string[] }> {
  const project = await emptyProject(db, { userId, workspaceId });
  const scene = newScene('scene');
  const lines = Array.from({ length: count }, () => newLine(scene.id));
  const load = { ...project, places: [], scenes: [scene], edges: [], entrySceneId: null, lines };
  await db.transaction((transaction) => writeFirstLines(transaction, load));
  return { projectId: project.projectId, lineIds: lines.map((line) => line.id) };
}

function written(
  history: Pick<LineHistory, 'projectId' | 'versions'>,
  language: string = LANGUAGE,
) {
  const whole = { language, humanAuthorId: userId, ...history };
  return db.transaction((transaction) => writeHistory(transaction, whole));
}

function versionsOf(lineId: string) {
  return db
    .select()
    .from(lineTranslationVersions)
    .where(eq(lineTranslationVersions.lineId, lineId))
    .orderBy(asc(lineTranslationVersions.seq));
}

function translationsOf(projectId: string) {
  return db.select().from(lineTranslations).where(eq(lineTranslations.projectId, projectId));
}

async function startOf(projectId: string, language: string): Promise<Date | null | undefined> {
  const isTheLanguage = and(
    eq(projectLanguages.projectId, projectId),
    eq(projectLanguages.language, language),
  );
  const [row] = await db.select().from(projectLanguages).where(isTheLanguage);
  return row?.startedAt;
}

test("numbers each line's versions in the order given, and its translation is the last one", async () => {
  const { projectId, lineIds } = await projectOf(3);
  const [first = '', second = '', untranslated = ''] = lineIds;
  const start = new Date('2026-01-02T03:04:05.678Z');
  // Two versions of one moment: the order given settles which is the last.
  const later = new Date('2026-01-02T04:00:00.000Z');
  const byModel = { changedBy: 'model', modelId: 'some-model', sourceRevision: null } as const;
  const onWord = { changedBy: 'on_human_word', modelId: 'some-model', reason: 'replaced' } as const;
  const versions = [
    newVersion(first, { ...byModel, text: 'first 1', createdAt: start }),
    newVersion(second, { ...byModel, text: 'second 1', createdAt: start }),
    newVersion(first, { changedBy: 'human', text: 'first 2', createdAt: later }),
    newVersion(second, { ...onWord, text: null, createdAt: later }),
    newVersion(first, { ...onWord, text: 'first 3', createdAt: later }),
  ] as const;

  expect(await written({ projectId, versions })).toBe(5);

  const common = { projectId, language: LANGUAGE, jobId: null, factsVersion: null };
  const [first1, second1, first2, second2, first3] = versions;
  expect(await versionsOf(first)).toEqual([
    { ...first1, ...common, seq: 1, authorId: null },
    { ...first2, ...common, seq: 2, authorId: userId },
    { ...first3, ...common, seq: 3, authorId: userId },
  ]);
  expect(await versionsOf(second)).toEqual([
    { ...second1, ...common, seq: 1, authorId: null },
    { ...second2, ...common, seq: 2, authorId: userId },
  ]);
  const translations = await translationsOf(projectId);
  const current = {
    projectId,
    language: LANGUAGE,
    lastChangedBy: 'on_human_word',
    sourceRevision: 1,
    factsVersion: null,
    updatedAt: later,
  };
  expect(translations.find((row) => row.lineId === first)).toEqual({
    ...current,
    lineId: first,
    text: 'first 3',
    currentSeq: 3,
  });
  expect(translations.find((row) => row.lineId === second)).toEqual({
    ...current,
    lineId: second,
    text: null,
    currentSeq: 2,
  });
  expect(translations.find((row) => row.lineId === untranslated)).toBeUndefined();
  expect(await startOf(projectId, LANGUAGE)).toEqual(start);
  expect(await startOf(projectId, OTHER_LANGUAGE)).toBeNull();
});

// The database compares none of this: a current row at odds with its newest version is only seen here.
test('the translation of every line is its newest version, and a cleared one keeps its row', async () => {
  const { projectId, lineIds } = await projectOf(4);
  const [cleared = '', clearedOnWord = '', restored = '', model = ''] = lineIds;
  const versions = [
    newVersion(cleared, { text: 'by a model' }),
    newVersion(cleared, { changedBy: 'human', text: null }),
    newVersion(clearedOnWord, { text: 'by a model' }),
    newVersion(clearedOnWord, { changedBy: 'on_human_word', text: null }),
    newVersion(restored, { changedBy: 'human', text: null }),
    newVersion(restored, { text: 'again by a model' }),
    newVersion(model, { text: 'by a model' }),
  ];
  await written({ projectId, versions });
  const translations = await translationsOf(projectId);
  const shown = translations.map(({ lineId, text, currentSeq, lastChangedBy }) => {
    return { lineId, text, seq: currentSeq, changedBy: lastChangedBy };
  });
  const newest = [];
  for (const lineId of lineIds) {
    const last = (await versionsOf(lineId)).at(-1);
    newest.push({ lineId, text: last?.text, seq: last?.seq, changedBy: last?.changedBy });
  }
  expect(shown).toHaveLength(lineIds.length);
  expect(shown).toEqual(expect.arrayContaining(newest));
  expect(shown).toContainEqual({ lineId: cleared, text: null, seq: 2, changedBy: 'human' });
});

test('writes a history longer than one statement whole', async () => {
  const { projectId, lineIds } = await projectOf(2);
  const versions = Array.from({ length: MANY_VERSIONS }, (_, index) =>
    newVersion(lineIds[index % 2] ?? '', { text: `text ${index}` }),
  );
  expect(await written({ projectId, versions })).toBe(MANY_VERSIONS);
  const [even = ''] = lineIds;
  const kept = await versionsOf(even);
  const given = versions.filter((version) => version.lineId === even);
  expect(kept.map((row) => row.text)).toEqual(given.map((version) => version.text));
});

test('refuses a language that has a translation, writes nothing, and takes another language', async () => {
  const { projectId, lineIds } = await projectOf(2);
  const [first = '', second = ''] = lineIds;
  await written({ projectId, versions: [newVersion(first)] });
  const again = { projectId, versions: [newVersion(first), newVersion(second)] };
  await expect(written(again)).rejects.toThrow('the project has translations into ko');
  expect(await translationsOf(projectId)).toHaveLength(1);
  expect(await versionsOf(first)).toHaveLength(1);
  expect(await written({ projectId, versions: [newVersion(first)] }, OTHER_LANGUAGE)).toBe(1);
  expect(await translationsOf(projectId)).toHaveLength(2);
});

test('a history with no version starts no language', async () => {
  const { projectId } = await projectOf(1);
  expect(await written({ projectId, versions: [] })).toBe(0);
  expect(await startOf(projectId, LANGUAGE)).toBeNull();
});

test('writes the history as it was given, though the caller changes it meanwhile', async () => {
  const { projectId, lineIds } = await projectOf(1);
  const [lineId = ''] = lineIds;
  const version = newVersion(lineId, { text: 'given' });
  const versions = [version];
  const history = { projectId, language: LANGUAGE as string, humanAuthorId: userId, versions };
  const count = await db.transaction(async (transaction) => {
    const writing = writeHistory(transaction, history);
    history.language = OTHER_LANGUAGE;
    version.text = 'changed';
    versions.push(newVersion(lineId));
    return await writing;
  });
  expect(count).toBe(1);
  expect(await translationsOf(projectId)).toMatchObject([{ language: LANGUAGE, text: 'given' }]);
});
