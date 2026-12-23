import { linesBundle } from '@mythori/shared/contract/project-bundle.ts';
import { describe, expect, test, vi } from 'vitest';
import { linesBundleOf } from '../../tools/lines-bundle.ts';
import { sourcesOf } from '../../tools/version-source.ts';
import type { EarlierRevision, EarlierRows } from '../../types/earlier.ts';
import { edgeRow, entryRow, lineRow, projectRows, refusalFrom, sceneRow } from '../project-rows.ts';

vi.mock('../../tools/version-source.ts', { spy: true });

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
    edgeRow({ id: 12, source: 'user' }),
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
        answer: null,
      },
      {
        key: '12',
        from: 'start',
        to: 'start',
        kind: 'jump',
        confidence: null,
        viaLineKey: null,
        condition: null,
        origin: 'human',
        answer: 'confirmed',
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

describe('a step between two scenes', () => {
  const adapter = { origin: 'adapter', answer: null };
  const human = { origin: 'human', confidence: null };
  const FORMS = [
    { row: ['extractor', 'certain', 1], said: { ...adapter, confidence: 'certain' } },
    { row: ['extractor', 'inferred', 0], said: { ...adapter, confidence: 'inferred' } },
    { row: ['user', 'certain', 1], said: { ...human, answer: 'confirmed' } },
    { row: ['user', 'certain', 0], said: { ...human, answer: 'rejected' } },
    { row: ['user', 'inferred', 0], said: { ...human, answer: 'not_known' } },
  ] as const;

  test.each(FORMS)('of the file with $row says $said', ({ row, said }) => {
    const [source, confidence, confirmed] = row;
    const { bundle } = mappedFrom({ edges: [edgeRow({ source, confidence, confirmed })] });
    expect(bundle.edges).toHaveLength(1);
    expect(bundle.edges[0]).toMatchObject(said);
  });

  const OTHER_FORMS = [
    { row: ['гость', 'certain', 1], column: 'source' },
    { row: ['extractor', 'наверное', 1], column: 'confidence' },
    { row: ['extractor', 'certain', 0], column: 'confirmed' },
    { row: ['extractor', 'inferred', 1], column: 'confirmed' },
    { row: ['user', 'inferred', 1], column: 'confirmed' },
    { row: ['user', 'certain', 2], column: 'confirmed' },
  ] as const;

  test.each(OTHER_FORMS)('of the file with $row refuses the project', ({ row, column }) => {
    const [source, confidence, confirmed] = row;
    const edges = [edgeRow({ id: 31 }), edgeRow({ id: 32, source, confidence, confirmed })];
    const { reason, message } = refusalFrom(() => linesBundleOf(projectRows({ edges })));
    expect(reason).toBe('not_this_format');
    expect(message).toContain(`the column ${column} of the table app_scene_edges`);
    expect(message).toContain('in the row 32');
    expect(message).not.toMatch(/гость|наверное/);
  });

  const scenes = [sceneRow(), sceneRow({ id: 's2', key: 'конец', ord: 1 })];
  const answer = { source: 'user' };

  test('has one answer of a human in a direction, and a second one refuses the project', () => {
    const there = edgeRow({ id: 21, toKey: 'конец', ...answer });
    const back = edgeRow({ id: 22, fromKey: 'конец', ...answer });
    const byAdapter = edgeRow({ id: 23, toKey: 'конец' });
    const taken = mappedFrom({ scenes, edges: [there, back, byAdapter, { ...byAdapter, id: 24 }] });
    expect(taken.bundle.edges.map((edge) => edge.key)).toEqual(['21', '22', '23', '24']);
    const edges = [there, back, { ...there, id: 25, confirmed: 0 }];
    const { reason, message } = refusalFrom(() => linesBundleOf(projectRows({ scenes, edges })));
    expect(reason).toBe('not_this_format');
    expect(message).toContain('in the rows 21 and 25');
    expect(message).not.toContain('конец');
  });

  test('is counted and left out when a scene of it is gone, from either end', () => {
    const edges = [
      edgeRow({ id: 21, toKey: 'gone', ...answer }),
      edgeRow({ id: 22, fromKey: 'gone', viaLineUid: 'gone' }),
      edgeRow({ id: 23 }),
    ];
    const { bundle, mapped } = mappedFrom({ edges });
    expect(bundle.edges.map((edge) => edge.key)).toEqual(['23']);
    expect(mapped.edgesOfMissingScenes).toBe(2);
    expect(mapped.edgesWithLineGone).toBe(0);
    expect(mapped.edgeAnswers).toEqual({ confirmed: 0, rejected: 0, notKnown: 0 });
  });

  test('stays without its line when the line is gone, and is counted', () => {
    const edges = [
      edgeRow({ id: 21, viaLineUid: 'gone' }),
      edgeRow({ id: 22, viaLineUid: 'l1' }),
      edgeRow({ id: 23 }),
    ];
    const { bundle, mapped } = mappedFrom({ edges });
    expect(bundle.edges.map((edge) => edge.viaLineKey)).toEqual([null, 'l1', null]);
    expect(mapped.edgesWithLineGone).toBe(1);
    expect(mapped.edgesOfMissingScenes).toBe(0);
  });

  test('is counted by what the human answered', () => {
    const third = sceneRow({ id: 's3', key: 'чердак', ord: 2 });
    const confirmed = { ...answer, confirmed: 1 };
    const rejected = { ...answer, confirmed: 0 };
    const edges = [
      edgeRow({ id: 21, ...confirmed }),
      edgeRow({ id: 22, toKey: 'конец', ...rejected }),
      edgeRow({ id: 23, toKey: 'чердак', ...rejected }),
      ...['start', 'конец', 'чердак'].map((toKey, index) =>
        edgeRow({ id: 24 + index, fromKey: 'конец', toKey, ...rejected, confidence: 'inferred' }),
      ),
      edgeRow({ id: 27 }),
    ];
    const { mapped } = mappedFrom({ scenes: [...scenes, third], edges });
    expect(mapped.edgeAnswers).toEqual({ confirmed: 1, rejected: 2, notKnown: 3 });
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

test("counts the lines a human or his request changed before a model's newest text", () => {
  const lines = ['after-human', 'after-request', 'by-human', 'by-model'].map((uid) =>
    lineRow({ uid, translation: 'Дождь.' }),
  );
  const revisions = [
    entryRow({ id: 1, lineUid: 'after-human', ...HUMAN }),
    entryRow({ id: 2, lineUid: 'after-human', ...HUMAN, text: 'Ливень.' }),
    entryRow({ id: 3, lineUid: 'after-human' }),
    entryRow({ id: 4, lineUid: 'after-request', ...HUMAN, origin: 'bulk', reason: 'replace: a' }),
    entryRow({ id: 5, lineUid: 'after-request' }),
    entryRow({ id: 6, lineUid: 'by-human' }),
    entryRow({ id: 7, lineUid: 'by-human', ...HUMAN }),
    entryRow({ id: 8, lineUid: 'by-model', text: 'Ливень.' }),
    entryRow({ id: 9, lineUid: 'by-model' }),
  ];
  expect(mappedFrom({ lines, revisions }).mapped.modelAfterHuman).toBe(2);
});

describe('the counts of lines by their newest entry', () => {
  const NONE = {
    human: 0,
    acceptedProposal: 0,
    otherOnHumanWord: 0,
    userLastOnWord: 0,
    putBackInDoubt: 0,
    madeByRun: 0,
    undoneToModel: 0,
    undoneToHuman: 0,
    modelAfterHuman: 0,
  };
  const ASSISTANT = { origin: 'assistant', ...NO_JOB };
  const human = { ...HUMAN, text: 'A' };
  const model = { text: 'A' };
  const join = { ...human, reason: 'merge' };
  const run = { ...model, origin: 'bulk', reason: 'instruction: x' };
  const proposal = { ...human, origin: 'qa', reason: 'length' };
  const edit = { ...HUMAN, text: 'B' };
  const undo = { reason: 'undo', attemptId: null };
  const byAssistant = [
    { ...ASSISTANT, reason: 'assistant #1', text: 'B' },
    { ...ASSISTANT, reason: 'undo #1', text: 'A' },
  ];
  const joined = { otherOnHumanWord: 1, userLastOnWord: 1 };

  const LINES: [string, Partial<EarlierRevision>[], object][] = [
    ['a text of a model', [model], {}],
    ['an edit of a human', [human], { human: 1 }],
    ['his edit put back', [human, edit, { ...human, ...undo }], { human: 1 }],
    ['his edit the assistant gave back', [human, ...byAssistant], { human: 1, undoneToHuman: 1 }],
    ['a join', [join], joined],
    ['a join put back', [join, edit, { ...join, ...undo }], joined],
    ['a text put back in doubt', [human, edit, { ...model, ...undo }], { putBackInDoubt: 1 }],
    ['a proposal put back', [proposal, edit, { ...proposal, ...undo }], { acceptedProposal: 1 }],
    ['a proposal the assistant gave back', [proposal, ...byAssistant], { otherOnHumanWord: 1 }],
    [
      'an instruction of the run put back',
      [run, edit, { ...run, ...undo }],
      { madeByRun: 1, modelAfterHuman: 1 },
    ],
    [
      'one of the run the assistant gave back',
      [run, ...byAssistant],
      { undoneToModel: 1, modelAfterHuman: 1 },
    ],
    [
      'a text of a model put back after the assistant had given it back',
      [model, ...byAssistant, edit, { ...ASSISTANT, ...undo, text: 'A' }],
      { undoneToModel: 1, modelAfterHuman: 1 },
    ],
  ];

  test.each(LINES)('for %s', (_, entries, counts) => {
    const { mapped } = mappedFrom({
      lines: [lineRow({ translation: 'A' })],
      revisions: entries.map((entry, index) => entryRow({ ...entry, id: index + 1 })),
      jobs: [{ id: 7, basis: '{"fit":"run"}' }],
    });
    expect(mapped).toMatchObject({ ...NONE, ...counts });
  });

  const edits = ['assistant #1', 'redo #1'].map((reason) => ({ ...ASSISTANT, reason }));

  test.each([...edits, human, join])(
    "have none for $origin and $reason taken for a model's",
    (entry) => {
      const source = { changedBy: 'model', modelId: null, making: 'model', reason: null } as const;
      const counts = { modelUnknown: 0, jobGone: 0, undoneToUnknown: 0 };
      vi.mocked(sourcesOf).mockReturnValueOnce({ sources: [source], counts });
      const lines = [lineRow({ translation: 'A' })];
      const { mapped } = mappedFrom({ lines, revisions: [entryRow({ ...entry, text: 'A' })] });
      expect(mapped).toMatchObject(NONE);
    },
  );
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

  test('with the places of the first five lines whose history disagrees', () => {
    const scenes = [
      sceneRow({ key: 'к'.repeat(500) }),
      sceneRow({ id: 's2', key: 'конец', ord: 1 }),
    ];
    const lines = [
      lineRow({ uid: 'in-order' }),
      ...['1', '2', '3'].map((uid) => lineRow({ uid, translation: 'секрет' })),
      ...['4', '5', '6'].map((uid) => lineRow({ uid, sceneId: 's2', translation: 'секрет' })),
    ];
    const { message } = refusalFrom(() => linesBundleOf(projectRows({ scenes, lines })));
    const first = `the scene ${'к'.repeat(60)}…`;
    const named = [2, 3, 4].map((n) => `line ${n} of ${first}`);
    const last = 'line 1 of the scene конец, line 2 of the scene конец';
    expect(message).toMatch(new RegExp(`The first of them: ${named.join(', ')}, ${last}$`));
    expect(message).not.toContain('секрет');
  });

  test('with what to do for a line whose translation is gone', () => {
    const wayOut =
      'return those of them that are closed as keys to translation, translate the lines without a translation again';
    const rows = projectRows({ revisions: [entryRow()] });
    expect(refusalFrom(() => linesBundleOf(rows)).message).toContain(wayOut);
    const lines = [lineRow({ sceneId: 'gone', translation: 'секрет' })];
    const { message } = refusalFrom(() => linesBundleOf({ ...rows, lines }));
    expect(message).toContain('line 1 of a scene that is gone');
    expect(message).not.toContain(wayOut);
  });

  const FLAGS = [
    { column: 'mergeable_with_next', change: { mergeableWithNext: 2 } },
    { column: 'can_blank', change: { canBlank: 2 } },
  ];

  test.each(FLAGS)('when the flag $column of a line is neither 0 nor 1', ({ column, change }) => {
    const rows = projectRows({ lines: [lineRow(change)] });
    const { reason, message } = refusalFrom(() => linesBundleOf(rows));
    expect(reason).toBe('not_this_format');
    expect(message).toContain(`the column ${column} of the table app_lines`);
    expect(message).toContain('in the row l1');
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
    const { bundle } = linesBundleOf(projectRows({ edges: [edgeRow({ kind: 'гость' })] }));
    const checked = linesBundle.safeParse(bundle);
    expect(checked.error?.issues.map((issue) => issue.path)).toEqual([['edges', 0, 'kind']]);
  });

  test('by the schema, for a line of a scene the file does not hold', () => {
    const { bundle } = linesBundleOf(projectRows({ lines: [lineRow({ sceneId: 'gone' })] }));
    const checked = linesBundle.safeParse(bundle);
    const paths = checked.error?.issues.map((issue) => issue.path.join('.'));
    expect(paths).toContain('lines.0.sceneKey');
  });
});
