import { afterEach, describe, expect, test } from 'vitest';
import { readerAnswer } from '../../tools/reader-answer.ts';
import type { EarlierLastChange } from '../../types/earlier.ts';
import { FIRST_PROJECT, SERVICE_MARKER } from '../earlier-file.ts';
import { bytesOfFile, closeOpenedFiles } from '../opened-file.ts';
import { DESCRIBED_WINDOWS, windowsWritten } from '../project-rows.ts';

afterEach(closeOpenedFiles);

async function readFrom(change: string) {
  const answer = readerAnswer(await bytesOfFile(change), FIRST_PROJECT);
  if (answer.kind === 'refused') {
    throw new Error(`the project was not read: ${answer.reason}: ${answer.detail}`);
  }
  expect(JSON.stringify(answer)).not.toContain(SERVICE_MARKER);
  return answer;
}

async function refusalOf(change: string, projectId = FIRST_PROJECT) {
  const answer = readerAnswer(await bytesOfFile(change), projectId);
  if (answer.kind === 'read') {
    throw new Error('the project was read, and a refusal was expected');
  }
  expect(answer.detail).not.toContain(SERVICE_MARKER);
  return answer;
}

// Thirteen lines, and in each its newest entry is of another making than in the others.
const LINES = [
  ['human', `('user', null, null, 'A')`],
  [
    'human-back',
    `('user', null, null, 'A'), ('assistant', null, 'assistant #1', 'B'),
     ('assistant', null, 'undo #1', 'A')`,
  ],
  ['joined', `('user', null, 'merge', 'A')`],
  ['check', `('qa', null, 'length', 'A')`],
  ['conflict', `('translator', null, 'conflict: job', 'A')`],
  ['assistant', `('assistant', null, 'assistant #2', 'A')`],
  ['replaced', `('bulk', null, 'replace: a → b', 'A')`],
  ['instructed', `('bulk', 8, 'instruction: 짧게', 'A')`],
  ['by-run', `('bulk', 7, 'instruction: короче', 'A')`],
  [
    'model-back',
    `('translator', 8, null, 'A'), ('assistant', null, 'assistant #3', 'B'),
     ('assistant', null, 'undo #3', 'A')`,
  ],
  [
    'word-back',
    `('qa', null, 'length', 'A'), ('assistant', null, 'assistant #4', 'B'),
     ('assistant', null, 'undo #4', 'A')`,
  ],
  ['checked', `('qa', 8, 'length', 'A')`],
  ['typography', `('typography', 8, null, 'A')`],
] as const;

const EVERY_MAKING = LINES.map(
  ([uid, entries]) => `
    insert into app_lines (uid, project_id, scene_id, ord, locator, kind, source, source_hash,
        tokens, translation, stale, flags, updated_at)
      values ('${uid}', '${FIRST_PROJECT}', 's2', 5, 'b', 'dialogue', 'あ', 'h', '[]', 'A', '[]',
        '[]', 5000);
    with entry(origin, job, reason, text) as (values ${entries})
      insert into app_line_revisions (line_uid, origin, job_id, reason, text, created_at)
        select '${uid}', origin, job, reason, text, 5000 from entry;`,
).join('');

const EDGE_OF_A_GONE_SCENE = `
  insert into app_scene_edges (project_id, from_key, to_key, kind, confidence, source, confirmed)
    values ('${FIRST_PROJECT}', 'start', 'gone', 'jump', 'certain', 'user', 1);`;

/** Lines whose newest entry is of one of the origins, as counted in the file. */
function linesLastBy(changes: EarlierLastChange[], origins: string[], hasJob?: number): number {
  return changes
    .filter((change) => origins.includes(change.origin))
    .filter((change) => hasJob === undefined || change.hasJob === hasJob)
    .reduce((sum, change) => sum + change.lines, 0);
}

describe('a project read', () => {
  test('has what the mapping made and what the file counts, and they agree', async () => {
    const run = `update app_jobs set basis = '{"fit":"run"}' where id = 7;`;
    const change = DESCRIBED_WINDOWS + run + EVERY_MAKING + EDGE_OF_A_GONE_SCENE;
    const { bundle, counts, mapped } = await readFrom(change);
    expect(mapped).toEqual({
      human: 3,
      acceptedProposal: 2,
      otherOnHumanWord: 5,
      userLastOnWord: 1,
      putBackInDoubt: 0,
      madeByRun: 1,
      undoneToModel: 1,
      undoneToHuman: 1,
      approvedWithModelMark: 1,
      placesFromWindows: 2,
      placesFromLineKind: 0,
      linesWithoutWindow: 0,
      windowsWithoutLines: 0,
      edgesOfMissingScenes: 1,
      edgesWithLineGone: 0,
      edgeAnswers: { confirmed: 0, rejected: 0, notKnown: 1 },
      modelUnknown: 6,
      // The job that gave the instruction has no basis.
      jobGone: 1,
      undoneToUnknown: 0,
      entryScene: 'named',
    });
    const last = counts.lastChangeByOrigin;
    const { userLastOnWord, undoneToHuman } = mapped;
    expect(mapped.human - undoneToHuman).toBe(linesLastBy(last, ['user']) - userLastOnWord);
    expect(mapped.acceptedProposal).toBe(linesLastBy(last, ['qa', 'translator'], 0));
    const onWord = mapped.otherOnHumanWord - userLastOnWord;
    const byModel = mapped.madeByRun + mapped.undoneToModel;
    expect(onWord + byModel + undoneToHuman).toBe(linesLastBy(last, ['assistant', 'bulk']));

    const { lines, versions, places } = bundle;
    expect(lines).toHaveLength(counts.lines);
    expect(lines.filter((line) => line.translation !== null)).toHaveLength(counts.translations);
    expect(lines.filter((line) => line.notTranslatedReason)).toHaveLength(counts.skippedLines);
    expect(versions).toHaveLength(counts.versions);
    expect(bundle.scenes).toHaveLength(counts.scenes);
    expect(bundle.edges).toHaveLength(counts.edges - mapped.edgesOfMissingScenes);
    expect(places.filter((place) => place.origin === 'adapter')).toHaveLength(counts.windows);
    expect(mapped.placesFromWindows).toBe(counts.windows);
  });

  test('has its languages in the form the schema gives them', async () => {
    const odd = `update app_projects set source_lang = 'EN-us', target_lang = 'iw';`;
    const { bundle } = await readFrom(DESCRIBED_WINDOWS + odd);
    expect(bundle.project).toMatchObject({ sourceLanguage: 'en-US', targetLanguage: 'he' });
  });
});

describe('a project refused', () => {
  test('is told by its reason when the file does not hold it', async () => {
    const refusal = await refusalOf(DESCRIBED_WINDOWS, 'no-such-project');
    expect(refusal.reason).toBe('no_project');
  });

  test('is told as the opening tells it when the bytes are no such file', async () => {
    const refusal = await refusalOf('drop table app_translation_memory');
    expect(refusal.reason).toBe('not_this_format');
    expect(refusal.detail).toContain('SQLite error 1: no such table: app_translation_memory');
  });

  test("names the adapter's column when its text is no JSON, and not a failed count", async () => {
    const refusal = await refusalOf(`update app_adapter_versions set manifest = '{секрет'`);
    expect(refusal.reason).toBe('not_this_format');
    expect(refusal.detail).toContain('the column manifest of the table app_adapter_versions');
    expect(refusal.detail).not.toContain('секрет');
  });

  test("tells a query that failed, with SQLite's own number", async () => {
    const refusal = await refusalOf(`update app_projects set settings = '{секрет'`);
    expect(refusal).toEqual({
      kind: 'refused',
      reason: 'reader_failed',
      detail: 'the project could not be read: SQLite error 1: malformed JSON',
    });
  });

  test('names a field of a window the bundle does not know', async () => {
    const long = `глубина${'я'.repeat(100)}`;
    const refusal = await refusalOf(windowsWritten(`"${long}": "секрет",`));
    expect(refusal.reason).toBe('bundle_refused');
    expect(refusal.detail).toMatch(/places\.0\.window \(unrecognized_keys глубиная+…\)/);
    expect(refusal.detail).not.toContain(long);
    expect(refusal.detail).not.toContain('секрет');
  });

  test('lists the first twenty places the bundle does not take, and counts the rest', async () => {
    const many = `
      with recursive n(i) as (select 1 union all select i + 1 from n where i < 25)
        insert into app_scenes (id, project_id, key, file, ord)
          select 'n' || i, '${FIRST_PROJECT}', 'scene-' || i, '', 10 + i from n;`;
    const refusal = await refusalOf(DESCRIBED_WINDOWS + many);
    expect(refusal.reason).toBe('bundle_refused');
    expect(refusal.detail.match(/scenes\.\d+\.file \(too_small\)/g)).toHaveLength(20);
    expect(refusal.detail).toMatch(/ and 5 more$/);
  });
});
