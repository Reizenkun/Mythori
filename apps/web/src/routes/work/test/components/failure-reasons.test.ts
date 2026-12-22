// @vitest-environment happy-dom
import type { RunReport } from '@mythori/shared/types/runs.ts';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { isInScript } from '../../../../lib/test/languages/is-in-script.ts';
import FailureReasons from '../../components/failure-reasons.svelte';
import { probe, reasonsShown, words } from '../fakes/on-screen.ts';
import { runOf } from '../fakes/snapshot.ts';

let mounted: Record<string, unknown> | null = null;

function show(counts: Partial<RunReport>): void {
  const props = { report: runOf('running', counts).report };
  mounted = mount(FailureReasons, { target: document.body, props });
  flushSync();
}

function title(): string | null {
  return words(document.querySelector('h2'));
}

beforeEach(() => {
  setLocale('en');
});

afterEach(async () => {
  if (mounted !== null) {
    await unmount(mounted);
    mounted = null;
  }
  document.body.replaceChildren();
});

describe('the reasons', () => {
  test('stand in the order they came in, each with its number and its details', () => {
    show({
      reasons: [
        { of: 'failed', errorClass: 'timeout', reason: 'no answer', count: 2 },
        { of: 'stale', errorClass: null, reason: 'the line was edited', count: 7 },
        { of: 'failed', errorClass: 'refusal', reason: null, count: 5 },
      ],
      unlisted: 4,
    });

    expect(title()).toBe('Why jobs were not done');
    expect(reasonsShown()).toEqual([
      ['The service did not answer in time', '2'],
      ['The job was out of date when it finished', '7'],
      ['The model refused to work with this text', '5'],
      ['Other reasons', '4'],
    ]);
    const details = [...document.querySelectorAll('[data-probe=reason] [data-probe]')]
      .filter((element) => element.matches('p'))
      .map(words);
    expect(details).toEqual(['timeout: no answer', 'the line was edited', 'refusal']);
  });

  test('keep the words of the backend unmarked [catches: they are told to be English]', () => {
    show({ reasons: [{ of: 'failed', errorClass: 'internal', reason: 'D:\\папка', count: 1 }] });

    expect(words(probe('technical-detail'))).toBe('internal: D:\\папка');
    expect(probe('technical-detail')?.hasAttribute('lang')).toBe(false);
  });

  test('that are a bare code are marked as English [catches: no code is marked]', () => {
    show({
      reasons: [
        { of: 'failed', errorClass: 'timeout', reason: null, count: 2 },
        { of: 'failed', errorClass: 'timeout', reason: 'no answer', count: 1 },
      ],
    });

    const details = [...document.querySelectorAll('[data-probe=technical-detail]')];
    expect(details.map((detail) => [words(detail), detail.getAttribute('lang')])).toEqual([
      ['timeout', 'en'],
      ['timeout: no answer', null],
    ]);
  });

  test('with no class and no text have no details', () => {
    show({ reasons: [{ of: 'failed', errorClass: null, reason: null, count: 3 }] });

    expect(reasonsShown()).toEqual([['Unknown reason', '3']]);
    expect(probe('technical-details')).toBeNull();
  });

  test('that are not listed stand alone under the heading', () => {
    show({ unlisted: 3 });

    expect(title()).toBe('Why jobs were not done');
    expect(probe('reason')).toBeNull();
    expect(words(probe('reasons-unlisted')?.querySelector('p') ?? null)).toBe('Other reasons');
    expect(reasonsShown()).toEqual([['Other reasons', '3']]);
  });

  test('that are all listed bring no row of others', () => {
    show({ reasons: [{ of: 'stale', errorClass: null, reason: 'edited', count: 1 }] });

    expect(reasonsShown()).toHaveLength(1);
    expect(probe('reasons-unlisted')).toBeNull();
  });

  test('that are none show nothing, the heading neither', () => {
    show({});

    expect(document.body.childElementCount).toBe(0);
    expect(document.body.textContent?.trim()).toBe('');
  });

  test.each(['ru', 'zh-Hans', 'ko'] as const)(
    'in %s have a heading and a row of others of its script',
    (language) => {
      show({ unlisted: 3 });

      setLocale(language);
      flushSync();

      const labels = [title(), reasonsShown()[0]?.[0]];
      expect(new Set(labels).size).toBe(2);
      for (const label of labels) {
        expect(isInScript(language, label ?? '')).toBe(true);
      }
    },
  );
});
