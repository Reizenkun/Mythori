// @vitest-environment happy-dom
import type { RunReport, RunState } from '@mythori/shared/types/runs.ts';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { isInScript } from '../../../../lib/test/languages/is-in-script.ts';
import RunCounts from '../../components/run-counts.svelte';
import { countsShown, probe, words } from '../fakes/on-screen.ts';
import { runOf } from '../fakes/snapshot.ts';

const STATES: RunState[] = ['running', 'paused', 'stopping', 'ended'];

const COUNTS: Partial<RunReport> = {
  jobs: 70,
  done: 40,
  failed: 13,
  stale: 6,
  split: 2,
  cancelled: 1,
  waiting: 5,
  running: 3,
  left: 9,
};

const ROWS = [
  ['jobs', 'Jobs in this run', '70'],
  ['done', 'Done', '40'],
  ['running', 'In progress', '3'],
  ['waiting', 'Waiting in the queue', '5'],
  ['failed', 'Failed', '13'],
  ['stale', 'Closed as out of date', '6'],
  ['split', 'Split into parts', '2'],
  ['cancelled', 'Cancelled', '1'],
];

const OTHER = 'Other jobs waiting or in progress';

const TRANSLATIONS = [
  {
    language: 'ru',
    other: 'Другие задания, которые ждут или в работе',
    caption: 'Подсчитано в конце запуска',
  },
  { language: 'zh-Hans', other: '其他等待中或进行中的任务', caption: '运行结束时的统计' },
  {
    language: 'ko',
    other: '그 밖에 대기 중이거나 진행 중인 작업 항목',
    caption: '실행이 끝났을 때 집계한 수치',
  },
] as const;

let mounted: Record<string, unknown> | null = null;

function show(state: RunState, counts: Partial<RunReport>): void {
  const props = { run: runOf(state, counts) };
  mounted = mount(RunCounts, { target: document.body, props });
  flushSync();
}

function countOf(field: string): string | null | undefined {
  return countsShown().find(([name]) => name === field)?.[2];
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

describe('the counts of a run', () => {
  test.each(STATES)('that is %s stand each in its own row, the same rows', (state) => {
    show(state, COUNTS);

    expect(countsShown()).toEqual([...ROWS, ['other', OTHER, '1']]);
  });

  test.each(STATES)('that is %s stay in their rows when they are zero', (state) => {
    show(state, {});

    const zeros = ROWS.map(([field, label]) => [field, label, '0']);
    expect(countsShown()).toEqual([...zeros, ['other', OTHER, '0']]);
  });

  test('tell a job that waits after the end once [catches: it is told again as another]', () => {
    show('ended', { waiting: 5, left: 9 });

    expect(countOf('waiting')).toBe('5');
    expect(countOf('running')).toBe('0');
    expect(countOf('other')).toBe('4');
  });

  test('tell a job at work and one that waits once, in the row of each', () => {
    show('running', { running: 3, waiting: 2, left: 12 });

    expect(countOf('running')).toBe('3');
    expect(countOf('waiting')).toBe('2');
    expect(countOf('other')).toBe('7');
  });

  test('keep the other jobs apart from the parts of the run', () => {
    show('running', COUNTS);

    const run = document.querySelector('[data-value=jobs]')?.closest('dl');
    const other = document.querySelector('[data-value=other]')?.closest('dl');
    expect(run?.querySelectorAll('dd')).toHaveLength(8);
    expect(other?.querySelectorAll('dd')).toHaveLength(1);
    expect(run?.nextElementSibling).toBe(other);
  });

  test.each(STATES)('that is %s say when they were counted only at its end', (state) => {
    show(state, COUNTS);

    const caption = state === 'ended' ? 'Counted when the run ended' : null;
    expect(words(probe('counts-when'))).toBe(caption);
  });

  test.each(TRANSLATIONS)(
    'in $language have labels of its script, and the last two are its own',
    ({ language, other, caption }) => {
      show('ended', COUNTS);

      setLocale(language);
      flushSync();

      const labels = [...countsShown().map(([, label]) => label), words(probe('counts-when'))];
      expect(labels.slice(-2)).toEqual([other, caption]);
      expect(new Set(labels).size).toBe(10);
      for (const label of labels) {
        expect(isInScript(language, label ?? '')).toBe(true);
      }
    },
  );
});
