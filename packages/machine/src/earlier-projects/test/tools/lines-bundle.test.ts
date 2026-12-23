import { linesBundle } from '@mythori/shared/contract/project-bundle.ts';
import { describe, expect, test } from 'vitest';
import { linesBundleOf } from '../../tools/lines-bundle.ts';
import type { EarlierRows } from '../../types/earlier.ts';
import { edgeRow, entryRow, lineRow, projectRows, refusalFrom, sceneRow } from '../project-rows.ts';

const NO_JOB = { jobId: null, attemptId: null };
const HUMAN = { origin: 'user', ...NO_JOB };

/** The bundle as its own schema takes it, so no test holds a bundle the import would refuse. */
function mappedFrom(change: Partial<EarlierRows>) {
  const { bundle, mapped } = linesBundleOf(projectRows(change));
  return { bundle: linesBundle.parse(bundle), mapped };
}

const FULL_LINE = lineRow({
  uid: 'l2',
  sceneId: 's2',
  locator: 'б:2',
  kind: 'choice',
  speakerId: '등대지기',
  speakerDisplay: '？？？',
  voice: 'v_01',
  label: 'intro',
  cmdSig: 'face',
  source: 'こんにちは{n}',
  tokens: '["{n}"]',
  mergeableWithNext: 1,
  barrierAfter: 'voice',
  canBlank: 1,
  maxBytes: 40,
  translation: 'Привет{n}',
});

const FULL: Partial<EarlierRows> = {
  adapterManifest:
    '{"windows":{"menu":{"kinds":["choice"],"widthPx":600,"maxLines":3,"source":"x"}}}',
  scenes: [
    sceneRow({ title: '港の朝' }),
    sceneRow({ id: 's2', key: 'конец', file: null, generatedTitle: '문', ord: 1 }),
  ],
  edges: [
    edgeRow({ id: 11, toKey: 'конец', kind: 'choice', viaLineUid: 'l2', condition: 'seen' }),
    edgeRow({ id: 12, confidence: 'inferred', source: 'user', confirmed: 1 }),
  ],
  lines: [lineRow({ phase: 'skipped' }), FULL_LINE],
  revisions: [
    entryRow({ id: 3, lineUid: 'l2', text: 'Здравствуй{n}', createdAt: 4000 }),
    entryRow({ id: 4, lineUid: 'l2', text: 'Привет{n}', ...HUMAN, createdAt: 3000 }),
  ],
};

describe('the bundle', () => {
  test('names the project with its time, its languages and the language of its notes', () => {
    const { bundle } = mappedFrom({});
    expect(bundle.format).toBe(1);
    expect(bundle.mark).toBe('p1:1000');
    expect(bundle.project).toEqual({
      name: '등대',
      kind: 'game_extraction',
      sourceLanguage: 'ja',
      targetLanguage: 'ru',
      notesLanguage: 'ru',
      createdAt: 1000,
    });
  });

  test('has the scenes in their order and the edges by their old ids', () => {
    const { bundle } = mappedFrom(FULL);
    expect(bundle.scenes).toEqual([
      { key: 'start', file: 'a.txt', title: '港の朝', givenTitle: null },
      { key: 'конец', file: null, title: null, givenTitle: '문' },
    ]);
    expect(bundle.edges).toEqual([
      {
        key: '11',
        from: 'start',
        to: 'конец',
        kind: 'choice',
        confidence: 'certain',
        viaLineKey: 'l2',
        condition: 'seen',
        origin: 'adapter',
        isConfirmed: false,
      },
      {
        key: '12',
        from: 'start',
        to: 'start',
        kind: 'jump',
        confidence: 'inferred',
        viaLineKey: null,
        condition: null,
        origin: 'human',
        isConfirmed: true,
      },
    ]);
  });

  test('has each line with its scene, its place and every field of its own', () => {
    const { bundle } = mappedFrom(FULL);
    expect(bundle.lines).toEqual([
      {
        key: 'l1',
        sceneKey: 'start',
        file: 'a.txt',
        locator: 'a:1',
        kind: 'dialogue',
        place: 'dialogue',
        speaker: null,
        speakerDisplay: null,
        source: '雨だ。',
        tokens: [],
        voice: null,
        label: null,
        commandSignature: '',
        canJoinNext: false,
        barrierAfter: null,
        canBlank: false,
        maxBytes: null,
        notTranslatedReason: 'key',
        translation: null,
      },
      {
        key: 'l2',
        sceneKey: 'конец',
        file: null,
        locator: 'б:2',
        kind: 'choice',
        place: 'menu',
        speaker: '등대지기',
        speakerDisplay: '？？？',
        source: 'こんにちは{n}',
        tokens: ['{n}'],
        voice: 'v_01',
        label: 'intro',
        commandSignature: 'face',
        canJoinNext: true,
        barrierAfter: 'voice',
        canBlank: true,
        maxBytes: 40,
        notTranslatedReason: null,
        translation: 'Привет{n}',
      },
    ]);
  });

  test('has a version for each entry, the newest by its id and not by its time', () => {
    const { bundle, mapped } = mappedFrom(FULL);
    expect(bundle.versions).toEqual([
      {
        key: '3',
        lineKey: 'l2',
        text: 'Здравствуй{n}',
        changedBy: 'model',
        modelId: 'model-a',
        reason: null,
        isByCurrentOriginal: null,
        createdAt: 4000,
      },
      {
        key: '4',
        lineKey: 'l2',
        text: 'Привет{n}',
        changedBy: 'human',
        modelId: null,
        reason: null,
        isByCurrentOriginal: true,
        createdAt: 3000,
      },
    ]);
    expect(mapped.human).toBe(1);
  });

  test('keeps the order of the ids where two entries share a time', () => {
    const revisions = [entryRow({ id: 1, text: 'Α', ...HUMAN }), entryRow({ id: 2, text: 'Β' })];
    const { bundle, mapped } = mappedFrom({ lines: [lineRow({ translation: 'Β' })], revisions });
    expect(bundle.versions.map((version) => version.text)).toEqual(['Α', 'Β']);
    expect(mapped.human).toBe(0);
  });

  test('does not say that a text is by the original a line has now once that has changed', () => {
    const stale = '["term:4","source"]';
    const lines = [lineRow({ translation: 'Дождь.', stale })];
    const changed = mappedFrom({ lines, revisions: [entryRow()] });
    expect(changed.bundle.versions[0]?.isByCurrentOriginal).toBeNull();
    const other = mappedFrom({
      lines: [lineRow({ translation: 'Дождь.', stale: '["term:4"]' })],
      revisions: [entryRow()],
    });
    expect(other.bundle.versions[0]?.isByCurrentOriginal).toBe(true);
  });
});

describe('the scene the game starts at', () => {
  const ENTRIES = [
    { graphEntry: 'конец', entrySceneKey: 'конец', entryScene: 'named' },
    { graphEntry: null, entrySceneKey: null, entryScene: 'not_named' },
    { graphEntry: '끝', entrySceneKey: null, entryScene: 'no_such_scene' },
    { graphEntry: 5, entrySceneKey: null, entryScene: 'no_such_scene' },
  ];

  test.each(ENTRIES)('is $entryScene for $graphEntry', (row) => {
    const { project } = projectRows();
    if (project === null) {
      throw new Error('the rows have no project');
    }
    const { graphEntry } = row;
    const { bundle, mapped } = mappedFrom({ ...FULL, project: { ...project, graphEntry } });
    expect(bundle.entrySceneKey).toBe(row.entrySceneKey);
    expect(mapped.entryScene).toBe(row.entryScene);
  });
});

test('counts the approved lines whose text is still marked as a model made it', () => {
  const approved = { translation: 'Дождь.', review: 'approved' };
  const lines = [
    lineRow({ ...approved, uid: 'by-model' }),
    lineRow({ ...approved, uid: 'job-gone' }),
    lineRow({ ...approved, uid: 'by-human' }),
    lineRow({ ...approved, uid: 'not-approved', review: 'none' }),
    lineRow({ uid: 'untranslated', review: 'approved' }),
  ];
  const revisions = [
    entryRow({ id: 1, lineUid: 'by-model' }),
    entryRow({ id: 2, lineUid: 'job-gone', jobId: 99, attemptId: 'gone' }),
    entryRow({ id: 3, lineUid: 'by-human', ...HUMAN }),
    entryRow({ id: 4, lineUid: 'not-approved' }),
  ];
  expect(mappedFrom({ lines, revisions }).mapped.approvedWithModelMark).toBe(2);
});

describe('a project is refused', () => {
  test('when the file does not hold it', () => {
    const { reason } = refusalFrom(() => linesBundleOf(projectRows({ project: null })));
    expect(reason).toBe('no_project');
  });

  test('when lines of it were joined into others, with their number', () => {
    const lines = ['l1', 'l2'].map((uid) => lineRow({ uid, phase: 'merged' }));
    const { reason, message } = refusalFrom(() => linesBundleOf(projectRows({ lines })));
    expect(reason).toBe('merged_lines');
    expect(message).toMatch(/^2 lines were joined/);
  });

  const other = { other: 1, cleared: 0, unexplained: 0 };
  const DISAGREEING = [
    { state: 'another text', translation: 'Ливень.', revisions: [entryRow()], found: other },
    {
      state: 'no translation and a history',
      translation: null,
      revisions: [entryRow()],
      found: { other: 0, cleared: 1, unexplained: 0 },
    },
    {
      state: 'a translation and no history',
      translation: 'Дождь.',
      revisions: [],
      found: { other: 0, cleared: 0, unexplained: 1 },
    },
  ];

  test.each(DISAGREEING)('when a line has $state', ({ translation, revisions, found }) => {
    const rows = projectRows({ lines: [lineRow({ translation })], revisions });
    const { reason, message } = refusalFrom(() => linesBundleOf(rows));
    expect(reason).toBe('history_disagrees');
    expect(message).toContain(`${found.other} have another text there`);
    expect(message).toContain(`${found.cleared} have a history and no translation`);
    expect(message).toContain(`${found.unexplained} have a translation and no history`);
  });

  const COLUMNS = [
    { column: 'tokens', change: { tokens: '["{секрет' } },
    { column: 'tokens', change: { tokens: '["секрет",1]' } },
    { column: 'stale', change: { stale: 'секрет' } },
    { column: 'stale', change: { stale: '{"секрет":1}' } },
  ];

  test.each(COLUMNS)('when the $column of a line are $change', ({ column, change }) => {
    const rows = projectRows({ lines: [lineRow(change)] });
    const { reason, message } = refusalFrom(() => linesBundleOf(rows));
    expect(reason).toBe('not_this_format');
    expect(message).toContain(`the column ${column} of the table app_lines`);
    expect(message).toContain('in the row l1');
    expect(message).not.toContain('секрет');
  });

  test('by the schema, for a word of the file it does not know', () => {
    const { bundle } = linesBundleOf(projectRows({ edges: [edgeRow({ source: 'гость' })] }));
    const checked = linesBundle.safeParse(bundle);
    expect(checked.error?.issues.map((issue) => issue.path)).toEqual([['edges', 0, 'origin']]);
  });

  test('by the schema, for a line of a scene the file does not hold', () => {
    const { bundle } = linesBundleOf(projectRows({ lines: [lineRow({ sceneId: 'gone' })] }));
    const checked = linesBundle.safeParse(bundle);
    const paths = checked.error?.issues.map((issue) => issue.path.join('.'));
    expect(paths).toContain('lines.0.sceneKey');
  });
});
