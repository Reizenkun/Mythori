// @vitest-environment happy-dom
import { JOBS_AT_WORK_LIMIT } from '@mythori/shared/contract/run-api.ts';
import type { RunSnapshot } from '@mythori/shared/types/runs.ts';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import JobsAtWork from '../../components/jobs-at-work.svelte';
import { jobsShown, probe, words } from '../fakes/on-screen.ts';
import { snapshotOf } from '../fakes/snapshot.ts';

type Jobs = RunSnapshot['jobsAtWork'];

let mounted: Record<string, unknown> | null = null;

function show(jobsAtWork: Jobs): void {
  const props = { jobs: snapshotOf('running', 0, {}, { jobsAtWork }).jobsAtWork };
  mounted = mount(JobsAtWork, { target: document.body, props });
  flushSync();
}

function jobOf(id: number, kind = 'translate', scope = `scene ${id}`): Jobs[number] {
  return { id, kind, scope };
}

function manyJobs(count: number): Jobs {
  return Array.from({ length: count }, (_, index) => jobOf(index + 1));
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

describe('the jobs at work', () => {
  test('that are none show nothing, the heading neither', () => {
    show([]);

    expect(document.body.childElementCount).toBe(0);
    expect(document.body.textContent?.trim()).toBe('');
  });

  test('stand under their heading in the order they came in [catches: the page sorts them]', () => {
    show([jobOf(7), jobOf(3), jobOf(12)]);

    expect(title()).toBe('Jobs in progress');
    expect(jobsShown()).toEqual(['Job 7', 'Job 3', 'Job 12']);
    const rows = [...document.querySelectorAll<HTMLElement>('li[data-probe=job-at-work]')];
    expect(rows.map((row) => row.dataset.value)).toEqual(['7', '3', '12']);
  });

  test('have a heading that can take the focus, and the block around them names it [catches: a home that takes no focus, or another one]', () => {
    show([jobOf(7)]);

    const heading = document.querySelector('h2');
    expect(heading?.getAttribute('tabindex')).toBe('-1');
    expect(heading?.id).not.toBe('');
    const block = document.querySelector('li')?.closest('[data-focus-to]');
    expect(block?.getAttribute('data-focus-to')).toBe(heading?.id);
  });

  test.each(['en', 'ru', 'zh-Hans', 'ko'] as const)(
    'in %s a number of four digits is written with no mark in it',
    (language) => {
      setLocale(language);

      show([jobOf(1042)]);

      expect(jobsShown()).toHaveLength(1);
      expect(jobsShown()[0]).toContain('1042');
    },
  );

  test('have their kind and scope in the details, not marked as English', () => {
    show([jobOf(3, 'translate', 'сцена 4'), jobOf(5, 'translate', ' '), jobOf(9, '', '')]);

    const details = [...document.querySelectorAll('[data-probe=technical-detail]')];
    expect(details.map((detail) => [words(detail), detail.getAttribute('lang')])).toEqual([
      ['translate: сцена 4', null],
      ['translate', null],
    ]);
    const last = document.querySelector('li[data-value="9"]');
    expect(words(last)).toBe('Job 9');
    expect(last?.querySelector('details')).toBeNull();
  });

  test('show a scope as text [catches: it is put into the screen as markup]', () => {
    show([jobOf(3, 'translate', '<b>x</b>')]);

    expect(words(probe('technical-detail'))).toBe('translate: <b>x</b>');
    expect(document.querySelector('b')).toBeNull();
  });

  test.each([
    { count: JOBS_AT_WORK_LIMIT - 1, note: null },
    { count: JOBS_AT_WORK_LIMIT, note: 'There may be more jobs than the list shows' },
  ])('that are $count have the note: $note', ({ count, note }) => {
    show(manyJobs(count));

    expect(jobsShown()).toHaveLength(count);
    expect(words(probe('jobs-cut'))).toBe(note);
  });

  test('are not read aloud at every change [catches: they stand in a status region]', () => {
    show(manyJobs(JOBS_AT_WORK_LIMIT));

    const quiet = [...document.querySelectorAll('h2, ul, li, details, [data-probe=jobs-cut]')];
    expect(quiet).toHaveLength(3 + 2 * JOBS_AT_WORK_LIMIT);
    for (const element of quiet) {
      expect(element.closest('[role=status], [role=alert], [aria-live]')).toBeNull();
    }
  });

  test.each([
    {
      language: 'ru',
      heading: 'Задания в работе',
      row: 'Задание 7',
      note: 'Заданий может быть больше, чем в списке',
    },
    {
      language: 'zh-Hans',
      heading: '正在进行的任务',
      row: '任务 7',
      note: '实际任务可能比列表中的多',
    },
    {
      language: 'ko',
      heading: '진행 중인 작업 항목',
      row: '작업 항목 7',
      note: '목록에 없는 작업 항목이 더 있을 수 있습니다',
    },
  ] as const)(
    'in $language follow the language [catches: a text that keeps that of the mount]',
    ({ language, heading, row, note }) => {
      show(manyJobs(JOBS_AT_WORK_LIMIT));
      expect(title()).toBe('Jobs in progress');

      setLocale(language);
      flushSync();

      expect([title(), jobsShown()[6], words(probe('jobs-cut'))]).toEqual([heading, row, note]);
    },
  );
});
