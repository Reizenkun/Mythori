// @vitest-environment happy-dom
import { beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import {
  holdDetail,
  holdReasonText,
  isCodedHold,
  sinceText,
} from '../../tools/role-holds/index.ts';
import { holdOf, SINCE } from '../fakes/role-holds.ts';
import { isInScript } from '../languages/is-in-script.ts';

const UNKNOWN_TEXT = 'Unknown reason';

const HOLD_REASONS: { reason: string; text: string }[] = [
  { reason: 'no_model', text: 'Not chosen' },
  { reason: 'key_unreadable', text: 'The saved key cannot be read' },
  { reason: 'fatal_config', text: 'The service did not accept the request' },
  { reason: 'rate_limit', text: 'The service asked to slow down' },
  { reason: 'transient', text: 'The request to the service failed' },
  { reason: 'timeout', text: 'The service did not answer in time' },
];

beforeEach(() => {
  setLocale('en');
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
    'in $language the six reasons have six texts of its script',
    ({ language, noModel, keyUnreadable }) => {
      const english = HOLD_REASONS.map(({ reason }) => holdReasonText(reason));
      setLocale(language);

      const texts = HOLD_REASONS.map(({ reason }) => holdReasonText(reason));

      expect(new Set([...texts, ...english]).size).toBe(12);
      for (const text of texts) {
        expect(isInScript(language, text)).toBe(true);
      }
      expect(holdReasonText('no_model')).toBe(noModel);
      expect(holdReasonText('key_unreadable')).toBe(keyUnreadable);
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
