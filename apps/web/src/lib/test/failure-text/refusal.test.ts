// @vitest-environment happy-dom
import { describe, expect, test } from 'vitest';
import { locales, setLocale } from 'yapyak';
import { refusalText } from '../../tools/failure-text/index.ts';
import type { Refusal } from '../../types/api.ts';
import { isInScript } from '../languages/is-in-script.ts';

const UNEXPECTED = 'server.unexpected';
const UNKNOWN = 'service.in_use';

function refusal(code: string): Refusal {
  return { httpStatus: 500, code, details: {} };
}

describe('refusalText', () => {
  test.each([
    { name: 'an error inside the backend', code: UNEXPECTED, text: 'ran into an error' },
    { name: 'a code without a text of its own', code: UNKNOWN, text: 'refused the request' },
    { name: 'an empty code', code: '', text: 'refused the request' },
  ])('$name in English', ({ code, text }) => {
    setLocale('en');

    expect(refusalText(refusal(code))).toBe(`The data service ${text}`);
  });

  test.each(locales)('in %s the two texts differ and are of its script', (language) => {
    setLocale(language);

    const unexpected = refusalText(refusal(UNEXPECTED));
    const refused = refusalText(refusal(UNKNOWN));

    expect(unexpected).not.toBe(refused);
    expect(isInScript(language, unexpected)).toBe(true);
    expect(isInScript(language, refused)).toBe(true);
  });

  test.each([UNEXPECTED, UNKNOWN])('%s has a text of its own in each language', (code) => {
    const texts = locales.map((language) => {
      setLocale(language);
      return refusalText(refusal(code));
    });

    expect(new Set(texts).size).toBe(locales.length);
  });
});
