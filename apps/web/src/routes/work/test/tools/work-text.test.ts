// @vitest-environment happy-dom
import type { RunAction, RunReport, RunState } from '@mythori/shared/types/runs.ts';
import { beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { isInScript } from '../../../../lib/test/languages/is-in-script.ts';
import type { StreamBreak } from '../../../../lib/types/events.ts';
import {
  breakDetail,
  controlsOf,
  holdDetail,
  holdReasonText,
  isBareClass,
  isCodedHold,
  jobDetail,
  reasonDetail,
  reasonText,
  runStateText,
  sinceText,
} from '../../tools/work-text.ts';
import { holdOf, SINCE } from '../fakes/snapshot.ts';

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

const HOLD_REASONS: { reason: string; text: string }[] = [
  { reason: 'no_model', text: 'Not chosen' },
  { reason: 'key_unreadable', text: 'The saved key cannot be read' },
  { reason: 'fatal_config', text: 'The service did not accept the request' },
  { reason: 'rate_limit', text: 'The service asked to slow down' },
  { reason: 'transient', text: 'The request to the service failed' },
  { reason: 'timeout', text: 'The service did not answer in time' },
];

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

describe('holdReasonText', () => {
  test.each(HOLD_REASONS)('a model that waits for $reason: $text', ({ reason, text }) => {
    expect(holdReasonText(reason)).toBe(text);
  });

  test('the six reasons have six texts, and none is that of an unknown one', () => {
    const texts = new Set(HOLD_REASONS.map(({ reason }) => holdReasonText(reason)));

    expect(texts.size).toBe(6);
    expect(texts.has(UNKNOWN_TEXT)).toBe(false);
  });

  test.each(CALL_FAILURES)(
    '%s says what a job that failed by it says [catches: two wordings for one failure]',
    (reason) => {
      expect(holdReasonText(reason)).toBe(reasonText(reasonOf('failed', reason)));
    },
  );

  test.each(['quota_gone', '', 'NO_MODEL', 'constructor'])(
    '%j is not known [catches: a throw or a blank, a match in any case, a lookup in an object]',
    (reason) => {
      expect(holdReasonText(reason)).toBe(UNKNOWN_TEXT);
    },
  );

  test.each(['worker_died', 'refusal', 'internal'])(
    '%s is not known [catches: a hold told in the words of a failed job]',
    (reason) => {
      expect(holdReasonText(reason)).toBe(UNKNOWN_TEXT);
    },
  );

  test.each([
    { language: 'ru', noModel: 'Не выбрана', keyUnreadable: 'Сохранённый ключ не читается' },
    { language: 'zh-Hans', noModel: '未选择', keyUnreadable: '无法读取已保存的密钥' },
    { language: 'ko', noModel: '선택하지 않음', keyUnreadable: '저장된 키를 읽을 수 없습니다' },
  ] as const)(
    'in $language the six reasons are translated',
    ({ language, noModel, keyUnreadable }) => {
      setLocale(language);

      expect(holdReasonText('no_model')).toBe(noModel);
      expect(holdReasonText('key_unreadable')).toBe(keyUnreadable);
      for (const reason of CALL_FAILURES) {
        const text = holdReasonText(reason);
        expect(text).toBe(reasonText(reasonOf('failed', reason)));
        expect(isInScript(language, text)).toBe(true);
      }
    },
  );
});

describe('sinceText', () => {
  test('names the day and the minute [catches: seconds read as milliseconds, another zone where the machine is not in UTC]', () => {
    const line = sinceText(holdOf('junior', 'transient', { since: SINCE }));

    expect(line).toMatch(/^Waiting since /);
    expect(line).toContain('20');
    expect(line).toContain('12:05');
  });

  test('is not the time of the next try [catches: the other time shown]', () => {
    const retryAt = new Date(2026, 11, 21, 11, 7).getTime();

    const line = sinceText(holdOf('junior', 'transient', { since: SINCE, retryAt }));

    expect(line).toContain('12:05');
    expect(line).not.toContain('11:07');
  });

  test.each([
    { language: 'ru', frame: /^Ждёт с .+$/, month: 'дек' },
    { language: 'zh-Hans', frame: /^自 .+ 起等待$/, month: '12月' },
    { language: 'ko', frame: /^.+부터 대기 중입니다$/, month: '12월' },
  ] as const)(
    'in $language both the words and the time are translated [catches: a month inside an English sentence]',
    ({ language, frame, month }) => {
      setLocale(language);

      const line = sinceText(holdOf('junior', 'transient'));

      expect(line).toMatch(frame);
      expect(line).toContain(month);
    },
  );

  test.each([8.64e15 + 1, -8.64e15 - 1])(
    'is nothing for %d, which no date can hold [catches: a throw that takes the page down]',
    (since) => {
      expect(sinceText(holdOf('junior', 'transient', { since }))).toBeNull();
    },
  );

  test('is a line for zero [catches: zero read as no time]', () => {
    expect(sinceText(holdOf('junior', 'transient', { since: 0 }))).toMatch(/^Waiting since ./);
  });
});

describe('holdDetail', () => {
  test.each([
    ['timeout', 'no answer', 'timeout: no answer'],
    ['timeout', null, 'timeout'],
    ['timeout', ' \n', 'timeout'],
    [' ', 'no answer', 'no answer'],
    ['', '  ', null],
    ['transient', 'one\n  two\nthree', 'transient: one\n  two\nthree'],
  ])('the reason %j and the words %j give %j', (reason, detail, line) => {
    expect(holdDetail(holdOf('junior', reason, { detail }))).toBe(line);
  });
});

describe('isCodedHold', () => {
  test.each([
    ['no_model', null, true],
    ['timeout', '  ', true],
    ['timeout', 'no answer', false],
    ['key_unreadable', 'unknown_format', true],
    ['key_unreadable', 'not_authentic', true],
    ['key_unreadable', 'not_sendable', true],
  ])('a hold of the reason %s with the words %j: %j', (reason, detail, isCoded) => {
    expect(isCodedHold(holdOf('junior', reason, { detail }))).toBe(isCoded);
  });

  test('a service that answers with such a word is not coded [catches: the look of the words decides]', () => {
    const hold = holdOf('junior', 'fatal_config', { detail: 'not_authentic' });

    expect(isCodedHold(hold)).toBe(false);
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
