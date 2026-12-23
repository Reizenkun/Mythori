// @vitest-environment happy-dom
import type { RunAction, RunReport, RunState } from '@mythori/shared/types/runs.ts';
import { beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { isInScript } from '../../../../lib/test/languages/is-in-script.ts';
import { holdReasonText } from '../../../../lib/tools/role-holds/index.ts';
import type { StreamBreak } from '../../../../lib/types/events.ts';
import {
  breakDetail,
  controlsOf,
  isBareClass,
  jobDetail,
  reasonDetail,
  reasonText,
  runStateText,
} from '../../tools/work-text.ts';

const STATES: { state: RunState | null; text: string }[] = [
  { state: null, text: 'Work has not started' },
  { state: 'running', text: 'Work is running' },
  { state: 'paused', text: 'Work is paused' },
  { state: 'stopping', text: 'Work is stopping' },
  { state: 'ended', text: 'Work has ended' },
];

const STALE_TEXT = 'The job was out of date when it finished';
const UNKNOWN_TEXT = 'Unknown reason';

// The classes that have words of their own; three of them share one text.
const FAILED_CLASSES: { errorClass: string; text: string }[] = [
  { errorClass: 'refusal', text: 'The model refused to work with this text' },
  { errorClass: 'truncated', text: 'The text or the answer was too long' },
  { errorClass: 'invalid_json', text: 'The model gave an answer that could not be read' },
  { errorClass: 'schema_violation', text: 'The model gave an answer that could not be read' },
  { errorClass: 'validation', text: 'The model gave an answer that could not be read' },
  { errorClass: 'rate_limit', text: 'The service asked to slow down' },
  { errorClass: 'transient', text: 'The request to the service failed' },
  { errorClass: 'fatal_config', text: 'The service did not accept the request' },
  { errorClass: 'timeout', text: 'The service did not answer in time' },
  { errorClass: 'internal', text: 'An error inside the program' },
  { errorClass: 'worker_died', text: 'The job was interrupted several times' },
];

// The classes of a failed call that a model can wait for too.
const CALL_FAILURES = ['fatal_config', 'rate_limit', 'transient', 'timeout'];

const TRANSLATIONS = [
  {
    language: 'ru',
    translated: {
      worker_died: 'Задание несколько раз прерывалось',
      fatal_config: 'Сервис не принял запрос',
      truncated: 'Текст или ответ оказался слишком длинным',
      transient: 'Запрос к сервису не удался',
      rate_limit: 'Сервис попросил снизить темп',
    },
  },
  {
    language: 'zh-Hans',
    translated: {
      worker_died: '任务多次被中断',
      fatal_config: '服务未接受请求',
      truncated: '文本或响应过长',
      transient: '对服务的请求失败',
      rate_limit: '服务要求放慢请求速度',
    },
  },
  {
    language: 'ko',
    translated: {
      worker_died: '작업 항목이 여러 번 중단되었습니다',
      fatal_config: '서비스가 요청을 받아들이지 않았습니다',
      truncated: '텍스트 또는 응답이 너무 깁니다',
      transient: '서비스 요청이 실패했습니다',
      rate_limit: '서비스가 속도를 늦추라고 요청했습니다',
    },
  },
] as const;

function stateTexts(): string[] {
  return STATES.map(({ state }) => runStateText(state));
}

function reasonOf(
  of: 'failed' | 'stale',
  errorClass: string | null,
  reason: string | null = null,
): RunReport['reasons'][number] {
  return { of, errorClass, reason, count: 1 };
}

function reasonTexts(): string[] {
  return [
    reasonText(reasonOf('stale', null)),
    reasonText(reasonOf('failed', null)),
    ...FAILED_CLASSES.map(({ errorClass }) => reasonText(reasonOf('failed', errorClass))),
  ];
}

beforeEach(() => {
  setLocale('en');
});

describe('runStateText', () => {
  test.each(STATES)('$state: $text', ({ state, text }) => {
    expect(runStateText(state)).toBe(text);
  });

  test.each(['ru', 'zh-Hans', 'ko'] as const)(
    'in %s the five states have five texts of its script',
    (language) => {
      const english = stateTexts();
      setLocale(language);

      const texts = stateTexts();

      expect(new Set([...texts, ...english]).size).toBe(10);
      for (const text of texts) {
        expect(isInScript(language, text)).toBe(true);
      }
    },
  );
});

describe('controlsOf', () => {
  test.each<{ state: RunState | null | 'unknown'; actions: RunAction[] }>([
    { state: null, actions: ['start'] },
    { state: 'running', actions: ['pause', 'stop'] },
    { state: 'paused', actions: ['resume', 'stop'] },
    { state: 'stopping', actions: [] },
    { state: 'ended', actions: ['start'] },
    { state: 'unknown', actions: ['start'] },
  ])('$state: $actions', ({ state, actions }) => {
    expect(controlsOf(state)).toEqual(actions);
  });
});

describe('breakDetail', () => {
  test.each<{ reason: StreamBreak; detail: string }>([
    {
      reason: { kind: 'no_backend', failure: { code: 'backend.stopped', detail: 'C:\\x' } },
      detail: 'no_backend backend.stopped',
    },
    { reason: { kind: 'unreachable' }, detail: 'unreachable' },
    { reason: { kind: 'connect_timeout' }, detail: 'connect_timeout' },
    { reason: { kind: 'refused', httpStatus: 502, code: null }, detail: 'refused 502' },
    {
      reason: { kind: 'refused', httpStatus: 503, code: 'data.not_open' },
      detail: 'refused 503 data.not_open',
    },
    { reason: { kind: 'not_a_stream' }, detail: 'not_a_stream' },
    { reason: { kind: 'ended' }, detail: 'ended' },
    { reason: { kind: 'silent' }, detail: 'silent' },
    { reason: { kind: 'broken' }, detail: 'broken' },
    { reason: { kind: 'unreadable' }, detail: 'unreadable' },
    { reason: { kind: 'handler', detail: 'the page failed' }, detail: 'handler the page failed' },
    { reason: { kind: 'handler', detail: '' }, detail: 'handler' },
  ])('$detail', ({ reason, detail }) => {
    expect(breakDetail(reason)).toBe(detail);
  });
});

describe('reasonText', () => {
  test.each(FAILED_CLASSES)('a job that failed by $errorClass: $text', ({ errorClass, text }) => {
    expect(reasonText(reasonOf('failed', errorClass))).toBe(text);
  });

  test.each([null, '', 'something_new'])('a failure of the class %j is not known', (errorClass) => {
    expect(reasonText(reasonOf('failed', errorClass))).toBe(UNKNOWN_TEXT);
  });

  test.each([null, 'timeout'])(
    'a stale job of the class %j is out of date [catches: its class is read first]',
    (errorClass) => {
      expect(reasonText(reasonOf('stale', errorClass))).toBe(STALE_TEXT);
    },
  );

  test('the failures have nine texts, and none is that of an unknown one', () => {
    const texts = new Set(FAILED_CLASSES.map(({ text }) => text));

    expect(texts.size).toBe(9);
    expect(texts.has(UNKNOWN_TEXT)).toBe(false);
  });

  test.each(TRANSLATIONS)(
    'in $language the eleven texts are different and of its script',
    ({ language, translated }) => {
      const english = reasonTexts();
      setLocale(language);

      const texts = reasonTexts();

      expect(new Set(texts).size).toBe(11);
      expect(new Set([...texts, ...english]).size).toBe(22);
      for (const text of texts) {
        expect(isInScript(language, text)).toBe(true);
      }
      for (const [errorClass, text] of Object.entries(translated)) {
        expect(reasonText(reasonOf('failed', errorClass))).toBe(text);
      }
    },
  );
});

describe('a failed call', () => {
  test.each(['en', 'ru', 'zh-Hans', 'ko'] as const)(
    'in %s says the same of a job and of a model that waits [catches: two wordings for one failure]',
    (language) => {
      setLocale(language);

      const ofJobs = CALL_FAILURES.map((failure) => reasonText(reasonOf('failed', failure)));

      expect(CALL_FAILURES.map(holdReasonText)).toEqual(ofJobs);
    },
  );
});

describe('reasonDetail', () => {
  test.each([
    ['timeout', 'no answer', 'timeout: no answer'],
    ['timeout', null, 'timeout'],
    ['timeout', ' ', 'timeout'],
    [null, 'no answer', 'no answer'],
    ['', 'no answer', 'no answer'],
    [null, null, null],
    ['', ' \n', null],
  ])('the class %j and the text %j give %j', (errorClass, reason, detail) => {
    expect(reasonDetail(reasonOf('failed', errorClass, reason))).toBe(detail);
  });
});

describe('isBareClass', () => {
  test.each([
    [null, true],
    ['', true],
    ['  ', true],
    ['nowhere_to_split', false],
  ])('a reason with the text %j: %j', (reason, isBare) => {
    expect(isBareClass(reasonOf('failed', 'truncated', reason))).toBe(isBare);
  });
});

describe('jobDetail', () => {
  test.each([
    ['translate', 'scene 4', 'translate: scene 4'],
    ['translate', ' ', 'translate'],
    ['', 'scene 4', 'scene 4'],
    ['', ' \n', null],
  ])('the kind %j and the scope %j give %j', (kind, scope, line) => {
    expect(jobDetail({ id: 3, kind, scope })).toBe(line);
  });
});
