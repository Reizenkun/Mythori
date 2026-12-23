import { describe, expect, test } from 'vitest';
import {
  checkAnswer,
  DECISION_ROWS_PATH,
  DECISIONS_PATH,
  DECISIONS_WINDOW_MAX,
  decisionsAnswer,
  FACTS_CHECK_PATH,
  rowsAnswer,
  rowsQuery,
} from '../../src/contract/decisions-api.ts';
import type {
  CheckAnswer,
  DecisionRow,
  DecisionsAnswer,
  RowsAnswer,
} from '../../src/types/project/decisions-api.ts';

describe('the check of the facts', () => {
  const answer: CheckAnswer = { opened: 2, settled: 0, open: 3 };

  test('is asked for beside the facts of the project', () => {
    expect(FACTS_CHECK_PATH).toBe('/api/projects/:projectId/facts/check');
  });

  test('answers with the three numbers of decisions', () => {
    expect(checkAnswer.parse(answer)).toEqual(answer);
  });

  test.each([
    { name: 'a number below zero', changed: { opened: -1 } },
    { name: 'a part of a decision', changed: { settled: 0.5 } },
    { name: 'no number of the open ones', changed: { open: undefined } },
  ])('does not answer with $name', ({ changed }) => {
    expect(checkAnswer.safeParse({ ...answer, ...changed }).success).toBe(false);
  });
});

test('the paths of the decisions', () => {
  expect([DECISIONS_PATH, DECISION_ROWS_PATH]).toEqual([
    '/api/projects/:projectId/decisions',
    '/api/projects/:projectId/decisions/rows',
  ]);
});

describe('the decisions counted by their questions', () => {
  const answer: DecisionsAnswer = {
    project: {
      id: '019a4d6e-2f00-7000-8000-000000000001',
      name: 'A game',
      sourceLanguage: 'ja',
      targetLanguages: ['pt-BR', 'ko'],
    },
    factsVersion: 4,
    checkedVersion: 3,
    checkedAt: '2026-12-23T09:32:12.437Z',
    groups: [
      { question: 'character_gender', language: null, open: 2, lines: 30 },
      { question: 'character_name', language: 'pt-BR', open: 1, lines: 12 },
    ],
  };

  test('are answered with the versions of the facts', () => {
    expect(decisionsAnswer.parse(answer)).toEqual(answer);
  });

  test('are none for a project whose facts nobody has checked', () => {
    const none = { factsVersion: 0, checkedVersion: null, checkedAt: null, groups: [] };
    expect(decisionsAnswer.parse({ ...answer, ...none })).toEqual({ ...answer, ...none });
  });

  test.each([
    { name: 'an unknown question', changed: { question: 'character_age' } },
    { name: 'a number below zero', changed: { open: -1 } },
    { name: 'no number of lines', changed: { lines: undefined } },
  ])('are not answered with $name', ({ changed }) => {
    const groups = [{ ...answer.groups[0], ...changed }];
    expect(decisionsAnswer.safeParse({ ...answer, groups }).success).toBe(false);
  });
});

describe('the decisions of a question', () => {
  const ofGender: DecisionRow = {
    id: '019a4d6e-2f00-7000-8000-000000000051',
    question: 'character_gender',
    language: null,
    lines: 20,
    languages: [
      { language: 'pt-BR', translated: 20, byHuman: 4 },
      { language: 'ko', translated: 0, byHuman: 0 },
    ],
    character: {
      id: '019a4d6e-2f00-7000-8000-000000000011',
      sourceName: 'アキ',
      gender: null,
      isRole: false,
      name: 'Aki',
    },
  };
  const ofSpeaker: DecisionRow = {
    id: '019a4d6e-2f00-7000-8000-000000000052',
    question: 'speaker_card',
    language: null,
    lines: 10,
    languages: [],
    speaker: { id: '019a4d6e-2f00-7000-8000-000000000061', designation: '客' },
  };

  const ofForm: DecisionRow = {
    id: '019a4d6e-2f00-7000-8000-000000000053',
    question: 'term_form',
    language: 'pt-BR',
    lines: 7,
    languages: [{ language: 'pt-BR', translated: 7, byHuman: 0 }],
    term: {
      id: '019a4d6e-2f00-7000-8000-000000000021',
      source: '隊長',
      target: 'capitão',
      bearers: [
        {
          characterId: '019a4d6e-2f00-7000-8000-000000000011',
          sourceName: 'アキ',
          gender: 'female',
        },
        { characterId: '019a4d6e-2f00-7000-8000-000000000012', sourceName: 'ハル', gender: null },
      ],
      missingForms: ['female'],
    },
  };
  const ofScene: DecisionRow = {
    id: '019a4d6e-2f00-7000-8000-000000000054',
    question: 'scene_narrator',
    language: null,
    lines: 3,
    languages: [],
    scene: { id: '019a4d6e-2f00-7000-8000-000000000071', key: 'prologue', title: null },
  };

  test('are answered with what each is about, and their number in all', () => {
    const answer: RowsAnswer = { rows: [ofGender, ofSpeaker, ofForm, ofScene], total: 12 };
    expect(rowsAnswer.parse(answer)).toEqual(answer);
  });

  test.each([
    { name: 'a form for a gender that has none', term: { missingForms: ['not_shown'] } },
    { name: 'no list of who bears the title', term: { bearers: undefined } },
  ])('are not answered with $name', ({ term }) => {
    const rows = [{ ...ofForm, term: { ...ofForm.term, ...term } }];
    expect(rowsAnswer.safeParse({ rows, total: 1 }).success).toBe(false);
  });

  test('are asked for by a window, and in a language in any spelling', () => {
    const window = { question: 'character_name', from: '0', to: `${DECISIONS_WINDOW_MAX}` };
    const read = { question: 'character_name', from: 0, to: DECISIONS_WINDOW_MAX };
    expect(rowsQuery.parse(window)).toEqual(read);
    expect(rowsQuery.parse({ ...window, language: 'pt-br' })).toEqual({
      ...read,
      language: 'pt-BR',
    });
  });

  test.each([
    { name: 'no question', changed: { question: undefined } },
    { name: 'an unknown question', changed: { question: 'character_age' } },
    { name: 'a window that is too wide', changed: { to: `${DECISIONS_WINDOW_MAX + 1}` } },
    { name: 'a window of nothing', changed: { to: '0' } },
    { name: 'no end of the window', changed: { to: undefined } },
    { name: 'a place below the first', changed: { from: '-1' } },
  ])('are not asked for with $name', ({ changed }) => {
    const query = { question: 'character_gender', from: '0', to: '1', ...changed };
    expect(rowsQuery.safeParse(query).success).toBe(false);
  });
});
