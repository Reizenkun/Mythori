// @vitest-environment happy-dom
import { describe, expect, test } from 'vitest';
import { locales, setLocale } from 'yapyak';
import { apiFailureText, noAnswerText } from '../../tools/failure-text/index.ts';
import type { ApiFailure } from '../../types/api.ts';
import { isInScript } from '../languages/is-in-script.ts';

const SAMPLES: { name: string; failure: ApiFailure; english: string }[] = [
  {
    name: 'timeout',
    failure: { kind: 'timeout' },
    english: 'The data service did not answer in 30 seconds',
  },
  {
    name: 'unreachable',
    failure: { kind: 'unreachable' },
    english: 'No connection to the data service',
  },
  {
    name: 'no_backend',
    failure: { kind: 'no_backend', failure: { code: 'exited', detail: 'exited with code 3' } },
    english: 'The program could not start its data service',
  },
  {
    name: 'unreadable',
    failure: { kind: 'unreadable', httpStatus: 502 },
    english: 'The data service gave an unreadable answer',
  },
  {
    name: 'invalid_call of the answer',
    failure: { kind: 'invalid_call', part: 'answer' },
    english: 'The data service gave an unreadable answer',
  },
  {
    name: 'invalid_call of the path',
    failure: { kind: 'invalid_call', part: 'path' },
    english: 'Something went wrong inside the program',
  },
  {
    name: 'invalid_call of the body',
    failure: { kind: 'invalid_call', part: 'body' },
    english: 'Something went wrong inside the program',
  },
];

function textsOf(failures: ApiFailure[]): (string | null)[] {
  return failures.map((failure) => apiFailureText(failure));
}

describe('noAnswerText', () => {
  test.each([
    { seconds: 1, text: 'Служба данных не ответила за 1 секунду' },
    { seconds: 2, text: 'Служба данных не ответила за 2 секунды' },
    { seconds: 5, text: 'Служба данных не ответила за 5 секунд' },
    { seconds: 11, text: 'Служба данных не ответила за 11 секунд' },
    { seconds: 21, text: 'Служба данных не ответила за 21 секунду' },
    { seconds: 30, text: 'Служба данных не ответила за 30 секунд' },
    { seconds: 1.5, text: 'Служба данных не ответила за 1,5 секунды' },
  ])('in Russian for $seconds', ({ seconds, text }) => {
    setLocale('ru');

    expect(noAnswerText(seconds)).toBe(text);
  });

  test.each([
    { seconds: 1, text: 'The data service did not answer in 1 second' },
    { seconds: 30, text: 'The data service did not answer in 30 seconds' },
  ])('in English for $seconds', ({ seconds, text }) => {
    setLocale('en');

    expect(noAnswerText(seconds)).toBe(text);
  });

  test.each(['ko', 'zh-Hans'] as const)('in %s it holds the number', (language) => {
    setLocale(language);

    const text = noAnswerText(30);

    expect(text).toContain('30');
    expect(isInScript(language, text)).toBe(true);
  });
});

describe('apiFailureText', () => {
  test.each(SAMPLES)('$name in English', ({ failure, english }) => {
    setLocale('en');

    expect(apiFailureText(failure)).toBe(english);
  });

  test.each(locales)('in %s the five failures have five texts of its script', (language) => {
    setLocale(language);

    const texts = new Set(textsOf(SAMPLES.map(({ failure }) => failure)));

    expect(texts.size).toBe(5);
    for (const text of texts) {
      expect(isInScript(language, text ?? '')).toBe(true);
    }
  });

  test.each(SAMPLES)('$name has a text of its own in each language', ({ failure }) => {
    const texts = locales.map((language) => {
      setLocale(language);
      return apiFailureText(failure);
    });

    expect(new Set(texts).size).toBe(locales.length);
  });

  test('a request the page itself stopped has no text', () => {
    setLocale('en');

    expect(apiFailureText({ kind: 'aborted' })).toBeNull();
  });
});
