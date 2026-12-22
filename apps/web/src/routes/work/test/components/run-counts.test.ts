// @vitest-environment happy-dom
import type { RunReport, RunState } from '@mythori/shared/types/runs.ts';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { isInScript } from '../../../../lib/test/languages/is-in-script.ts';
import RunCounts from '../../components/run-counts.svelte';
import { countsShown } from '../fakes/on-screen.ts';
import { runOf } from '../fakes/snapshot.ts';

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

let mounted: Record<string, unknown> | null = null;

function show(state: RunState, counts: Partial<RunReport>): void {
  const props = { run: runOf(state, counts) };
  mounted = mount(RunCounts, { target: document.body, props });
  flushSync();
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
  test('stand each in its own row, in their order [catches: two fields swapped]', () => {
    show('running', COUNTS);

    expect(countsShown()).toEqual(ROWS);
  });

  test('stay in their rows when they are zero', () => {
    show('running', {});

    expect(countsShown()).toEqual(ROWS.map(([field, label]) => [field, label, '0']));
  });

  test('of an ended run end with what is left in the queue', () => {
    show('ended', COUNTS);

    expect(countsShown()).toEqual([...ROWS, ['left', 'Still in the queue after the run', '9']]);
  });

  test.each<RunState>(['paused', 'stopping'])('of a run that is %s have no such row', (state) => {
    show(state, COUNTS);

    expect(countsShown()).toEqual(ROWS);
  });

  test.each(['ru', 'zh-Hans', 'ko'] as const)(
    'in %s have nine labels of its script',
    (language) => {
      show('ended', COUNTS);

      setLocale(language);
      flushSync();

      const labels = countsShown().map(([, label]) => label);
      expect(new Set(labels).size).toBe(9);
      for (const label of labels) {
        expect(isInScript(language, label ?? '')).toBe(true);
      }
    },
  );
});
