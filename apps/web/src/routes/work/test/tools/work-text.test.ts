// @vitest-environment happy-dom
import type { RunAction, RunReport, RunState } from '@mythori/shared/types/runs.ts';
import { beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { isInScript } from '../../../../lib/test/languages/is-in-script.ts';
import { jobFailureText } from '../../../../lib/tools/failure-text/index.ts';
import {
  controlsOf,
  isBareClass,
  jobDetail,
  reasonDetail,
  reasonText,
} from '../../tools/work-text.ts';

const STALE_TEXT = 'The job was out of date when it finished';

function reasonOf(
  of: 'failed' | 'stale',
  errorClass: string | null,
  reason: string | null = null,
): RunReport['reasons'][number] {
  return { of, errorClass, reason, count: 1 };
}

beforeEach(() => {
  setLocale('en');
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

describe('reasonText', () => {
  test.each([null, 'timeout', 'something_new'])(
    'a job that failed by the class %j is told by that class',
    (errorClass) => {
      expect(reasonText(reasonOf('failed', errorClass))).toBe(jobFailureText(errorClass));
    },
  );

  test.each([null, 'timeout'])(
    'a stale job of the class %j is out of date [catches: its class is read first]',
    (errorClass) => {
      expect(reasonText(reasonOf('stale', errorClass))).toBe(STALE_TEXT);
    },
  );

  test.each(['ru', 'zh-Hans', 'ko'] as const)(
    'in %s a stale job has a text of its script, unlike that of a failure not known',
    (language) => {
      setLocale(language);

      const text = reasonText(reasonOf('stale', null));

      expect(isInScript(language, text)).toBe(true);
      expect(text).not.toBe(jobFailureText(null));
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
