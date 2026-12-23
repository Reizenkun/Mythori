import { describe, expect, test } from 'vitest';
import {
  LINE_ISSUE_FOUND_LIMIT,
  LINE_TRANSLATION_PATH,
  LINES_WINDOW_MAX,
  lineEdit,
  lineParams,
  lineRefusedChecks,
  linesAnswer,
  linesQuery,
  MISSED_AT_LIMIT,
  PROJECTS_PATH,
  projectParams,
  projectsAnswer,
  SCENE_LINES_PATH,
  SCENE_TRANSLATION_CANCEL_PATH,
  SCENE_TRANSLATION_PATH,
  SCENES_PATH,
  sceneParams,
  scenesAnswer,
  scenesQuery,
  sceneTranslationAnswer,
  translateAnswer,
  translateInput,
} from '../../src/contract/projects-api.ts';
import type {
  LineEdit,
  LinesAnswer,
  LineView,
  ProjectSummary,
  SceneHead,
  SceneJob,
  SceneRow,
} from '../../src/types/project/projects-api.ts';

const PROJECT_ID = '019a4d6e-2f00-7000-8000-000000000001';
const SCENE_ID = '019a4d6e-2f00-7000-8000-000000000002';
const LINE_ID = '019a4d6e-2f00-7000-8000-000000000003';

const project: ProjectSummary = {
  id: PROJECT_ID,
  name: 'A game',
  sourceLanguage: 'ja',
  targetLanguages: ['pt-BR', 'ko'],
};

const scene: SceneHead = { id: SCENE_ID, key: 'chapter-1', title: null, lines: 480 };

const line: LineView = {
  id: LINE_ID,
  position: 0,
  kind: 'dialogue',
  speaker: 'Aki',
  source: 'おはよう。',
  sourceRevision: 1,
  isClosed: false,
  translation: { text: 'Bom dia.', seq: 2, lastChangedBy: 'human' },
};

const edit: LineEdit = { language: 'pt-BR', text: 'Bom dia.', expectedSeq: 1, sourceRevision: 1 };

const job: SceneJob = {
  id: 7,
  status: 'running',
  errorClass: null,
  reason: null,
  progress: {
    next: 80,
    written: 60,
    kept: 12,
    missed: 8,
    refused: 4,
    cutOff: 2,
    unreadable: 1,
    outdated: 1,
    sourceLeft: 0,
    requestMark: 0,
    reasoningLeftOut: 2,
    missedAt: [4, 18, 71, 72, 73, 74, 77, 78],
  },
};

test('the paths of the routes', () => {
  const paths = [
    PROJECTS_PATH,
    SCENES_PATH,
    SCENE_LINES_PATH,
    SCENE_TRANSLATION_PATH,
    SCENE_TRANSLATION_CANCEL_PATH,
    LINE_TRANSLATION_PATH,
  ];
  expect(paths).toEqual([
    '/api/projects',
    '/api/projects/:projectId/scenes',
    '/api/projects/:projectId/scenes/:sceneId/lines',
    '/api/projects/:projectId/scenes/:sceneId/translation',
    '/api/projects/:projectId/scenes/:sceneId/translation/cancel',
    '/api/projects/:projectId/lines/:lineId/translation',
  ]);
});

test('the parts of a path are ids, and one that is none is refused', () => {
  const params = { projectId: PROJECT_ID, sceneId: SCENE_ID };
  expect(projectParams.parse({ projectId: PROJECT_ID })).toEqual({ projectId: PROJECT_ID });
  expect(sceneParams.parse(params)).toEqual(params);
  expect(lineParams.safeParse({ projectId: PROJECT_ID, lineId: 'line-1' }).success).toBe(false);
});

describe('the queries', () => {
  test('a language is optional and comes in its canonical form', () => {
    expect(scenesQuery.parse({})).toEqual({});
    expect(scenesQuery.parse({ language: 'pt-br' })).toEqual({ language: 'pt-BR' });
    expect(scenesQuery.safeParse({ language: 'no language' }).success).toBe(false);
  });

  test('a window of the greatest width is read from the texts of a query', () => {
    const query = { language: 'ko', from: '200', to: String(200 + LINES_WINDOW_MAX) };
    expect(linesQuery.parse(query)).toEqual({ language: 'ko', from: 200, to: 700 });
  });

  test.each([
    { name: 'a window wider than the greatest', query: { from: '0', to: '501' } },
    { name: 'an empty window', query: { from: '40', to: '40' } },
    { name: 'a window that ends before it begins', query: { from: '40', to: '0' } },
    { name: 'a negative position', query: { from: '-1', to: '40' } },
    { name: 'a position that is not whole', query: { from: '0.5', to: '40' } },
    { name: 'a position that is no number', query: { from: 'first', to: '40' } },
    {
      name: 'a position the database cannot compare',
      query: { from: '9999999999', to: '9999999999' },
    },
    { name: 'no end', query: { from: '0' } },
  ])('refuses $name', ({ query }) => {
    expect(linesQuery.safeParse(query).success).toBe(false);
  });
});

describe('the answers of the reads', () => {
  test('the projects, none among them', () => {
    expect(projectsAnswer.parse({ projects: [project] })).toEqual({ projects: [project] });
    expect(projectsAnswer.parse({ projects: [] })).toEqual({ projects: [] });
  });

  test("a project's scenes with their counts", () => {
    const row: SceneRow = { ...scene, title: 'The first morning', translated: 465, notByModel: 12 };
    const answer = { project, language: 'pt-BR', scenes: [row] };
    expect(scenesAnswer.parse(answer)).toEqual(answer);
    expect(scenesAnswer.safeParse({ ...answer, scenes: [scene] }).success).toBe(false);
  });

  test('lines with a translation, with a cleared one and with none', () => {
    const cleared: LineView = {
      ...line,
      translation: { text: null, seq: 3, lastChangedBy: 'on_human_word' },
    };
    const untranslated: LineView = {
      ...line,
      kind: 'narration',
      speaker: null,
      isClosed: true,
      translation: null,
    };
    const answer: LinesAnswer = {
      scene,
      language: 'pt-BR',
      lines: [line, cleared, untranslated],
    };
    expect(linesAnswer.parse(answer)).toEqual(answer);
  });

  test.each([
    { name: 'a kind of line it does not know', changed: { kind: 'song' } },
    { name: 'no word on the translation', changed: { translation: undefined } },
    {
      name: 'a change by nobody it knows',
      changed: { translation: { text: 'Bom dia.', seq: 1, lastChangedBy: 'import' } },
    },
  ])('a line with $name is refused', ({ changed }) => {
    const answer = { scene, language: 'pt-BR', lines: [{ ...line, ...changed }] };
    expect(linesAnswer.safeParse(answer).success).toBe(false);
  });
});

describe('lineEdit', () => {
  test('takes an edit of a translation and a first translation', () => {
    expect(lineEdit.parse(edit)).toEqual(edit);
    expect(lineEdit.parse({ ...edit, expectedSeq: null })).toEqual({ ...edit, expectedSeq: null });
  });

  test('takes the checks the text is kept against', () => {
    const kept = { ...edit, keptAgainst: ['line.source_left', 'line.request_mark'] };
    expect(lineEdit.parse(kept)).toEqual(kept);
  });

  test.each([
    { name: 'a blank text', changed: { text: ' \n' } },
    { name: 'no word on the translation the human saw', changed: { expectedSeq: undefined } },
    { name: 'no original the human saw', changed: { sourceRevision: undefined } },
    { name: 'no language', changed: { language: undefined } },
    { name: 'a check there is none of', changed: { keptAgainst: ['line.unknown'] } },
  ])('refuses $name', ({ changed }) => {
    expect(lineEdit.safeParse({ ...edit, ...changed }).success).toBe(false);
  });
});

describe('what the checks of an edit found', () => {
  const issue = (found: string) => ({ code: 'line.source_left', found });

  test('is told by a check and a piece of the text, counted by whole characters', () => {
    const found = '😀'.repeat(LINE_ISSUE_FOUND_LIMIT);
    const checks = [issue(found), { code: 'line.request_mark', found: '[dialogue]' }];
    expect(lineRefusedChecks.parse(checks)).toEqual(checks);
  });

  test.each([
    ['nothing', []],
    ['a longer piece', [issue('a'.repeat(LINE_ISSUE_FOUND_LIMIT + 1))]],
    ['a check there is none of', [{ ...issue('a'), code: 'line.unknown' }]],
    ['more than the page reads', Array.from({ length: 9 }, () => issue('a'))],
  ])('is not %s', (_, checks) => {
    expect(lineRefusedChecks.safeParse(checks).success).toBe(false);
  });
});

describe('the translation of a scene', () => {
  test('is asked for in one language', () => {
    expect(translateInput.parse({ language: 'ko' })).toEqual({ language: 'ko' });
    expect(translateInput.safeParse({}).success).toBe(false);
  });

  test('answers with the job and the state of the run', () => {
    const answer = { jobId: 7, runState: 'paused' };
    expect(translateAnswer.parse(answer)).toEqual(answer);
  });

  test.each<{ name: string; shown: SceneJob | null }>([
    { name: 'no job', shown: null },
    { name: 'a job that wrote nothing yet', shown: { ...job, status: 'queued', progress: null } },
    { name: 'a job at work', shown: job },
    {
      name: 'a failed job',
      shown: { ...job, status: 'failed', errorClass: 'refused', reason: 'The model refused.' },
    },
  ])('shows $name', ({ shown }) => {
    expect(sceneTranslationAnswer.parse({ job: shown })).toEqual({ job: shown });
  });

  test.each([
    'refused',
    'cutOff',
    'unreadable',
    'outdated',
    'sourceLeft',
    'requestMark',
    'reasoningLeftOut',
  ])('always tells the count %s', (name) => {
    const { [name]: _, ...rest } = job.progress as Record<string, unknown>;
    expect(sceneTranslationAnswer.safeParse({ job: { ...job, progress: rest } }).success).toBe(
      false,
    );
  });

  test('lists as many missed lines as the limit, by numbers from 1', () => {
    const numbers = Array.from({ length: MISSED_AT_LIMIT + 1 }, (_, index) => index + 1);
    const isTaken = (missedAt: number[]) =>
      sceneTranslationAnswer.safeParse({ job: { ...job, progress: { ...job.progress, missedAt } } })
        .success;
    expect(isTaken(numbers.slice(0, MISSED_AT_LIMIT))).toBe(true);
    expect(isTaken(numbers)).toBe(false);
    expect(isTaken([0])).toBe(false);
  });
});
