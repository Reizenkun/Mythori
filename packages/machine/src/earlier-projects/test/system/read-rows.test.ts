import { readdirSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { removeTemporaryFolders, temporaryFolder } from '../../../test-temporary-folder/index.ts';
import { readGuarded } from '../../system/guarded-file.ts';
import { countRows, formatProblem, listProjects, readRows } from '../../system/read-rows.ts';
import {
  buildEarlierFile,
  changeFile,
  FIRST_PROJECT,
  hideServicesBehindScenes,
  SECOND_PROJECT,
  SERVICE_MARKER,
  SERVICES_TABLE,
} from '../earlier-file.ts';

const IS_WINDOWS = process.platform === 'win32';

// Signs an address gives a meaning of its own, a space and letters of three scripts. A name on
// Windows cannot hold a question mark.
const HARD_NAME = `a b#c%20d${IS_WINDOWS ? '' : '?mode=rwc'} αβγ жзи 字`;

const FIRST = {
  id: FIRST_PROJECT,
  name: 'First',
  sourceLang: 'ja',
  targetLang: 'ru',
  createdAt: 1000,
};
const SECOND = {
  id: SECOND_PROJECT,
  name: 'Second',
  sourceLang: 'en',
  targetLang: 'de',
  createdAt: 2000,
};

afterEach(removeTemporaryFolders);

async function builtFile(): Promise<string> {
  const file = join(await temporaryFolder(), 'copy.db');
  buildEarlierFile(file);
  return file;
}

function messageOf(work: () => unknown): string {
  try {
    work();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('the work did not fail');
}

describe('readRows', () => {
  test('gives the project, its adapter in use, its scenes and its edges, and no other project', async () => {
    const rows = readRows(await builtFile(), FIRST_PROJECT);
    expect(rows.project).toEqual(FIRST);
    expect(rows.adapterManifest).toBe('{"windows":{"b":{}}}');
    expect(rows.scenes).toEqual([
      { id: 's1', key: 'start', file: 'a.txt', title: 'Opening', generatedTitle: null, ord: 0 },
      { id: 's2', key: 'end', file: null, title: null, generatedTitle: 'The door', ord: 1 },
    ]);
    expect(rows.edges).toEqual([
      {
        id: 1,
        fromKey: 'start',
        toKey: 'end',
        kind: 'jump',
        confidence: 'certain',
        viaLineUid: null,
        condition: null,
        source: 'extractor',
        confirmed: 0,
      },
      {
        id: 3,
        fromKey: 'end',
        toKey: 'start',
        kind: 'choice',
        confidence: 'inferred',
        viaLineUid: 'l3',
        condition: 'has_key',
        source: 'user',
        confirmed: 1,
      },
    ]);
  });

  test('gives each line as the file stores it, in the order of its scene', async () => {
    const { lines } = readRows(await builtFile(), FIRST_PROJECT);
    const bare = {
      speakerId: null,
      speakerDisplay: null,
      voice: null,
      label: null,
      cmdSig: '',
      tokens: '[]',
      mergeableWithNext: 0,
      barrierAfter: null,
      canBlank: 0,
      maxBytes: null,
      translation: null,
      stale: '[]',
    };
    expect(lines).toEqual([
      {
        uid: 'l1',
        sceneId: 's1',
        ord: 0,
        locator: 'a:1',
        kind: 'dialogue',
        speakerId: 'Ann',
        speakerDisplay: '???',
        voice: 'ann_001',
        label: 'intro',
        cmdSig: 'face',
        source: 'Hello{n}there',
        tokens: '["{n}"]',
        mergeableWithNext: 1,
        barrierAfter: 'wait',
        canBlank: 1,
        maxBytes: 40,
        translation: 'Hallo',
        phase: 'translated',
        stale: '[]',
      },
      {
        ...bare,
        uid: 'l2',
        sceneId: 's1',
        ord: 1,
        locator: 'a:2',
        kind: 'narration',
        source: 'Rain.',
        translation: 'Regen.',
        phase: 'qa_done',
        stale: '["source"]',
      },
      {
        ...bare,
        uid: 'l3',
        sceneId: 's2',
        ord: 0,
        locator: 'a:3',
        kind: 'choice',
        source: 'Open it',
        phase: 'skipped',
      },
    ]);
  });

  test('gives the history in the order it was written, with the jobs and attempts still there', async () => {
    const rows = readRows(await builtFile(), FIRST_PROJECT);
    expect(rows.revisions).toEqual([
      {
        id: 1,
        lineUid: 'l1',
        text: 'Hi',
        origin: 'translator',
        jobId: 7,
        attemptId: 'try-7',
        reason: null,
        createdAt: 4000,
      },
      {
        id: 3,
        lineUid: 'l1',
        text: 'Hallo',
        origin: 'user',
        jobId: null,
        attemptId: null,
        reason: 'review: edit',
        createdAt: 4000,
      },
      {
        id: 4,
        lineUid: 'l2',
        text: 'Regen.',
        origin: 'translator',
        jobId: 5,
        attemptId: 'try-5',
        reason: null,
        createdAt: 3500,
      },
    ]);
    // Job 8 is the project's, but no entry names it; job 5 is named and gone.
    expect(rows.jobs).toEqual([{ id: 7, basis: '{"propose":"length"}' }]);
    expect(rows.attempts).toEqual([{ attemptId: 'try-7', model: 'model-a' }]);
  });

  test('gives no adapter for a project that uses none', async () => {
    const rows = readRows(await builtFile(), SECOND_PROJECT);
    expect(rows.project).toEqual(SECOND);
    expect(rows.adapterManifest).toBeNull();
  });

  test('gives no project and no row for an id the file does not hold', async () => {
    expect(readRows(await builtFile(), 'nobody')).toEqual({
      project: null,
      adapterManifest: null,
      scenes: [],
      edges: [],
      lines: [],
      revisions: [],
      jobs: [],
      attempts: [],
    });
  });

  test('reads a file whose path holds signs of an address and letters of other scripts', async () => {
    const folder = join(await temporaryFolder(), HARD_NAME);
    await mkdir(folder);
    const file = join(folder, 'copy.db');
    buildEarlierFile(file);
    expect(listProjects(file)).toEqual([FIRST, SECOND]);
  });
});

test('listProjects gives every project, the oldest first', async () => {
  expect(listProjects(await builtFile())).toEqual([FIRST, SECOND]);
});

describe('countRows', () => {
  test('counts what one project holds and what stays in the file', async () => {
    expect(countRows(await builtFile(), FIRST_PROJECT)).toEqual({
      scenes: 2,
      edges: 2,
      speakers: 1,
      lines: 3,
      skippedLines: 1,
      translations: 2,
      versions: 3,
      notCarried: {
        jobs: 2,
        proposals: 2,
        runEvents: 1,
        stepSettings: 3,
        builtLines: 1,
        sceneRoutes: 1,
        memoryEntries: 1,
      },
    });
  });

  test('counts nothing of a project the file does not hold', async () => {
    const counts = countRows(await builtFile(), 'nobody');
    expect(counts).toMatchObject({ scenes: 0, lines: 0, versions: 0, notCarried: { jobs: 0 } });
  });
});

describe('formatProblem', () => {
  test('finds none in a file of the earlier generation', async () => {
    expect(formatProblem(await builtFile())).toBeNull();
  });

  test('names a table that is missing', async () => {
    const file = await builtFile();
    changeFile(file, 'drop table app_translation_memory');
    expect(formatProblem(file)).toBe('no such table: app_translation_memory');
  });

  test('names a column that is missing', async () => {
    const file = await builtFile();
    changeFile(file, 'alter table app_scenes drop column generated_title');
    expect(formatProblem(file)).toBe('no such column: generated_title');
  });
});

describe('the table of model services', () => {
  const REFUSED_READS = [
    { name: 'a column of it', query: `select api_key from ${SERVICES_TABLE}` },
    { name: 'the number of its rows', query: `select count(*) from ${SERVICES_TABLE}` },
    {
      name: 'a join with it',
      query: `select p.name from app_step_profiles s join ${SERVICES_TABLE} p on p.id = s.provider_id`,
    },
    { name: 'the list of the tables', query: 'select sql from sqlite_master' },
  ];

  test.each(REFUSED_READS)('refuses $name', async ({ query }) => {
    const file = await builtFile();
    const message = messageOf(() => readGuarded(file, (database) => database.prepare(query).all()));
    expect(message).toMatch(/prohibited|not authorized/);
    expect(message).not.toContain(SERVICE_MARKER);
  });

  test('is not reached through a view that has the name of an allowed table', async () => {
    const file = await builtFile();
    hideServicesBehindScenes(file);
    const refusal = `access to ${SERVICES_TABLE}.`;
    expect(formatProblem(file)).toContain(refusal);
    const messages = [
      messageOf(() => readRows(file, FIRST_PROJECT)),
      messageOf(() => countRows(file, FIRST_PROJECT)),
    ];
    for (const message of messages) {
      expect(message).toContain(refusal);
      expect(message).not.toContain(SERVICE_MARKER);
    }
  });

  test('gives nothing to any answer', async () => {
    const file = await builtFile();
    // The marker does stand in the file, so its absence below says something.
    expect((await readFile(file)).includes(SERVICE_MARKER)).toBe(true);
    const answers = [
      listProjects(file),
      readRows(file, FIRST_PROJECT),
      readRows(file, SECOND_PROJECT),
      countRows(file, FIRST_PROJECT),
    ];
    expect(JSON.stringify(answers)).not.toContain(SERVICE_MARKER);
  });
});

describe('readGuarded', () => {
  const REFUSED_ACTIONS = [
    { name: 'a change of a row', statement: `update app_projects set name = 'x'` },
    { name: 'a new table', statement: 'create table added (id integer)' },
    { name: 'a setting of the file', statement: 'pragma journal_mode = delete' },
    { name: 'another file', statement: `attach database ':memory:' as other` },
  ];

  test.each(REFUSED_ACTIONS)('refuses $name', async ({ statement }) => {
    const file = await builtFile();
    const message = messageOf(() => readGuarded(file, (database) => database.exec(statement)));
    expect(message).toBe('not authorized');
  });

  test('makes no file beside the one it reads, neither while it reads nor after', async () => {
    const folder = await temporaryFolder();
    const file = join(folder, 'copy.db');
    buildEarlierFile(file);
    const namesWhileOpen = readGuarded(file, (database) => {
      database.prepare('select count(*) from app_lines').get();
      return readdirSync(folder);
    });
    expect(namesWhileOpen).toEqual(['copy.db']);
    readRows(file, FIRST_PROJECT);
    expect(readdirSync(folder)).toEqual(['copy.db']);
  });
});
