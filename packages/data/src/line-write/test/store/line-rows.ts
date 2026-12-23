import { randomUUIDv7 } from 'node:crypto';
import type { ChangedBy } from '@mythori/shared/types/projects.ts';
import { asc, eq } from 'drizzle-orm';
import { expect } from 'vitest';
import type { Database, Transaction } from '../../../database/index.ts';
import {
  lines,
  lineTranslations,
  lineTranslationVersions,
  projects,
  scenes,
} from '../../../database/index.ts';
import { createProject } from '../../../projects/index.ts';
import { createQueue } from '../../../queue/index.ts';
import type { TestDatabase } from '../../../test-database/index.ts';
import type { TranslationWrite, VersionSource } from '../../types/translation.ts';

/** The two languages a project of these tests is translated into, but for its original's own. */
export const LANGUAGE = 'ko';
export const OTHER_LANGUAGE = 'ru';
/** The number of the original's version every line here has: not the 1 a column gives by itself. */
export const SOURCE_REVISION = 3;
/** The version of its facts a project here has: not the 0 a column gives by itself. */
export const FACTS_VERSION = 5;
/** The version a model's write names: the project's has moved on since the model was asked. */
const MODELS_FACTS_VERSION = 4;
/** The version a write on a human's word names: another one than each of the two above. */
const WORDS_FACTS_VERSION = 2;
const MODEL_ID = 'vendor/model-1';

/** A project with a scene, and the job that translates it. */
interface LineProject {
  projectId: string;
  versionId: string;
  sceneId: string;
  jobId: number;
}

/** A translation the line had before the test, written straight into the tables: nothing checks it. */
interface SeededVersion {
  changedBy: ChangedBy;
  text?: string | null;
  sourceRevision?: number | null;
}

type Rows = Awaited<ReturnType<typeof rowsOf>>;

/** A project of the workspace into two languages, with one scene and a job of the queue. */
export async function newLineProject(
  { db, userId }: Pick<TestDatabase, 'db' | 'userId'>,
  workspaceId: string,
  sourceLanguage = 'ja',
): Promise<LineProject> {
  const outcome = await createProject(db, {
    workspaceId,
    createdBy: userId,
    name: 'project',
    kind: 'developer_files',
    sourceLanguage,
    notesLanguage: 'en',
    targetLanguages: [LANGUAGE, OTHER_LANGUAGE].filter((language) => language !== sourceLanguage),
  });
  if (outcome.kind === 'refused') {
    throw new Error(`the project was refused: ${outcome.reason}`);
  }
  const { id: projectId, currentSourceVersionId: versionId } = outcome.project;
  if (versionId === null) {
    throw new Error('the project has no version of its source');
  }
  await setFactsVersion(db, projectId, FACTS_VERSION);
  const sceneId = randomUUIDv7();
  await db.insert(scenes).values({ id: sceneId, projectId, key: 'scene', position: 0 });
  const job = { workspaceId, projectId, kind: 'translate', scope: sceneId };
  const jobId = await createQueue(db).enqueue(job);
  return { projectId, versionId, sceneId, jobId };
}

/** Gives the project's facts the version, as a change of a fact does. */
export async function setFactsVersion(
  querier: Database | Transaction,
  projectId: string,
  factsVersion: number,
): Promise<void> {
  await querier.update(projects).set({ factsVersion }).where(eq(projects.id, projectId));
}

/** A line of the project's scene with no translation: its id. */
export async function newLine(
  db: Database,
  project: LineProject,
  values: Partial<typeof lines.$inferInsert> = {},
): Promise<string> {
  const { projectId, sceneId, versionId } = project;
  const id = randomUUIDv7();
  await db.insert(lines).values({
    id,
    projectId,
    sceneId,
    position: 0,
    locator: 'locator',
    kind: 'narration',
    speakerState: 'none',
    source: 'source',
    sourceRevision: SOURCE_REVISION,
    canJoinNext: false,
    canBlank: false,
    appearedInVersionId: versionId,
    sourceChangedInVersionId: versionId,
    ...values,
  });
  return id;
}

/**
 * A model's write over the version `seq` of the line's translation; null: it saw none. A field
 * given takes the place of the write's own.
 */
export function modelWrite(
  { projectId, jobId }: LineProject,
  lineId: string,
  seq: number | null,
  values: Partial<TranslationWrite> = {},
): TranslationWrite {
  return {
    projectId,
    lineId,
    language: LANGUAGE,
    text: "a model's text",
    expected: { seq, sourceRevision: SOURCE_REVISION },
    source: {
      changedBy: 'model',
      modelId: MODEL_ID,
      jobId,
      factsVersion: MODELS_FACTS_VERSION,
    },
    ...values,
  };
}

/** The same write, made by the human. */
export function humanWrite(
  project: LineProject,
  authorId: string,
  lineId: string,
  seq: number | null,
  values: Partial<TranslationWrite> = {},
): TranslationWrite {
  const human = { text: "a human's text", source: { changedBy: 'human', authorId } } as const;
  return modelWrite(project, lineId, seq, { ...human, ...values });
}

/** The same write, made on the human's word, without his consent to replace a human's line. */
export function wordWrite(
  project: LineProject,
  authorId: string,
  lineId: string,
  seq: number | null,
): TranslationWrite {
  const { jobId } = project;
  const made = { authorId, modelId: MODEL_ID, jobId, factsVersion: WORDS_FACTS_VERSION };
  const source = { changedBy: 'on_human_word', ...made, replacesHumanLine: false } as const;
  return modelWrite(project, lineId, seq, { text: 'a text he asked for', source });
}

/** Gives the line the versions, numbered from 1 in their order, the last one its translation. */
export async function seedVersions(
  { db, userId }: Pick<TestDatabase, 'db' | 'userId'>,
  line: Pick<TranslationWrite, 'projectId' | 'lineId' | 'language'>,
  versions: readonly SeededVersion[],
): Promise<void> {
  for (const [index, seeded] of versions.entries()) {
    const seq = index + 1;
    const { changedBy, text = `seeded ${seq}`, sourceRevision = SOURCE_REVISION } = seeded;
    const authorId = changedBy === 'model' ? null : userId;
    const version = { ...line, text, sourceRevision };
    await db
      .insert(lineTranslationVersions)
      .values({ id: randomUUIDv7(), ...version, seq, changedBy, authorId });
    if (seq === versions.length) {
      await db
        .insert(lineTranslations)
        .values({ ...version, currentSeq: seq, lastChangedBy: changedBy });
    }
  }
}

/** Every row of the two tables that is of the line, in all its languages. */
export async function rowsOf(db: Database, lineId: string) {
  return {
    versions: await db
      .select()
      .from(lineTranslationVersions)
      .where(eq(lineTranslationVersions.lineId, lineId))
      .orderBy(asc(lineTranslationVersions.language), asc(lineTranslationVersions.seq)),
    translations: await db
      .select()
      .from(lineTranslations)
      .where(eq(lineTranslations.lineId, lineId))
      .orderBy(asc(lineTranslations.language)),
  };
}

/** The columns that say who made a version. */
function sourceColumns(source: VersionSource) {
  switch (source.changedBy) {
    case 'model': {
      const { changedBy, modelId, jobId } = source;
      return { changedBy, authorId: null, modelId, jobId };
    }
    case 'on_human_word': {
      const { changedBy, authorId, modelId, jobId } = source;
      return { changedBy, authorId, modelId, jobId };
    }
    case 'human': {
      const { changedBy, authorId } = source;
      return { changedBy, authorId, modelId: null, jobId: null };
    }
    default:
      return source satisfies never;
  }
}

/**
 * Checks that the line got the write as one more version under the number, that this version is
 * its translation, and that every other row of the line, its other language's too, is as before.
 * Both rows hold the facts version the source named, or the one the project had at a human's write.
 */
export function expectWritten(
  before: Rows,
  after: Rows,
  write: TranslationWrite,
  seq: number,
  projectsFactsVersion = FACTS_VERSION,
) {
  const { projectId, lineId, language, text, source } = write;
  const factsVersion = source.changedBy === 'human' ? projectsFactsVersion : source.factsVersion;
  const madeFrom = { sourceRevision: SOURCE_REVISION, factsVersion };
  const common = { projectId, lineId, language, text, ...madeFrom };
  const isEarlier = ({ id }: { id: string }) => before.versions.some((row) => row.id === id);
  const added = after.versions.filter((row) => !isEarlier(row));
  expect(added).toEqual([
    {
      ...common,
      id: expect.any(String),
      seq,
      ...sourceColumns(source),
      reason: null,
      createdAt: expect.any(Date),
    },
  ]);
  expect(after.versions.filter(isEarlier)).toEqual(before.versions);
  const isOfLanguage = (row: { language: string }) => row.language === language;
  expect(after.translations.filter(isOfLanguage)).toEqual([
    {
      ...common,
      currentSeq: seq,
      lastChangedBy: source.changedBy,
      updatedAt: added[0]?.createdAt,
    },
  ]);
  const isOfAnother = (row: { language: string }) => !isOfLanguage(row);
  expect(after.translations.filter(isOfAnother)).toEqual(before.translations.filter(isOfAnother));
}
