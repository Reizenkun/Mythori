// @vitest-environment happy-dom
import { beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import {
  apiFailureText,
  refusalText,
  troubleDetail,
  troubleText,
} from '../../tools/failure-text/index.ts';
import type { ApiFailure, Refusal } from '../../types/api.ts';
import type { Trouble } from '../../types/trouble.ts';
import { isInScript } from '../languages/is-in-script.ts';

const REFUSAL: Refusal = { httpStatus: 409, code: 'service.in_use', details: {} };
const ABORTED: ApiFailure = { kind: 'aborted' };

// Every failure but a request the page itself stopped, and what it holds beside its text.
const FAILURES: { failure: ApiFailure; detail: string | null }[] = [
  { failure: { kind: 'timeout' }, detail: null },
  { failure: { kind: 'unreachable' }, detail: null },
  { failure: noBackend('exit code 1'), detail: 'exit code 1' },
  { failure: { kind: 'unreadable', httpStatus: 503 }, detail: '503' },
  { failure: { kind: 'invalid_call', part: 'path' }, detail: null },
];

function noBackend(detail: string): ApiFailure {
  return { kind: 'no_backend', failure: { code: 'ended', detail } };
}

function failed(failure: ApiFailure): Trouble {
  return { status: 'failed', failure };
}

function refused(refusal: Refusal): Trouble {
  return { status: 'refused', refusal };
}

beforeEach(() => {
  setLocale('en');
});

describe('troubleText', () => {
  test.each(FAILURES)('the failure $failure.kind reads as it does alone', ({ failure }) => {
    const text = troubleText(failed(failure));

    expect(text).toBe(apiFailureText(failure));
    expect(text).not.toBe('');
  });

  test('a refusal reads as it does alone', () => {
    expect(troubleText(refused(REFUSAL))).toBe(refusalText(REFUSAL));
  });

  test('a request the page itself stopped has a text too', () => {
    expect(troubleText(failed(ABORTED))).toBe('The request was stopped');
  });

  test.each(['ru', 'zh-Hans', 'ko'] as const)(
    'in %s the seven troubles have seven texts of its script',
    (language) => {
      const troubles = [...FAILURES.map(({ failure }) => failure), ABORTED].map(failed);
      setLocale('en');
      const english = [...troubles, refused(REFUSAL)].map(troubleText);
      setLocale(language);

      const texts = [...troubles, refused(REFUSAL)].map(troubleText);

      expect(new Set([...texts, ...english]).size).toBe(14);
      for (const text of texts) {
        expect(isInScript(language, text)).toBe(true);
      }
    },
  );
});

describe('troubleDetail', () => {
  test.each(FAILURES)('the failure $failure.kind has the detail $detail', ({ failure, detail }) => {
    expect(troubleDetail(failed(failure))).toBe(detail);
  });

  test('a refusal has its code', () => {
    expect(troubleDetail(refused(REFUSAL))).toBe('service.in_use');
  });

  test('a request the page itself stopped has none', () => {
    expect(troubleDetail(failed(ABORTED))).toBeNull();
  });

  test.each(['', ' \n '])('a blank detail of the shell is none: %j', (detail) => {
    expect(troubleDetail(failed(noBackend(detail)))).toBeNull();
  });
});
