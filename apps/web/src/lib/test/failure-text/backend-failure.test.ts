// @vitest-environment happy-dom
import { describe, expect, test } from 'vitest';
import { locales, setLocale } from 'yapyak';
import { backendFailureText } from '../../tools/failure-text/index.ts';
import { isInScript } from '../languages/is-in-script.ts';

const GENERAL = 'Something went wrong with the data service';

const SAMPLES = [
  { code: 'journal', english: 'The program could not open its log file' },
  { code: 'program', english: 'The program could not find the files of the data service' },
  { code: 'start', english: 'The data service could not be started' },
  { code: 'job', english: "The program could not take control of the data service's processes" },
  { code: 'exited', english: 'The data service stopped before it was ready' },
  { code: 'silent', english: 'The data service did not become ready in time' },
  { code: 'port_line', english: 'The data service gave an unreadable answer' },
  { code: 'master_key', english: 'The program could not read its encryption key' },
  { code: 'ended', english: 'The data service stopped unexpectedly' },
  { code: 'stopped', english: 'The data service is being stopped' },
  { code: 'no_answer', english: 'The program did not answer' },
  { code: 'call_failed', english: 'The request to the program failed' },
  { code: 'bad_answer', english: 'The program gave an unreadable answer' },
  { code: 'a_code_nobody_knows', english: GENERAL },
];

describe('backendFailureText', () => {
  test.each(SAMPLES)('$code in English', ({ code, english }) => {
    setLocale('en');

    expect(backendFailureText(code)).toBe(english);
  });

  test('an empty code gives the general text', () => {
    setLocale('en');

    expect(backendFailureText('')).toBe(GENERAL);
  });

  test.each(locales)('in %s the fourteen texts differ and are of its script', (language) => {
    setLocale(language);

    const texts = new Set(SAMPLES.map(({ code }) => backendFailureText(code)));

    expect(texts.size).toBe(14);
    for (const text of texts) {
      expect(isInScript(language, text)).toBe(true);
    }
  });

  test.each(SAMPLES)('$code has a text of its own in each language', ({ code }) => {
    const texts = locales.map((language) => {
      setLocale(language);
      return backendFailureText(code);
    });

    expect(new Set(texts).size).toBe(locales.length);
  });
});
