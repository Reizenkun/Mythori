import { afterEach, describe, expect, test } from 'vitest';
import { countRows, listProjects, readRows } from '../../store/read-rows.ts';
import { FIRST_PROJECT, SECOND_PROJECT } from '../earlier-file.ts';
import { closeOpenedFiles, messageOf, openedFile } from '../opened-file.ts';

const FIRST = {
  id: FIRST_PROJECT,
  name: 'First',
  sourceLang: 'ja',
  targetLang: 'ru',
  createdAt: 1000,
  graphEntry: 'start',
};
const SECOND = {
  id: SECOND_PROJECT,
  name: 'Second',
  sourceLang: 'en',
  targetLang: 'de',
  createdAt: 2000,
  graphEntry: null,
};

afterEach(closeOpenedFiles);

describe('readRows', () => {
  test('gives the project, its adapter in use, its scenes and its edges, and no other project', async () => {
    const rows = readRows(await openedFile(), FIRST_PROJECT);
    expect(rows.project).toEqual(FIRST);
    expect(rows.adapterManifest).toBe('{"windows":{"talk":{},"menu":{}}}');
    expect(rows.scenes).toEqual([
      { id: 's1', key: 'start', file: 'a.txt', title: 'Opening', generatedTitle: null, ord: 0 },
      { id: 's2', key: 'end', file: null, title: null, generatedTitle: 'The door', ord: 1 },
    ]);
    const plain = { viaLineUid: null, condition: null, source: 'extractor', confirmed: 1 };
    expect(rows.edges).toEqual([
      { ...plain, id: 1, fromKey: 'start', toKey: 'end', kind: 'jump', confidence: 'certain' },
      {
        id: 3,
        fromKey: 'end',
        toKey: 'start',
        kind: 'choice',
        confidence: 'inferred',
        viaLineUid: 'l3',
        condition: 'has_key',
        source: 'user',
        confirmed: 0,
      },
    ]);
  });

  test('gives each line as the file stores it, in the order of its scene', async () => {
    const { lines } = readRows(await openedFile(), FIRST_PROJECT);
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
      review: 'none',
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
        barrierAfter: 'voice',
        canBlank: 1,
        maxBytes: 40,
        translation: 'Hallo',
        phase: 'translated',
        review: 'none',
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
        review: 'approved',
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
    const rows = readRows(await openedFile(), FIRST_PROJECT);
    const byJob = { origin: 'translator', reason: null };
    const byHand = { jobId: null, attemptId: null };
    expect(rows.revisions).toEqual([
      { ...byJob, id: 1, lineUid: 'l1', text: 'Hi', jobId: 7, attemptId: 'try-7', createdAt: 4000 },
      {
        ...byHand,
        id: 3,
        lineUid: 'l1',
        text: 'Hallo',
        origin: 'user',
        reason: 'review: edit',
        createdAt: 4000,
      },
      {
        ...byHand,
        id: 4,
        lineUid: 'l2',
        text: 'Rain',
        origin: 'bulk',
        reason: 'replace: a',
        createdAt: 3500,
      },
      {
        ...byJob,
        id: 5,
        lineUid: 'l2',
        text: 'Regen.',
        jobId: 5,
        attemptId: 'try-5',
        createdAt: 3400,
      },
    ]);
    // Job 8 is the project's, but no entry names it; job 5 is named and gone.
    expect(rows.jobs).toEqual([{ id: 7, basis: '{"propose":"length"}' }]);
    expect(rows.attempts).toEqual([{ attemptId: 'try-7', model: 'model-a' }]);
  });

  test('gives the characters by their ids and the terms in the order they were written', async () => {
    const { characters, glossary } = readRows(await openedFile(), FIRST_PROJECT);
    expect(characters).toEqual([
      {
        rowNumber: 3,
        id: 'Ann',
        aliases: '["Ann","???"]',
        nameTarget: 'Anna',
        gender: 'f',
        profile: '{"speechStyle":"Short."}',
        lockedFields: '["speechStyle"]',
      },
      {
        rowNumber: 1,
        id: 'Bea',
        aliases: '[]',
        nameTarget: null,
        gender: null,
        profile: '{}',
        lockedFields: '[]',
      },
    ]);
    expect(glossary).toEqual([
      {
        id: 1,
        source: 'lighthouse',
        target: 'Leuchtturm',
        forbidden: '[]',
        note: 'one word',
        locked: 1,
        kind: null,
      },
      {
        id: 3,
        source: 'harbour',
        target: 'Hafen',
        forbidden: '["Port"]',
        note: 'where ships are',
        locked: 0,
        kind: 'place',
      },
    ]);
  });

  test('gives the forms of address by who speaks, then by whom they are towards', async () => {
    const { addresses } = readRows(await openedFile(), FIRST_PROJECT);
    expect(addresses).toEqual([
      { speaker: 'Ann', toward: '', form: 'du', origin: 'model', quote: 'Hello{n}there' },
      { speaker: 'Ann', toward: 'Bea', form: 'Sie', origin: 'user', quote: null },
      { speaker: 'kind:choice', toward: '', form: 'du', origin: 'translation', quote: null },
    ]);
  });

  test('gives no adapter for a project that uses none', async () => {
    const rows = readRows(await openedFile(), SECOND_PROJECT);
    expect(rows.project).toEqual(SECOND);
    expect(rows.adapterManifest).toBeNull();
  });

  test('gives no project and no row for an id the file does not hold', async () => {
    expect(readRows(await openedFile(), 'nobody')).toEqual({
      project: null,
      adapterManifest: null,
      scenes: [],
      edges: [],
      lines: [],
      revisions: [],
      jobs: [],
      attempts: [],
      characters: [],
      glossary: [],
      addresses: [],
    });
  });

  // What the old settings may hold in this place: a text is expected, and nothing vouches for it.
  const ENTRIES = [
    { settings: '{"graphEntry":"end"}', graphEntry: 'end' },
    { settings: '{"graphEntry":null}', graphEntry: null },
    { settings: '{"graphEntry":7}', graphEntry: 7 },
    { settings: '{"other":"end"}', graphEntry: null },
  ];

  test.each(ENTRIES)('gives the entry scene of the settings $settings as it is', async (row) => {
    const database = await openedFile(`update app_projects set settings = '${row.settings}'`);
    expect(readRows(database, FIRST_PROJECT).project?.graphEntry).toBe(row.graphEntry);
  });

  test('says nothing of the settings when they are not JSON', async () => {
    const database = await openedFile(`update app_projects set settings = '{"a private text'`);
    expect(messageOf(() => readRows(database, FIRST_PROJECT))).toBe('malformed JSON');
  });
});

test('listProjects gives every project, the oldest first', async () => {
  expect(listProjects(await openedFile())).toEqual([FIRST, SECOND]);
});

describe('countRows', () => {
  const NOTHING = {
    scenes: 0,
    edges: 0,
    speakers: 0,
    lines: 0,
    skippedLines: 0,
    translations: 0,
    versions: 0,
    windows: 0,
    characters: 0,
    terms: 0,
    lastChangeByOrigin: [],
    notCarried: {
      jobs: 0,
      proposals: 0,
      runEvents: 0,
      stepSettings: 0,
      builtLines: 0,
      sceneRoutes: 0,
      memoryEntries: 0,
      mergedLines: 0,
      mergeGroups: 0,
      measuredWindows: 0,
      addressForms: 0,
      addressFormsByHuman: 0,
      styleGuides: 0,
      linesOutOfDate: 0,
      linesNeedingAttention: 0,
    },
  };

  test('counts what one project holds and what stays in the file', async () => {
    const database = await openedFile(
      `update app_lines set phase = 'merged' where uid in ('l2', 'x1')`,
    );
    expect(countRows(database, FIRST_PROJECT)).toEqual({
      scenes: 2,
      edges: 2,
      speakers: 1,
      lines: 3,
      skippedLines: 1,
      translations: 2,
      versions: 4,
      windows: 2,
      characters: 2,
      terms: 2,
      // By the largest id of each line: by the time, the second line's would be the bulk change.
      lastChangeByOrigin: [
        { origin: 'translator', hasJob: 1, lines: 1 },
        { origin: 'user', hasJob: 0, lines: 1 },
      ],
      notCarried: {
        jobs: 2,
        proposals: 2,
        runEvents: 1,
        stepSettings: 3,
        builtLines: 1,
        sceneRoutes: 1,
        memoryEntries: 1,
        mergedLines: 1,
        mergeGroups: 2,
        measuredWindows: 1,
        addressForms: 3,
        addressFormsByHuman: 1,
        styleGuides: 1,
        linesOutOfDate: 0,
        linesNeedingAttention: 0,
      },
    });
  });

  test('counts the lines of one origin apart by whether their newest entry names a job', async () => {
    const database = await openedFile(
      `insert into app_line_revisions (line_uid, text, origin, job_id, created_at) values
        ('l1', 'a', 'bulk', 7, 1), ('l2', 'b', 'bulk', null, 1), ('l3', 'c', 'bulk', null, 1)`,
    );
    expect(countRows(database, FIRST_PROJECT).lastChangeByOrigin).toEqual([
      { origin: 'bulk', hasJob: 0, lines: 2 },
      { origin: 'bulk', hasJob: 1, lines: 1 },
    ]);
  });

  test('counts the lines marked as out of date but by a changed original, and those left for a human', async () => {
    const database = await openedFile(
      `update app_lines set stale = '["analysis"]' where uid in ('l1', 'x1');
       update app_lines set stale = '["source","character"]' where uid = 'l3';
       update app_lines set phase = 'needs_attention' where uid in ('l2', 'x1');`,
    );
    const { notCarried } = countRows(database, FIRST_PROJECT);
    expect(notCarried).toMatchObject({ linesOutOfDate: 2, linesNeedingAttention: 1 });
  });

  const NO_STYLE_GUIDE = ['{}', '{"styleGuide":null}', '{"styleGuide":" \\n\\t"}'];

  test.each(NO_STYLE_GUIDE)('counts no style guide in the settings %s', async (settings) => {
    const database = await openedFile(`update app_projects set settings = '${settings}'`);
    expect(countRows(database, FIRST_PROJECT).notCarried.styleGuides).toBe(0);
  });

  test('counts no window for a project that uses no adapter', async () => {
    expect(countRows(await openedFile(), SECOND_PROJECT).windows).toBe(0);
  });

  test('counts nothing of a project the file does not hold', async () => {
    expect(countRows(await openedFile(), 'nobody')).toEqual(NOTHING);
  });

  test('counts nothing of what a removed project left behind', async () => {
    const database = await openedFile(
      `insert into app_jobs (project_id, kind, scope, status, created_at)
         values ('removed', 'translate', 's', 'done', 1);
       insert into app_run_events (channel, type, payload, created_at)
         values ('project:removed', 'log', '{}', 1);
       insert into app_step_profiles (scope, step, params) values ('removed', 'qa', '{}');
       insert into app_translation_memory (project_id, source_hash, source, translation, created_at)
         values ('removed', 'h', 'a', 'b', 1);`,
    );
    expect(countRows(database, 'removed')).toEqual(NOTHING);
  });
});
