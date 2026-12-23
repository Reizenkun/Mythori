// @vitest-environment happy-dom
import { beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { jobFailureText } from '../../tools/failure-text/index.ts';
import { holdReasonText } from '../../tools/role-holds/index.ts';
import { isInScript } from '../languages/is-in-script.ts';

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

function failureTexts(): string[] {
  return [
    jobFailureText(null),
    ...FAILED_CLASSES.map(({ errorClass }) => jobFailureText(errorClass)),
  ];
}

beforeEach(() => {
  setLocale('en');
});

describe('jobFailureText', () => {
  test.each(FAILED_CLASSES)('a job that failed by $errorClass: $text', ({ errorClass, text }) => {
    expect(jobFailureText(errorClass)).toBe(text);
  });

  test.each([null, '', 'something_new'])('a failure of the class %j is not known', (errorClass) => {
    expect(jobFailureText(errorClass)).toBe(UNKNOWN_TEXT);
  });

  test('the failures have nine texts, and none is that of an unknown one', () => {
    const texts = new Set(FAILED_CLASSES.map(({ text }) => text));

    expect(texts.size).toBe(9);
    expect(texts.has(UNKNOWN_TEXT)).toBe(false);
  });

  test.each(TRANSLATIONS)(
    'in $language the ten texts are different and of its script',
    ({ language, translated }) => {
      const english = failureTexts();
      setLocale(language);

      const texts = failureTexts();

      expect(new Set(texts).size).toBe(10);
      expect(new Set([...texts, ...english]).size).toBe(20);
      for (const text of texts) {
        expect(isInScript(language, text)).toBe(true);
      }
      for (const [errorClass, text] of Object.entries(translated)) {
        expect(jobFailureText(errorClass)).toBe(text);
      }
    },
  );
});

describe('a failed call', () => {
  test.each(['en', 'ru', 'zh-Hans', 'ko'] as const)(
    'in %s says the same of a job and of a model that waits [catches: two wordings for one failure]',
    (language) => {
      setLocale(language);

      const ofJobs = CALL_FAILURES.map((failure) => jobFailureText(failure));

      expect(CALL_FAILURES.map(holdReasonText)).toEqual(ofJobs);
    },
  );
});
